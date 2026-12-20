"""OSPF: neighbours and shortest-path routes (single process per router, multiple areas around area 0).

Two routers become neighbours when their interfaces share a broadcast domain, a subnet and an area, and
neither side is passive. Routes are the converged result; hellos and LSAs are not simulated packet by packet.
"""

from __future__ import annotations

import heapq
from collections import defaultdict
from dataclasses import dataclass
from ipaddress import IPv4Network
from typing import TYPE_CHECKING

from app.net.addr import parse_ip, short_iface, wildcard_match

if TYPE_CHECKING:
    from app.net.engine import L3If, Network

DEFAULT_ROUTE = IPv4Network("0.0.0.0/0")


@dataclass
class OspfIf:
    l3: L3If
    area: int
    cost: int
    passive: bool


def area_of(net: Network, device: str, i: L3If) -> int | None:
    proc = net.devices[device].router.ospf
    if proc is None:
        return None
    hits = [n for n in proc.networks if wildcard_match(i.ip, n.network, n.wildcard)]
    return min(hits, key=lambda n: int(parse_ip(n.wildcard) or 0)).area if hits else None


def interfaces(net: Network, device: str) -> list[OspfIf]:
    dev = net.devices[device]
    if dev.type != "router" or dev.router.ospf is None:
        return []
    out = []
    for i in net.l3[device]:
        area = area_of(net, device, i) if net.l3_up(i) else None
        if area is not None:
            out.append(OspfIf(i, area, dev.router.interfaces[i.name].ospf_cost or 1, i.name in dev.router.ospf.passive))
    return out


def router_id(net: Network, device: str) -> str:
    proc = net.devices[device].router.ospf
    if proc and proc.router_id:
        return proc.router_id
    ips = [i.ip for i in net.l3[device] if net.l3_up(i)]
    return str(max(ips)) if ips else "0.0.0.0"


def neighbors(net: Network, device: str, ifs: dict[str, list[OspfIf]] | None = None) -> list[tuple[OspfIf, str, OspfIf]]:
    """[(my interface, neighbour device, its interface)]"""
    mine = ifs[device] if ifs else interfaces(net, device)
    out = []
    for a in mine:
        segment = net.segments.get((device, a.l3.name))
        if segment is None or a.passive:
            continue
        for other, dev in net.devices.items():
            if other == device or dev.type != "router" or dev.router.ospf is None or router_id(net, other) == router_id(net, device):
                continue
            for b in (ifs[other] if ifs else interfaces(net, other)):
                if (net.segments.get((other, b.l3.name)) == segment and b.l3.network == a.l3.network
                        and b.area == a.area and not b.passive):
                    out.append((a, other, b))
    return out


def _spf(start: str, edges: dict[str, list]) -> dict[str, tuple[int, tuple | None]]:
    """Dijkstra inside one area: router -> (cost, first hop as (my L3 interface, next-hop IP))."""
    best: dict[str, tuple[int, tuple | None]] = {}
    heap = [(0, 0, start, None)]
    while heap:
        cost, order, node, hop = heapq.heappop(heap)
        if node in best:
            continue
        best[node] = (cost, hop)
        for link_cost, peer, l3, via in edges.get(node, []):
            if peer not in best:
                first = hop or (l3, via)
                heapq.heappush(heap, (cost + link_cost, int(first[1]), peer, first))
    return best


