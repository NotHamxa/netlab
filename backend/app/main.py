"""NETLAB API."""

from __future__ import annotations

import csv
import io
import json
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import Field
from sqlmodel import Session, select

from app.assignment import Assignment, load_assignments, load_cheat_sheet
from app.db import Submission, engine, get_session, init_db, utcnow
from app.grader.checks import forward_path
from app.grader.engine import grade
from app.grader.validator import parse_topology, validate
from app.net import ios, pc, session
from app.net.engine import Network, resolve_target
from app.net.model import PORTS, CamelModel

LABS_DIR = Path(__file__).resolve().parents[1] / "labs"
labs: dict[str, Assignment] = {}
_labs_stamp: tuple = ()
live_logs: dict[int, list[str]] = {}
docker_slots = threading.Semaphore(2)  # at most 2 Docker deployments at once


def refresh_labs() -> None:
    """Reload lab YAML files when any of them changed, so instructors can edit labs without a restart."""
    global _labs_stamp
    stamp = tuple(sorted((f.name, f.stat().st_mtime_ns) for f in LABS_DIR.glob("*.yaml")))
    if stamp != _labs_stamp:
        fresh = load_assignments(LABS_DIR)
        labs.clear()
        labs.update(fresh)
        _labs_stamp = stamp


def recover() -> None:
    """After a crash or restart: no submission can still be running, and its containers are leftovers."""
    with Session(engine) as db:
        for sub in db.exec(select(Submission).where(Submission.status.in_(["queued", "running"]))).all():
            sub.status = "error"
            sub.report = json.dumps({"logs": ["error: the server restarted while this was being graded, please submit again"]})
            sub.finished_at = utcnow()
            db.add(sub)
        db.commit()
    if os.environ.get("NETLAB_SKIP_DOCKER_CLEANUP"):
        return

    def clean() -> None:
        from app.grader.docker_runner import cleanup_stale, docker_status

        if docker_status()[0]:
            cleanup_stale()

    threading.Thread(target=clean, daemon=True).start()


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    recover()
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


def load_topology(source: dict | str):
    topo, issues = parse_topology(source)
    if topo is None:
        raise HTTPException(422, issues[0].message if issues else "invalid topology")
    return topo


# -- request bodies ------------------------------------------------------------
class ValidateBody(CamelModel):
    lab_id: str | None = None
    topology: dict | str


class ConsoleBody(CamelModel):
    session_id: str | None = None
    topology: dict | str
    device: str
    line: str = ""
    state: dict = Field(default_factory=dict)


class PduBody(CamelModel):
    session_id: str | None = None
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
    refresh_labs()
    return {"status": "ok", "docker": ok, "dockerError": error or None, "labs": len(labs)}


@app.get("/api/meta")
def meta():
    return {"ports": PORTS}


@app.get("/api/labs")
def list_labs():
    refresh_labs()
    return [{"id": lab.id, "title": lab.title, "summary": lab.summary, "difficulty": lab.difficulty,
             "points": lab.max_score, "checkCount": len(lab.checks)} for lab in labs.values()]


@app.get("/api/labs/{lab_id}")
def lab_detail(lab_id: str):
    lab = get_lab(lab_id)
    return {**lab.model_dump(by_alias=True, mode="json"), "points": lab.max_score,
            "cheatSheet": load_cheat_sheet(LABS_DIR, lab_id)}


@app.post("/api/validate")
def validate_topology(body: ValidateBody):
    topo, issues = parse_topology(body.topology)
    leases = {}
    if topo:
        issues += validate(topo, get_lab(body.lab_id) if body.lab_id else None)
        leases = {d: lease.model_dump(by_alias=True) for d, lease in Network(topo).leases.items()}
    return {"leases": leases, "ok": topo is not None and not any(i.level == "error" for i in issues), "issues": [i.to_dict() for i in issues]}


@app.post("/api/console")
def console(body: ConsoleBody):
    """One line typed into a device: IOS CLI for routers/switches, Command Prompt for PCs/servers."""
    topo = load_topology(body.topology)
    dev = topo.devices.get(body.device)
    if dev is None:
        raise HTTPException(404, f"no device '{body.device}'")
    factory = session.factory(body.session_id, topo)
    if dev.type in ("pc", "server"):
        return {"output": pc.run(factory, body.device, body.line), "prompt": pc.PROMPT, "state": {},
                "topology": None, "renamed": None}
    result = ios.run(topo, body.device, body.line, body.state, factory)
    return {"output": result["output"], "prompt": result["prompt"], "state": result["state"],
            "topology": topo.dump() if result["changed"] else None, "renamed": result["renamed"]}


@app.post("/api/complete")
def complete(body: ConsoleBody):
    """Tab in the CLI: finish the last word when only one keyword fits."""
    topo = load_topology(body.topology)
    if body.device not in topo.devices:
        raise HTTPException(404, f"no device '{body.device}'")
    if topo.devices[body.device].type in ("pc", "server"):
        return {"line": body.line}
    return {"line": ios.complete(topo, body.device, body.line, body.state)}


