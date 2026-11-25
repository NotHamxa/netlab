"""NETLAB API."""

from __future__ import annotations

import csv
import io
import json
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import Field
from sqlmodel import Session, select

from app.assignment import Assignment, load_assignments
from app.db import Submission, engine, get_session, init_db, utcnow
from app.grader.engine import grade
from app.grader.simulator import Simulator
from app.grader.validator import parse_topology, validate
from app.topology import CamelModel

LABS_DIR = Path(__file__).resolve().parents[1] / "labs"
labs: dict[str, Assignment] = {}
_labs_stamp: tuple = ()


def refresh_labs() -> None:
    """Reload lab YAML files when any of them changed, so instructors can edit labs without a restart."""
    global _labs_stamp
    stamp = tuple(sorted((f.name, f.stat().st_mtime_ns) for f in LABS_DIR.glob("*.yaml")))
    if stamp != _labs_stamp:
        fresh = load_assignments(LABS_DIR)
        labs.clear()
        labs.update(fresh)
        _labs_stamp = stamp
live_logs: dict[int, list[str]] = {}
docker_slots = threading.Semaphore(2)  # at most 2 Docker deployments at once


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    refresh_labs()
    yield


app = FastAPI(title="NETLAB", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_methods=["*"], allow_headers=["*"])


def get_lab(lab_id: str) -> Assignment:
    refresh_labs()
    lab = labs.get(lab_id)
    if lab is None:
        raise HTTPException(404, f"lab '{lab_id}' not found")
    return lab


# -- request bodies ------------------------------------------------------------
class ValidateBody(CamelModel):
    lab_id: str | None = None
    topology: dict | str


class TraceBody(CamelModel):
    topology: dict | str
    source: str = Field(alias="from")
    to: str
    proto: Literal["icmp", "tcp"] = "icmp"
    port: int | None = None


class SubmitBody(CamelModel):
    lab_id: str
    topology: dict | str
    student_name: str = Field(min_length=1, max_length=80)
    roll_number: str = ""
    mode: Literal["simulate", "docker"] = "simulate"


# -- routes --------------------------------------------------------------------
@app.get("/api/health")
def health():
    from app.grader.docker_runner import docker_status

    ok, error = docker_status()
    return {"status": "ok", "docker": ok, "dockerError": error or None, "labs": len(labs)}


@app.get("/api/labs")
def list_labs():
    refresh_labs()
    return [
        {"id": lab.id, "title": lab.title, "summary": lab.summary, "difficulty": lab.difficulty,
         "points": lab.max_score, "checkCount": len(lab.checks)}
        for lab in labs.values()
    ]


@app.get("/api/labs/{lab_id}")
def lab_detail(lab_id: str):
    lab = get_lab(lab_id)
    return {**lab.model_dump(by_alias=True, mode="json"), "points": lab.max_score}


@app.post("/api/validate")
def validate_topology(body: ValidateBody):
    topo, issues = parse_topology(body.topology)
    if topo:
        issues += validate(topo, get_lab(body.lab_id) if body.lab_id else None)
    return {"ok": topo is not None and not any(i.level == "error" for i in issues), "issues": [i.to_dict() for i in issues]}


@app.post("/api/trace")
def trace(body: TraceBody):
    """Packet Tracer style 'send one packet' using the simulator."""
    topo, issues = parse_topology(body.topology)
    if topo is None:
        raise HTTPException(422, issues[0].message if issues else "invalid topology")
    try:
        dst = topo.resolve_target(body.to)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    return {"destination": str(dst), **Simulator(topo).trace(body.source, dst, body.proto, body.port)}


@app.post("/api/labs/{lab_id}/simulate")
def simulate(lab_id: str, body: ValidateBody):
    """Quick, unsaved grading run with the simulator."""
    return grade(get_lab(lab_id), body.topology, "simulate")


def _run_submission(submission_id: int) -> None:
    logs = live_logs.setdefault(submission_id, [])
    with Session(engine) as session:
        sub = session.get(Submission, submission_id)
        lab = labs[sub.lab_id]
        sub.status = "running"
        session.add(sub)
        session.commit()
        topology = json.loads(sub.topology)
        mode = sub.mode

    if mode == "docker":
        logs.append("waiting for a free Docker slot")
        with docker_slots:
            report = grade(lab, topology, "docker", log=logs.append)
    else:
        report = grade(lab, topology, "simulate", log=logs.append)

    with Session(engine) as session:
        sub = session.get(Submission, submission_id)
        sub.status = report["status"]
        sub.score = report["score"]
        sub.max_score = report["maxScore"]
        sub.report = json.dumps(report)
        sub.finished_at = utcnow()
        session.add(sub)
        session.commit()
    live_logs.pop(submission_id, None)


@app.post("/api/submissions")
def create_submission(body: SubmitBody, background: BackgroundTasks, session: Session = Depends(get_session)):
    lab = get_lab(body.lab_id)
    topo, issues = parse_topology(body.topology)
    stored = topo.model_dump(by_alias=True, mode="json", exclude_none=True) if topo else {"raw": body.topology}
    sub = Submission(
        lab_id=lab.id, student_name=body.student_name.strip(), roll_number=body.roll_number.strip(),
        mode=body.mode, max_score=lab.max_score, topology=json.dumps(stored),
    )
    session.add(sub)
    session.commit()
    session.refresh(sub)
    live_logs[sub.id] = []
    background.add_task(_run_submission, sub.id)
    return sub.to_api()


@app.get("/api/submissions")
def list_submissions(lab_id: str | None = None, student: str | None = None, session: Session = Depends(get_session)):
    query = select(Submission).order_by(Submission.created_at.desc())
    if lab_id:
        query = query.where(Submission.lab_id == lab_id)
    if student:
        query = query.where(Submission.student_name == student)
    return [s.to_api(full=False) for s in session.exec(query).all()]


@app.get("/api/submissions/export.csv")
def export_csv(lab_id: str | None = None, session: Session = Depends(get_session)):
    query = select(Submission).order_by(Submission.lab_id, Submission.student_name, Submission.created_at)
    if lab_id:
        query = query.where(Submission.lab_id == lab_id)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["id", "lab", "student", "roll", "mode", "status", "score", "maxScore", "submittedAt"])
    for s in session.exec(query).all():
        writer.writerow([s.id, s.lab_id, s.student_name, s.roll_number, s.mode, s.status, s.score, s.max_score, s.created_at.isoformat()])
    buf.seek(0)
    return StreamingResponse(buf, media_type="text/csv", headers={"Content-Disposition": "attachment; filename=netlab-grades.csv"})


@app.get("/api/submissions/{submission_id}")
def get_submission(submission_id: int, session: Session = Depends(get_session)):
    sub = session.get(Submission, submission_id)
    if sub is None:
        raise HTTPException(404, "submission not found")
    return sub.to_api(live_logs=live_logs.get(submission_id))
