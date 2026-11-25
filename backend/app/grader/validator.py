"""Static validation: catch configuration mistakes before anything is deployed."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from ipaddress import IPv4Address
from typing import TYPE_CHECKING, Literal

from pydantic import ValidationError

from app.topology import Topology

if TYPE_CHECKING:
    from app.assignment import Assignment


@dataclass
class Issue:
    level: Literal["error", "warning"]
    code: str
    message: str
    path: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


def parse_topology(source: str | dict) -> tuple[Topology | None, list[Issue]]:
    """Accepts YAML text (editor's YAML tab, files) or an already-parsed dict (visual editor)."""
    try:
        if isinstance(source, dict):
            return Topology.model_validate(source), []
        return Topology.from_yaml(source), []
    except ValidationError as exc:
        issues = [
            Issue("error", "schema", err["msg"], ".".join(str(part) for part in err["loc"])) for err in exc.errors()
        ]
        return None, issues
    except Exception as exc:  # YAML syntax errors and friends
        return None, [Issue("error", "syntax", str(exc))]


def validate(topo: Topology, assignment: Assignment | None = None) -> list[Issue]:
    issues: list[Issue] = []
    err = lambda code, msg, path="": issues.append(Issue("error", code, msg, path))  # noqa: E731
    warn = lambda code, msg, path="": issues.append(Issue("warning", code, msg, path))  # noqa: E731

    seen_ips: dict[IPv4Address, str] = {}
    used_networks: set[str] = set()

    for name, node in topo.nodes.items():
        if not node.interfaces:
            warn("not-connected", f"{name} is not connected to anything yet", f"nodes.{name}")
        if node.kind == "router" and len(node.interfaces) < 2:
            warn("router-one-interface", f"router {name} has fewer than 2 interfaces, it cannot route anything", f"nodes.{name}")

        node_networks: set[str] = set()
        for i, iface in enumerate(node.interfaces):
            path = f"nodes.{name}.interfaces.{i}"
            net = topo.networks.get(iface.network)
            if net is None:
                err("unknown-network", f"{name} connects to unknown network '{iface.network}'", path)
                continue
            used_networks.add(iface.network)
            if iface.network in node_networks:
                err("duplicate-link", f"{name} has two interfaces on network '{iface.network}'", path)
            node_networks.add(iface.network)

            if iface.ip is None:
                warn("no-ip", f"{name}'s interface on '{iface.network}' has no IP address", path)
                continue
            ip = iface.ip.ip
            subnet = iface.ip.network
            if subnet.prefixlen < 31 and ip in (subnet.network_address, subnet.broadcast_address):
                err("reserved-ip", f"{name} uses {ip}, the {'network' if ip == subnet.network_address else 'broadcast'} address of {subnet}", path)
            if ip in seen_ips:
                err("duplicate-ip", f"{ip} is used by both {seen_ips[ip]} and {name}", path)
            seen_ips[ip] = name
            if net.subnet and iface.ip.network != net.subnet:
                err("wrong-subnet", f"{name} has {iface.ip} on '{iface.network}', but that network is {net.subnet}", path)

        # overlapping connected subnets on one node confuse routing
        nets = [iface.ip.network for iface in node.interfaces if iface.ip]
        for a in range(len(nets)):
            for b in range(a + 1, len(nets)):
                if nets[a].overlaps(nets[b]):
                    warn("overlapping-subnets", f"{name} has overlapping subnets {nets[a]} and {nets[b]}", f"nodes.{name}")

        connected = [iface.ip.network for iface in node.interfaces if iface.ip]
        for i, route in enumerate(node.routes):
            path = f"nodes.{name}.routes.{i}"
            if not any(route.via in net for net in connected):
                err("unreachable-next-hop", f"{name}: next hop {route.via} is not on any directly connected subnet", path)
            elif not topo.owners(route.via):
                warn("unknown-next-hop", f"{name}: next hop {route.via} does not belong to any node", path)
            if route.via in [iface.ip.ip for iface in node.interfaces if iface.ip]:
                err("self-next-hop", f"{name}: next hop {route.via} is its own address", path)

    for net_name, net in topo.networks.items():
        attached = sum(1 for node in topo.nodes.values() for i in node.interfaces if i.network == net_name)
        if net.kind == "link" and attached > 2:
            err("link-too-many", f"cable '{net_name}' connects {attached} devices, a cable joins exactly 2 (use a switch)", f"networks.{net_name}")
        if net_name not in used_networks:
            warn("unused-network", f"network '{net_name}' has no interfaces attached", f"networks.{net_name}")

    if assignment:
        req = assignment.requirements
        for node_name, kind in req.nodes.items():
            node = topo.nodes.get(node_name)
            if node is None:
                err("missing-node", f"the assignment requires a {kind} named '{node_name}'", "nodes")
            elif node.kind != kind:
                err("wrong-kind", f"'{node_name}' must be a {kind}, not a {node.kind}", f"nodes.{node_name}.kind")
        if req.max_nodes and len(topo.nodes) > req.max_nodes:
            err("too-many-nodes", f"at most {req.max_nodes} nodes are allowed, found {len(topo.nodes)}", "nodes")

    return issues