@app.post("/api/pdu")
def pdu(body: PduBody):
    """Send one packet (ping or TCP SYN) and return what happened, hop by hop (Simulation mode)."""
    topo = load_topology(body.topology)
    if body.source not in topo.devices:
        raise HTTPException(422, f"no device '{body.source}'")
    net = session.network_for(body.session_id, topo)
    dst = resolve_target(net, body.to)
    if dst is None:
        raise HTTPException(422, f"'{body.to}' has no IP address")
    if body.proto == "tcp":
        r = net.tcp_connect(body.source, dst, body.port or 80)
        ok = r.status == "open"
    else:
        r = net.ping_once(body.source, dst)
        ok = r.status == "reply"
    events = [e.to_dict() for e in net.flow_events(r.flow)]
    return {"ok": ok, "status": r.status, "destination": str(dst), "reason": "" if ok else r.reason,
            "from": r.from_ip, "path": forward_path(net, r.flow, body.source, dst), "events": events}


@app.post("/api/labs/{lab_id}/simulate")
def simulate(lab_id: str, body: ValidateBody):
    """Quick, unsaved grading run with the simulator."""
    return grade(get_lab(lab_id), body.topology, "simulate")


def _run_submission(submission_id: int) -> None:
    logs = live_logs.setdefault(submission_id, [])
    with Session(engine) as db:
        sub = db.get(Submission, submission_id)
        lab = get_lab(sub.lab_id)
        sub.status = "running"
        db.add(sub)
        db.commit()
        topology, mode = json.loads(sub.topology), sub.mode
    if mode == "docker":
        logs.append("waiting for a free Docker slot")
        with docker_slots:
            report = grade(lab, topology, "docker", log=logs.append)
    else:
        report = grade(lab, topology, "simulate", log=logs.append)
    with Session(engine) as db:
        sub = db.get(Submission, submission_id)
        sub.status, sub.score, sub.max_score = report["status"], report["score"], report["maxScore"]
        sub.report = json.dumps(report)
        sub.finished_at = utcnow()
        db.add(sub)
        db.commit()
    live_logs.pop(submission_id, None)


@app.post("/api/submissions")
def create_submission(body: SubmitBody, background: BackgroundTasks, db: Session = Depends(get_session)):
    lab = get_lab(body.lab_id)
    topo, _ = parse_topology(body.topology)
    stored = topo.dump() if topo else {"raw": body.topology}
    sub = Submission(lab_id=lab.id, student_name=body.student_name.strip(), roll_number=body.roll_number.strip(),
                     mode=body.mode, max_score=lab.max_score, topology=json.dumps(stored))
    db.add(sub)
    db.commit()
    db.refresh(sub)
    live_logs[sub.id] = []
    background.add_task(_run_submission, sub.id)
    return sub.to_api()


@app.get("/api/submissions")
def list_submissions(lab_id: str | None = None, student: str | None = None, db: Session = Depends(get_session)):
    query = select(Submission).order_by(Submission.created_at.desc())
    if lab_id:
        query = query.where(Submission.lab_id == lab_id)
    if student:
        query = query.where(Submission.student_name == student)
    return [s.to_api(full=False) for s in db.exec(query).all()]


@app.get("/api/submissions/export.csv")
def export_csv(lab_id: str | None = None, db: Session = Depends(get_session)):
    query = select(Submission).order_by(Submission.lab_id, Submission.student_name, Submission.created_at)
    if lab_id:
        query = query.where(Submission.lab_id == lab_id)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["id", "lab", "student", "roll", "mode", "status", "score", "maxScore", "submittedAt"])
    for s in db.exec(query).all():
        writer.writerow([s.id, s.lab_id, s.student_name, s.roll_number, s.mode, s.status, s.score, s.max_score, s.created_at.isoformat()])
    buf.seek(0)
    return StreamingResponse(buf, media_type="text/csv", headers={"Content-Disposition": "attachment; filename=netlab-grades.csv"})


@app.get("/api/submissions/{submission_id}")
def get_submission(submission_id: int, db: Session = Depends(get_session)):
    sub = db.get(Submission, submission_id)
    if sub is None:
        raise HTTPException(404, "submission not found")
    return sub.to_api(live_logs=live_logs.get(submission_id))


# -- the built frontend (production: one service serves both the app and the API) ----------
STATIC_DIR = Path(os.environ.get("NETLAB_STATIC", Path(__file__).resolve().parents[2] / "frontend" / "dist")).resolve()

if (STATIC_DIR / "index.html").is_file():
    app.mount("/assets", StaticFiles(directory=STATIC_DIR / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def frontend(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "not found")
        file = (STATIC_DIR / path).resolve()
        if path and file.is_file() and file.is_relative_to(STATIC_DIR):
            return FileResponse(file)
        return FileResponse(STATIC_DIR / "index.html")  # client-side routes like /labs/lab1-first-network
