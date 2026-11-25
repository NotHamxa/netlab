"""SQLite storage for submissions. Labs live as YAML files in backend/labs/."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path

from sqlmodel import Field, Session, SQLModel, create_engine

DB_PATH = Path(os.environ.get("NETLAB_DB", Path(__file__).resolve().parents[1] / "netlab.db"))
engine = create_engine(f"sqlite:///{DB_PATH}", connect_args={"check_same_thread": False})


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Submission(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    lab_id: str = Field(index=True)
    student_name: str = Field(index=True)
    roll_number: str = ""
    mode: str = "simulate"
    status: str = "queued"  # queued, running, done, invalid, error
    score: int = 0
    max_score: int = 0
    topology: str = "{}"  # JSON of the submitted topology
    report: str = "{}"  # JSON report from the grading engine
    created_at: datetime = Field(default_factory=utcnow)
    finished_at: datetime | None = None

    def to_api(self, full: bool = True, live_logs: list[str] | None = None) -> dict:
        data = {
            "id": self.id,
            "labId": self.lab_id,
            "studentName": self.student_name,
            "rollNumber": self.roll_number,
            "mode": self.mode,
            "status": self.status,
            "score": self.score,
            "maxScore": self.max_score,
            "createdAt": self.created_at.isoformat(),
            "finishedAt": self.finished_at.isoformat() if self.finished_at else None,
        }
        if full:
            data["topology"] = json.loads(self.topology)
            data["report"] = json.loads(self.report)
            if live_logs is not None and self.status in ("queued", "running"):
                data["report"] = {**data["report"], "logs": live_logs}
        return data


def init_db() -> None:
    SQLModel.metadata.create_all(engine)


def get_session():
    with Session(engine) as session:
        yield session
