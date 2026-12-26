"""Broadcast domains: which router and host interfaces hear each other's broadcasts.

A switch joins every device cabled to it into one broadcast domain; a router ends one. Used by DHCP (a DHCP
request is a broadcast) and by the Docker grader (each broadcast domain becomes one Docker network).
"""

from __future__ import annotations


def l2_domains(net) -> dict[tuple[str, str], int]:
    """Returns {(device, interface): domain id} for every router or host interface that shares a domain."""
    parent: dict = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        parent[find(a)] = find(b)

    def node(device: str, port: str):
        """What sits on this end of a cable: the whole switch, or one router/host interface."""
        if not net.admin_up(device, port):
            return None
        return ("sw", device) if net.devices[device].type == "switch" else ("ep", device, port)

    for link in net.topo.links:
        a, b = (link.a.device, link.a.port), (link.b.device, link.b.port)
        if a not in net.mac or b not in net.mac:
            continue
        na, nb = node(*a), node(*b)
        if na is not None and nb is not None:
            union(na, nb)
    ids: dict = {}
    out: dict[tuple[str, str], int] = {}
    for n in list(parent):
        if n[0] == "ep":
            out[(n[1], n[2])] = ids.setdefault(find(n), len(ids))
    # only keep domains with at least two interfaces in them
    counts: dict[int, int] = {}
    for d in out.values():
        counts[d] = counts.get(d, 0) + 1
    return {k: v for k, v in out.items() if counts[v] > 1}
