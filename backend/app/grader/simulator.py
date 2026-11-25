"""Pure-Python packet walker.

Used two ways:
  * as a runner, so labs can be graded without Docker (development, tests, demos)
  * as a diagnosis tool, to explain *why* a probe failed on any runner

Model: each node does a longest-prefix-match lookup over its connected subnets and static routes,
resolves the next hop on the outgoing segment (ARP), hosts never forward, routers do, and
iptables-like rules are applied statelessly (OUTPUT at the sender, FORWARD at routers, INPUT at the receiver).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from ipaddress import IPv4Address

from app.topology import FirewallRule, Interface, Topology

MAX_HOPS = 32


@dataclass
class Trace:
    delivered: bool
    hops: list[str]
    reason: str
    src_ip: IPv4Address | None = None


@dataclass
class Probe:
    ok: bool
    output: str = ""
    hops: list[str] = field(default_factory=list)


def describe_rule(rule: FirewallRule) -> str:
    parts = [rule.chain, rule.action, rule.proto]
    if rule.src:
        parts.append(f"src {rule.src}")
    if rule.dst:
        parts.append(f"dst {rule.dst}")
    if rule.dport:
        parts.append(f"dport {rule.dport}")
    return " ".join(parts)


class Simulator:
    def __init__(self, topo: Topology):
        self.topo = topo

    def lookup(self, node_name: str, dst: IPv4Address) -> tuple[IPv4Address | None, Interface] | None:
        """Longest prefix match. Returns (next hop or None if directly connected, outgoing interface)."""
        node = self.topo.nodes[node_name]
        best: tuple[int, int, IPv4Address | None, Interface] | None = None
        for iface in node.interfaces:
            if iface.ip and dst in iface.ip.network:
                cand = (iface.ip.network.prefixlen, 1, None, iface)  # connected routes win ties
                best = max(best, cand, key=lambda c: (c[0], c[1])) if best else cand
        for route in node.routes:
            if dst not in route.destination:
                continue
            out = next((i for i in node.interfaces if i.ip and route.via in i.ip.network), None)
            if out is None:
                continue  # the kernel would have refused this route
            cand = (route.destination.prefixlen, 0, route.via, out)
            best = max(best, cand, key=lambda c: (c[0], c[1])) if best else cand
        return (best[2], best[3]) if best else None

    def neighbor(self, network: str, ip: IPv4Address) -> str | None:
        for name, node in self.topo.nodes.items():
            if any(i.network == network and i.ip and i.ip.ip == ip for i in node.interfaces):
                return name
        return None

    def blocking_rule(self, node_name, chain, proto, src, dst, dport) -> FirewallRule | None:
        for rule in self.topo.nodes[node_name].firewall:
            if rule.chain == chain and rule.matches(proto, src, dst, dport):
                return None if rule.action == "ACCEPT" else rule
        return None

    def send(self, src_node: str, dst: IPv4Address, proto: str = "icmp", dport: int | None = None,
             src_ip: IPv4Address | None = None) -> Trace:
        if src_node not in self.topo.nodes:
            return Trace(False, [], f"there is no node named '{src_node}'")
        hops = [src_node]
        current = src_node
        for _ in range(MAX_HOPS):
            node = self.topo.nodes[current]
            if any(i.ip and i.ip.ip == dst for i in node.interfaces):
                if current != src_node:
                    rule = self.blocking_rule(current, "INPUT", proto, src_ip, dst, dport)
                    if rule:
                        return Trace(False, hops, f"{current} drops it with INPUT rule '{describe_rule(rule)}'", src_ip)
                return Trace(True, hops, "delivered", src_ip)

            if current != src_node:
                if node.kind != "router":
                    return Trace(False, hops, f"{current} is a host, it does not forward packets for {dst}", src_ip)
                rule = self.blocking_rule(current, "FORWARD", proto, src_ip, dst, dport)
                if rule:
                    return Trace(False, hops, f"{current} drops it with FORWARD rule '{describe_rule(rule)}'", src_ip)

            found = self.lookup(current, dst)
            if found is None:
                return Trace(False, hops, f"{current} has no route to {dst} (add a route or a default route)", src_ip)
            next_hop, out = found

            if current == src_node:
                src_ip = src_ip or out.ip.ip
                rule = self.blocking_rule(current, "OUTPUT", proto, src_ip, dst, dport)
                if rule:
                    return Trace(False, hops, f"{current} drops it with OUTPUT rule '{describe_rule(rule)}'", src_ip)

            target = next_hop or dst
            neighbor = self.neighbor(out.network, target)
            if neighbor is None:
                return Trace(
                    False, hops,
                    f"{current} sends it out on '{out.network}' to {target}, but nobody on that network has that address (ARP fails)",
                    src_ip,
                )
            hops.append(neighbor)
            current = neighbor
        return Trace(False, hops, "TTL expired: the packet is looping between routers", src_ip)

    def trace(self, src_node: str, dst: IPv4Address, proto: str = "icmp", dport: int | None = None) -> dict:
        """Forward and reply path, for the editor's 'send a packet' tool."""
        fwd = self.send(src_node, dst, proto, dport)
        result = {"ok": False, "forward": fwd.hops, "reply": [], "reason": fwd.reason}
        if not fwd.delivered:
            return result
        owner = fwd.hops[-1]
        if proto == "tcp" and not any(s.port == dport for s in self.topo.nodes[owner].services):
            result["reason"] = f"reached {owner} but nothing listens on tcp port {dport} (connection refused)"
            return result
        back = self.send(owner, fwd.src_ip, proto, None, src_ip=dst)
        result["reply"] = back.hops
        result["ok"] = back.delivered
        result["reason"] = "reply received" if back.delivered else f"reply failed: {back.reason}"
        return result

    def round_trip(self, src_node: str, dst: IPv4Address, proto: str, dport: int | None) -> tuple[bool, str, list[str]]:
        fwd = self.send(src_node, dst, proto, dport)
        path = " -> ".join(fwd.hops)
        if not fwd.delivered:
            return False, f"request {path}: {fwd.reason}", fwd.hops
        owner = fwd.hops[-1]
        if proto == "tcp" and not any(s.port == dport for s in self.topo.nodes[owner].services):
            return False, f"request reached {owner} but nothing listens on tcp port {dport} (connection refused)", fwd.hops
        back = self.send(owner, fwd.src_ip, proto, None, src_ip=dst)
        if not back.delivered:
            return False, f"request {path} arrived, but the reply {' -> '.join(back.hops)} failed: {back.reason}", fwd.hops
        return True, f"request {path}, reply {' -> '.join(back.hops)}", fwd.hops

    def explain(self, src_node: str, dst: IPv4Address, proto: str = "icmp", dport: int | None = None) -> str:
        return self.round_trip(src_node, dst, proto, dport)[1]


