"""Evaluate one assignment check against a runner (Docker or simulator)."""

from __future__ import annotations

from ipaddress import IPv4Address, IPv4Interface, IPv4Network

from app.assignment import Check, InterfaceCheck, PathCheck, PingCheck, RouteCheck, TcpCheck
from app.grader.simulator import Simulator
from app.topology import Topology


def _normalize_destination(value: str) -> str:
    return "default" if value in ("default", "0.0.0.0/0") else str(IPv4Network(value, strict=False))


def _require_node(topo: Topology, name: str) -> None:
    if name not in topo.nodes:
        raise ValueError(f"your topology has no node named '{name}'")


def run_check(check: Check, topo: Topology, runner, sim: Simulator) -> dict:
    result = {
        "id": check.id,
        "title": check.title,
        "type": check.type,
        "points": check.points,
        "earned": 0,
        "passed": False,
        "message": "",
        "hint": check.hint,
        "diagnosis": None,
        "output": "",
        "path": [],
    }
    try:
        passed = _evaluate(check, topo, runner, sim, result)
    except ValueError as exc:
        passed = False
        result["message"] = str(exc)
    result["passed"] = passed
    result["earned"] = check.points if passed else 0
    if passed:
        result["hint"] = None
    return result


def _evaluate(check: Check, topo: Topology, runner, sim: Simulator, result: dict) -> bool:
    if isinstance(check, (PingCheck, TcpCheck)):
        _require_node(topo, check.source)
        dst = topo.resolve_target(check.to)
        if isinstance(check, PingCheck):
            probe, proto, port, verb = runner.ping(check.source, dst), "icmp", None, "ping"
        else:
            probe, proto, port, verb = runner.tcp(check.source, dst, check.port), "tcp", check.port, f"connect to tcp/{check.port} on"
        want = check.expect == "success"
        result["output"] = probe.output
        result["path"] = probe.hops
        result["message"] = f"{check.source} {'can' if probe.ok else 'cannot'} {verb} {check.to} ({dst})"
        if probe.ok != want:
            result["message"] += f", expected it {'to work' if want else 'to be blocked'}"
            result["diagnosis"] = sim.explain(check.source, dst, proto, port)
        return probe.ok == want

    if isinstance(check, RouteCheck):
        _require_node(topo, check.node)
        want_dst = _normalize_destination(check.destination)
        want_via = topo.resolve_target(check.via) if check.via else None
        routes = runner.routes(check.node)
        result["output"] = "\n".join(f"{d} via {v}" if v else f"{d} connected" for d, v in routes)
        for dst, via in routes:
            if _normalize_destination(dst) != want_dst:
                continue
            if want_via is None or (via and IPv4Address(via) == want_via):
                result["message"] = f"{check.node} has a route to {want_dst}" + (f" via {want_via}" if want_via else "")
                return True
            result["message"] = f"{check.node} routes {want_dst} via {via}, expected via {want_via}"
            return False
        result["message"] = f"{check.node} has no route to {want_dst}"
        return False

    if isinstance(check, InterfaceCheck):
        _require_node(topo, check.node)
        addrs = [IPv4Interface(a) for a in runner.addresses(check.node).get(check.network, [])]
        result["output"] = ", ".join(map(str, addrs)) or "(no address)"
        if not addrs:
            result["message"] = f"{check.node} has no IP address on '{check.network}'"
            return False
        if check.ip:
            ok = IPv4Interface(check.ip) in addrs
            result["message"] = f"{check.node} on '{check.network}' has {result['output']}" + ("" if ok else f", expected {check.ip}")
            return ok
        if check.subnet:
            subnet = IPv4Network(check.subnet)
        else:
            net = topo.networks.get(check.network)
            subnet = net.subnet if net else None
        ok = subnet is None or any(a.network == subnet for a in addrs)
        result["message"] = f"{check.node} on '{check.network}' has {result['output']}" + ("" if ok else f", expected an address in {subnet}")
        return ok

    if isinstance(check, PathCheck):
        _require_node(topo, check.source)
        dst = topo.resolve_target(check.to)
        probe = runner.path(check.source, dst)
        result["output"] = probe.output
        result["path"] = probe.hops
        remaining = iter(probe.hops)
        ok = probe.ok and all(node in remaining for node in check.through)  # ordered subsequence
        shown = " -> ".join(probe.hops) or "(nothing)"
        result["message"] = f"traffic {check.source} to {check.to} went {shown}" + ("" if ok else f", expected it through {' -> '.join(check.through)}")
        if not ok:
            result["diagnosis"] = sim.explain(check.source, dst)
        return ok

    raise ValueError(f"unsupported check type '{check.type}'")
