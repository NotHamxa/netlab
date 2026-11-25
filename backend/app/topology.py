"""Topology schema: the virtual network a student submits."""

from __future__ import annotations

import re
from ipaddress import IPv4Address, IPv4Interface, IPv4Network
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic.alias_generators import to_camel

NAME_RE = re.compile(r"^[a-z][a-z0-9_-]{0,14}$")


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


def check_name(value: str) -> str:
    if not NAME_RE.match(value):
        raise ValueError(
            f"invalid name '{value}': use lowercase letters, digits, '-' or '_', start with a letter, max 15 chars"
        )
    return value


class Position(CamelModel):
    x: float = 0
    y: float = 0


class Interface(CamelModel):
    network: str
    ip: IPv4Interface | None = None  # address with prefix, e.g. 10.0.1.10/24; None = cabled but not configured


class Route(CamelModel):
    to: str  # "default" or a CIDR such as 10.0.2.0/24
    via: IPv4Address

    @field_validator("to")
    @classmethod
    def _check_to(cls, value: str) -> str:
        if value != "default":
            IPv4Network(value, strict=True)
        return value

    @property
    def destination(self) -> IPv4Network:
        return IPv4Network("0.0.0.0/0") if self.to == "default" else IPv4Network(self.to)


class FirewallRule(CamelModel):
    chain: Literal["INPUT", "FORWARD", "OUTPUT"] = "FORWARD"
    action: Literal["ACCEPT", "DROP", "REJECT"] = "DROP"
    proto: Literal["all", "tcp", "udp", "icmp"] = "all"
    src: IPv4Network | None = None
    dst: IPv4Network | None = None
    dport: int | None = Field(default=None, ge=1, le=65535)

    def iptables_args(self) -> list[str]:
        args = ["iptables", "-A", self.chain]
        if self.proto != "all":
            args += ["-p", self.proto]
        if self.src:
            args += ["-s", str(self.src)]
        if self.dst:
            args += ["-d", str(self.dst)]
        if self.dport and self.proto in ("tcp", "udp"):
            args += ["--dport", str(self.dport)]
        return args + ["-j", self.action]

    def matches(self, proto: str, src: IPv4Address, dst: IPv4Address, dport: int | None) -> bool:
        if self.proto != "all" and self.proto != proto:
            return False
        if self.src and src not in self.src:
            return False
        if self.dst and dst not in self.dst:
            return False
        if self.dport and self.dport != dport:
            return False
        return True


class Service(CamelModel):
    proto: Literal["tcp"] = "tcp"
    port: int = Field(ge=1, le=65535)


class Node(CamelModel):
    kind: Literal["host", "router"] = "host"
    position: Position | None = None
    interfaces: list[Interface] = Field(default_factory=list)
    routes: list[Route] = Field(default_factory=list)
    firewall: list[FirewallRule] = Field(default_factory=list)
    services: list[Service] = Field(default_factory=list)


class Network(CamelModel):
    kind: Literal["switch", "link"] = "switch"  # switch = LAN segment, link = direct cable between two devices
    subnet: IPv4Network | None = None  # optional: the subnet this segment is meant to carry
    description: str | None = None
    position: Position | None = None


class Topology(CamelModel):
    name: str = "topology"
    networks: dict[str, Network] = Field(default_factory=dict)
    nodes: dict[str, Node] = Field(default_factory=dict)

    @field_validator("networks", "nodes")
    @classmethod
    def _check_names(cls, value: dict) -> dict:
        for key in value:
            check_name(key)
        return value

    @classmethod
    def from_yaml(cls, text: str) -> Topology:
        data = yaml.safe_load(text) or {}
        if not isinstance(data, dict):
            raise ValueError("topology must be a YAML mapping")
        return cls.model_validate(data)

    def owners(self, ip: IPv4Address) -> list[tuple[str, Interface]]:
        """All (node, interface) pairs configured with this IP."""
        return [
            (name, iface)
            for name, node in self.nodes.items()
            for iface in node.interfaces
            if iface.ip and iface.ip.ip == ip
        ]

    def node_by_ip(self) -> dict[str, str]:
        return {str(i.ip.ip): name for name, node in self.nodes.items() for i in node.interfaces if i.ip}

    def resolve_target(self, target: str) -> IPv4Address:
        """'h2' -> first IP of h2, 'h2:lan2' -> IP of h2 on lan2, '10.0.2.10' -> that IP."""
        node_name, _, network = target.partition(":")
        node = self.nodes.get(node_name)
        if node is None:
            try:
                return IPv4Address(target)
            except ValueError:
                raise ValueError(f"unknown node or IP '{target}'") from None
        for iface in node.interfaces:
            if iface.ip and (not network or iface.network == network):
                return iface.ip.ip
        where = f" on network '{network}'" if network else ""
        raise ValueError(f"node '{node_name}' has no interface{where}")
