"""Assignment schema: what an instructor publishes (requirements + checks)."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal, Union

import yaml
from pydantic import Field

from app.net.model import CamelModel, DeviceType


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
    device: str
    destination: str  # "default" or CIDR
    via: str | None = None  # device name, Device:Port or IP
    protocol: Literal["static", "ospf"] | None = None  # how the route must be learned


class InterfaceCheck(CheckBase):
    type: Literal["interface"]
    device: str
    port: str  # e.g. Gi0/0, GigabitEthernet0/0.10, Fa0
    ip: str | None = None  # exact "10.0.1.1/24"
    subnet: str | None = None  # or any address in this subnet
    first: str | None = None  # lowest acceptable address (to check DHCP exclusions)
    method: Literal["static", "dhcp"] | None = None  # PCs/servers: how the address must be set
    up: bool = True  # also require the interface to be up/up


class PathCheck(CheckBase):
    type: Literal["path"]
    source: str = Field(alias="from")
    to: str
    through: list[str]


class VlanCheck(CheckBase):
    type: Literal["vlan"]
    device: str
    port: str
    vlan: int | None = None  # access VLAN expected
    mode: Literal["access", "trunk"] | None = None


class AclCheck(CheckBase):
    """An ACL is applied. Leave port/direction out to accept any interface, and let traffic checks judge the policy."""

    type: Literal["acl"]
    device: str
    port: str | None = None
    direction: Literal["in", "out"] | None = None
    kind: Literal["standard", "extended"] | None = None


Check = Annotated[Union[PingCheck, TcpCheck, RouteCheck, InterfaceCheck, PathCheck, VlanCheck, AclCheck],
                  Field(discriminator="type")]


class Requirements(CamelModel):
    devices: dict[str, DeviceType] = Field(default_factory=dict)
    max_devices: int | None = None


class Assignment(CamelModel):
    id: str
    title: str
    summary: str = ""
    difficulty: Literal["easy", "medium", "hard"] = "easy"
    order: int = 100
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
    found = [Assignment.from_file(p) for p in sorted(folder.glob("*.yaml"))]
    return {a.id: a for a in sorted(found, key=lambda a: (a.order, a.id))}
