"""Assignment schema: what an instructor publishes (requirements + checks)."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal, Union

import yaml
from pydantic import Field

from app.topology import CamelModel


class CheckBase(CamelModel):
    id: str
    title: str
    points: int = Field(default=1, ge=0)
    hint: str | None = None


class PingCheck(CheckBase):
    type: Literal["ping"]
    source: str = Field(alias="from")
    to: str
    expect: Literal["success", "fail"] = "success"


class TcpCheck(CheckBase):
    type: Literal["tcp"]
    source: str = Field(alias="from")
    to: str
    port: int = Field(ge=1, le=65535)
    expect: Literal["success", "fail"] = "success"


class RouteCheck(CheckBase):
    type: Literal["route"]
    node: str
    destination: str  # "default" or CIDR
    via: str | None = None  # node name or IP


class InterfaceCheck(CheckBase):
    type: Literal["interface"]
    node: str
    network: str
    ip: str | None = None  # exact address required, e.g. "10.0.1.10/24"
    subnet: str | None = None  # or: any address inside this subnet


class PathCheck(CheckBase):
    type: Literal["path"]
    source: str = Field(alias="from")
    to: str
    through: list[str]  # node names the traffic must pass, in order


Check = Annotated[Union[PingCheck, TcpCheck, RouteCheck, InterfaceCheck, PathCheck], Field(discriminator="type")]


class Requirements(CamelModel):
    nodes: dict[str, Literal["host", "router"]] = Field(default_factory=dict)
    max_nodes: int | None = None


class Assignment(CamelModel):
    id: str
    title: str
    summary: str = ""
    difficulty: Literal["easy", "medium", "hard"] = "easy"
    description: str = ""
    requirements: Requirements = Field(default_factory=Requirements)
    starter_topology: str = ""
    checks: list[Check] = Field(default_factory=list)

    @property
    def max_score(self) -> int:
        return sum(check.points for check in self.checks)

    @classmethod
    def from_file(cls, path: Path) -> Assignment:
        return cls.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))


def load_assignments(folder: Path) -> dict[str, Assignment]:
    assignments = {}
    for path in sorted(folder.glob("*.yaml")):
        assignment = Assignment.from_file(path)
        assignments[assignment.id] = assignment
    return assignments
