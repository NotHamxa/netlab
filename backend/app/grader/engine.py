"""Grading pipeline: parse -> validate -> deploy -> run checks -> report."""

from __future__ import annotations

import time
from typing import Callable, Literal

from app.assignment import Assignment
from app.grader.checks import run_check
from app.grader.simulator import SimRunner, Simulator
from app.grader.validator import parse_topology, validate

Mode = Literal["simulate", "docker"]


def grade(assignment: Assignment, topology: str | dict, mode: Mode, log: Callable[[str], None] | None = None) -> dict:
    started = time.monotonic()
    logs: list[str] = []

    def emit(line: str) -> None:
        logs.append(line)
        if log:
            log(line)

    report = {
        "mode": mode,
        "status": "done",
        "score": 0,
        "maxScore": assignment.max_score,
        "issues": [],
        "checks": [],
        "logs": logs,
        "durationMs": 0,
    }

    topo, issues = parse_topology(topology)
    if topo:
        issues += validate(topo, assignment)
    report["issues"] = [issue.to_dict() for issue in issues]
    errors = [i for i in issues if i.level == "error"]
    if topo is None or errors:
        report["status"] = "invalid"
        emit(f"validation failed with {len(errors)} error(s), nothing was deployed")
        report["checks"] = [
            {"id": c.id, "title": c.title, "type": c.type, "points": c.points, "earned": 0, "passed": False,
             "message": "not run: fix the validation errors first", "hint": c.hint, "diagnosis": None, "output": "", "path": []}
            for c in assignment.checks
        ]
        report["durationMs"] = int((time.monotonic() - started) * 1000)
        return report

    sim = Simulator(topo)
    if mode == "docker":
        from app.grader.docker_runner import DockerRunner

        runner = DockerRunner(topo, log=emit)
    else:
        runner = SimRunner(topo)

    try:
        for line in runner.setup():
            emit(line)
        for i, check in enumerate(assignment.checks, start=1):
            emit(f"check {i}/{len(assignment.checks)}: {check.title}")
            result = run_check(check, topo, runner, sim)
            emit(f"  {'PASS' if result['passed'] else 'FAIL'} {result['message']}")
            report["checks"].append(result)
    except Exception as exc:  # deployment problems, Docker not running, ...
        report["status"] = "error"
        emit(f"error: {exc}")
    finally:
        try:
            runner.teardown()
        except Exception as exc:
            emit(f"teardown problem: {exc}")

    report["score"] = sum(c["earned"] for c in report["checks"])
    report["durationMs"] = int((time.monotonic() - started) * 1000)
    return report