def compute(net: Network) -> dict[str, list[dict]]:
    ifs = {d: interfaces(net, d) for d, dev in net.devices.items() if dev.type == "router" and dev.router.ospf}
    if not ifs:
        return {}
    areas = sorted({i.area for group in ifs.values() for i in group})
    edges: dict[int, dict[str, list]] = {a: defaultdict(list) for a in areas}
    nets: dict[int, dict[str, dict[IPv4Network, int]]] = {a: defaultdict(dict) for a in areas}
    for d, group in ifs.items():
        for a, other, b in neighbors(net, d, ifs):
            edges[a.area][d].append((a.cost, other, a.l3, b.l3.ip))
        originate = net.devices[d].router.ospf.default_originate and any(
            r["net"] == DEFAULT_ROUTE for r in net.local_routes(d))
        for i in group:
            known = nets[i.area][d]
            known[i.l3.network] = min(i.cost, known.get(i.l3.network, i.cost))
            if originate:
                known[DEFAULT_ROUTE] = 0
    dist = {a: {d: _spf(d, edges[a]) for d in nets[a]} for a in areas}

    Table = dict  # network -> (cost, hop)

    def offer(table: Table, network: IPv4Network, cost: int, hop) -> None:
        if network not in table or cost < table[network][0]:
            table[network] = (cost, hop)

    intra: dict[int, dict[str, Table]] = {a: {} for a in areas}
    for a in areas:
        for d, reach in dist[a].items():
            table: Table = {}
            for other, (cost, hop) in reach.items():
                for network, c in nets[a][other].items():
                    offer(table, network, cost + c, hop)
            intra[a][d] = table

    member = {d: {i.area for i in group} for d, group in ifs.items()}
    borders = [d for d, m in member.items() if 0 in m and len(m) > 1]
    summary: dict[str, Table] = {d: {} for d in ifs}  # inter-area routes
    for d in ifs:
        if 0 not in member[d]:
            continue
        for b in borders:
            if b == d or b not in dist[0].get(d, {}):
                continue
            cost, hop = dist[0][d][b]
            for a in member[b] - {0}:
                for network, (c, _) in intra[a][b].items():
                    offer(summary[d], network, cost + c, hop)
    for d in ifs:
        if 0 in member[d]:
            continue
        for a in member[d]:
            for b in borders:
                if b not in dist[a].get(d, {}):
                    continue
                cost, hop = dist[a][d][b]
                tables = [intra[x][b] for x in member[b] if x != a] + [summary[b]]
                for table in tables:
                    for network, (c, _) in table.items():
                        offer(summary[d], network, cost + c, hop)

    out: dict[str, list[dict]] = {}
    for d in ifs:
        best: dict[IPv4Network, tuple[int, tuple | None, str]] = {}
        for a in member[d]:
            for network, (cost, hop) in intra[a].get(d, {}).items():
                if network not in best or cost < best[network][0]:
                    best[network] = (cost, hop, "O")
        for network, (cost, hop) in summary[d].items():
            best.setdefault(network, (cost, hop, "O IA"))
        rows = []
        for network, (cost, hop, code) in best.items():
            if hop is None:
                continue  # directly connected
            if network == DEFAULT_ROUTE:
                code, cost = "O*E2", 1
            rows.append({"code": code, "net": network, "via": hop[1], "iface": hop[0].name, "l3": hop[0], "ad": 110, "metric": cost})
        out[d] = rows
    return out


def explain(net: Network, device: str) -> str:
    """Why this router may be missing OSPF routes, in student language."""
    dev = net.devices[device]
    if dev.type != "router" or dev.router.ospf is None:
        return f"OSPF is not running on {device} ('router ospf 1')"
    notes = []
    mine = {i.l3.name: i for i in interfaces(net, device)}
    for i in net.l3[device]:
        label = f"{device} {short_iface(i.name)}"
        segment = net.segments.get((device, i.name))
        peers = [(d, j) for d, o in net.devices.items() if o.type == "router" and d != device for j in net.l3[d]
                 if segment is not None and net.segments.get((d, j.name)) == segment]
        if not net.l3_up(i):
            notes.append(f"{label} is down")
            continue
        if i.name not in mine:
            notes.append(f"{label} ({i.network}) is not covered by a 'network' statement")
            continue
        for d, j in peers:
            other = next((x for x in interfaces(net, d) if x.l3.name == j.name), None)
            there = f"{d} {short_iface(j.name)}"
            if other is None:
                notes.append(f"{there} does not run OSPF on the link to {label}")
            elif i.network != j.network:
                notes.append(f"{label} and {there} are in different subnets")
            elif other.area != mine[i.name].area:
                notes.append(f"area mismatch: {label} is in area {mine[i.name].area}, {there} is in area {other.area}")
            elif mine[i.name].passive or other.passive:
                notes.append(f"{label if mine[i.name].passive else there} is a passive interface, so no neighbour forms there")
            elif router_id(net, d) == router_id(net, device):
                notes.append(f"{device} and {d} have the same router ID {router_id(net, d)}")
    if not notes:
        notes = [n for d, o in net.devices.items() if d != device and o.type == "router"
                 for n in [_local_problem(net, d)] if n]
    return "; ".join(dict.fromkeys(notes))


def _local_problem(net: Network, device: str) -> str:
    if net.devices[device].router.ospf is None:
        return f"OSPF is not running on {device}"
    missing = [i for i in net.l3[device] if net.l3_up(i) and area_of(net, device, i) is None]
    return f"{device} {short_iface(missing[0].name)} ({missing[0].network}) is not covered by a 'network' statement" if missing else ""
