"""NETLAB v2 topology model: Packet Tracer style devices joined port to port.

Devices:
  pc / server   one NIC (FastEthernet0), IP configuration like Packet Tracer's Desktop > IP Configuration
  router        GigabitEthernet0/0-0/2 (+ sub-interfaces), static routes, ACLs; interfaces start shut down
  switch        FastEthernet0/1-24 + GigabitEthernet0/1-2, VLANs, access/trunk ports; ports start up
"""

from __future__ import annotations

import re
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.alias_generators import to_camel

DeviceType = Literal["pc", "server", "router", "switch"]
NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,19}$")

PORTS: dict[str, list[str]] = {
    "pc": ["FastEthernet0"],
    "server": ["FastEthernet0"],
    "router": ["GigabitEthernet0/0", "GigabitEthernet0/1", "GigabitEthernet0/2"],
    "switch": [f"FastEthernet0/{i}" for i in range(1, 25)] + ["GigabitEthernet0/1", "GigabitEthernet0/2"],
}
DEFAULT_VLANS = {1: "default"}
RESERVED_VLANS = {1002: "fddi-default", 1003: "token-ring-default", 1004: "fddinet-default", 1005: "trnet-default"}


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class Position(CamelModel):
    x: float = 0
    y: float = 0


# --- PC / server ------------------------------------------------------------------
class HostIp(CamelModel):
    address: str = ""
    mask: str = ""
    gateway: str = ""
    dns: str = ""
    dhcp: bool = False  # ask a DHCP server instead of using the fields above


class Service(CamelModel):
    proto: Literal["tcp"] = "tcp"
    port: int = Field(ge=1, le=65535)


class HostConfig(CamelModel):
    ip: HostIp = Field(default_factory=HostIp)
    services: list[Service] = Field(default_factory=list)


# --- router -----------------------------------------------------------------------
class RouterInterface(CamelModel):
    ip: str = ""
    mask: str = ""
    shutdown: bool = True
    description: str = ""
    acl_in: str | None = None
    acl_out: str | None = None
    vlan: int | None = None  # sub-interfaces: encapsulation dot1Q <vlan>
    helper: str | None = None  # ip helper-address (DHCP relay)
    ospf_cost: int | None = None


class StaticRoute(CamelModel):
    network: str
    mask: str
    next_hop: str


class PortMatch(CamelModel):
    op: Literal["eq", "neq", "gt", "lt", "range"]
    port: int
    port2: int | None = None


class AclEntry(CamelModel):
    seq: int
    action: Literal["permit", "deny"]
    proto: Literal["ip", "icmp", "tcp", "udp"] = "ip"  # standard ACLs: always "ip" (source only)
    src: str = "0.0.0.0"
    src_wildcard: str = "255.255.255.255"
    src_port: PortMatch | None = None
    dst: str = "0.0.0.0"
    dst_wildcard: str = "255.255.255.255"
    dst_port: PortMatch | None = None
    established: bool = False
    icmp_type: Literal["echo", "echo-reply"] | None = None


class Acl(CamelModel):
    kind: Literal["standard", "extended"]
    entries: list[AclEntry] = Field(default_factory=list)


class DhcpPool(CamelModel):
    network: str = ""
    mask: str = ""
    default_router: str = ""
    dns: str = ""


class DhcpExcluded(CamelModel):
    start: str
    end: str


class OspfNetwork(CamelModel):
    network: str
    wildcard: str
    area: int = 0


class Ospf(CamelModel):
    process_id: int = 1
    router_id: str = ""
    networks: list[OspfNetwork] = Field(default_factory=list)
    passive: list[str] = Field(default_factory=list)  # interface names
    default_originate: bool = False


class RouterConfig(CamelModel):
    interfaces: dict[str, RouterInterface] = Field(default_factory=dict)
    routes: list[StaticRoute] = Field(default_factory=list)
    acls: dict[str, Acl] = Field(default_factory=dict)
    dhcp_pools: dict[str, DhcpPool] = Field(default_factory=dict)
    dhcp_excluded: list[DhcpExcluded] = Field(default_factory=list)
    ospf: Ospf | None = None


# --- switch -----------------------------------------------------------------------
class SwitchPort(CamelModel):
    mode: Literal["access", "trunk"] = "access"
    access_vlan: int = 1
    native_vlan: int = 1
    allowed_vlans: str = "all"  # "all" or "10,20,30-40"
    shutdown: bool = False
    description: str = ""


class SwitchConfig(CamelModel):
    vlans: dict[int, str] = Field(default_factory=lambda: dict(DEFAULT_VLANS))
    ports: dict[str, SwitchPort] = Field(default_factory=dict)


# --- device / link / topology -------------------------------------------------------
class Device(CamelModel):
    type: DeviceType
    position: Position | None = None
    host: HostConfig | None = None
    router: RouterConfig | None = None
    switch: SwitchConfig | None = None

    @model_validator(mode="after")
    def _fill(self) -> Device:
        if self.type in ("pc", "server") and self.host is None:
            self.host = HostConfig()
        if self.type == "router":
            self.router = self.router or RouterConfig()
            for port in PORTS["router"]:
                self.router.interfaces.setdefault(port, RouterInterface())
        if self.type == "switch":
            self.switch = self.switch or SwitchConfig()
            self.switch.vlans.setdefault(1, "default")
            for port in PORTS["switch"]:
                self.switch.ports.setdefault(port, SwitchPort())
        return self

    @property
    def ports(self) -> list[str]:
        return PORTS[self.type]


class LinkEnd(CamelModel):
    device: str
    port: str


class Link(CamelModel):
    a: LinkEnd
    b: LinkEnd


class Topology(CamelModel):
    name: str = "topology"
    devices: dict[str, Device] = Field(default_factory=dict)
    links: list[Link] = Field(default_factory=list)

    @field_validator("devices")
    @classmethod
    def _names(cls, value: dict) -> dict:
        for name in value:
            if not NAME_RE.match(name):
                raise ValueError(f"invalid device name '{name}': letters, digits, - or _, start with a letter, max 20 chars")
        return value

    @classmethod
    def from_yaml(cls, text: str) -> Topology:
        data = yaml.safe_load(text) or {}
        if not isinstance(data, dict):
            raise ValueError("topology must be a mapping")
        return cls.model_validate(data)

    @classmethod
    def load(cls, source: str | dict) -> Topology:
        return cls.model_validate(source) if isinstance(source, dict) else cls.from_yaml(source)

    def dump(self) -> dict:
        return self.model_dump(by_alias=True, mode="json", exclude_none=True)

    # --- link helpers ---
    def peer(self, device: str, port: str) -> LinkEnd | None:
        for link in self.links:
            if link.a.device == device and link.a.port == port:
                return link.b
            if link.b.device == device and link.b.port == port:
                return link.a
        return None

    def rename_device(self, old: str, new: str) -> None:
        if old == new:
            return
        self.devices = {(new if k == old else k): v for k, v in self.devices.items()}
        for link in self.links:
            for end in (link.a, link.b):
                if end.device == old:
                    end.device = new