class SimRunner:
    """Runner backed by the simulator. Same interface as DockerRunner."""

    name = "simulate"

    def __init__(self, topo: Topology):
        self.topo = topo
        self.sim = Simulator(topo)

    def setup(self) -> list[str]:
        return [f"simulator ready: {len(self.topo.nodes)} nodes, {len(self.topo.networks)} networks"]

    def ping(self, src: str, dst: IPv4Address) -> Probe:
        ok, text, hops = self.sim.round_trip(src, dst, "icmp", None)
        return Probe(ok, text, hops)

    def tcp(self, src: str, dst: IPv4Address, port: int) -> Probe:
        ok, text, hops = self.sim.round_trip(src, dst, "tcp", port)
        return Probe(ok, text, hops)

    def path(self, src: str, dst: IPv4Address) -> Probe:
        # like real traceroute: hops only show up if their replies make it back
        ok, text, hops = self.sim.round_trip(src, dst, "icmp", None)
        return Probe(ok, text, hops)

    def routes(self, node: str) -> list[tuple[str, str | None]]:
        n = self.topo.nodes[node]
        entries = [(str(i.ip.network), None) for i in n.interfaces if i.ip]
        entries += [(r.to if r.to == "default" else str(r.destination), str(r.via)) for r in n.routes]
        return entries

    def addresses(self, node: str) -> dict[str, list[str]]:
        result: dict[str, list[str]] = {}
        for iface in self.topo.nodes[node].interfaces:
            if iface.ip:
                result.setdefault(iface.network, []).append(str(iface.ip))
        return result

    def teardown(self) -> None:
        pass
