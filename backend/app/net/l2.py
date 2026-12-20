"""Broadcast domains: which router and host interfaces hear each other."""

from __future__ import annotations


def vlan_allowed(spec: str, vlan: int) -> bool:
    spec = (spec or "all").strip().lower()
    if spec in ("all", ""):
        return True
    if spec == "none":
        return False
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            a, b = part.split("-", 1)
            if a.isdigit() and b.isdigit() and int(a) <= vlan <= int(b):
                return True
        elif part.isdigit() and int(part) == vlan:
            return True
    return False


def l2_domains(net) -> dict[tuple[str, str], int]:
    """Which router/host interfaces share a broadcast domain, following cables, switch VLANs and trunks
    exactly like the simulator does. Returns {(device, interface): domain id}."""
    topo = net.topo
    parent: dict = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        parent[find(a)] = find(b)

    def attach(device: str, port: str) -> dict:
        """What this port puts on the wire: {None: untagged node, vlan: tagged node}."""
        dev = topo.devices[device]
        if not net.admin_up(device, port):
            return {}
        if dev.type in ("pc", "server"):
            return {None: ("ep", device, port)}
        if dev.type == "router":
            out = {None: ("ep", device, port)}
            for name, cfg in dev.router.interfaces.items():
                if name.startswith(port + ".") and cfg.vlan is not None and not cfg.shutdown:
                    out[cfg.vlan] = ("ep", device, name)
            return out
        sw = dev.switch
        sp = sw.ports[port]
        if sp.mode == "access":
            return {None: ("sw", device, sp.access_vlan)} if sp.access_vlan in sw.vlans else {}
        out = {}
        for vid in sw.vlans:
            if vlan_allowed(sp.allowed_vlans, vid):
                out[None if vid == sp.native_vlan else vid] = ("sw", device, vid)
        return out

    for link in topo.links:
        if (link.a.device, link.a.port) not in net.mac or (link.b.device, link.b.port) not in net.mac:
            continue
        a, b = attach(link.a.device, link.a.port), attach(link.b.device, link.b.port)
        for tag, node in a.items():
            if tag in b:
                union(node, b[tag])
    ids: dict = {}
    out: dict[tuple[str, str], int] = {}
    for node in list(parent):
        if node[0] == "ep":
            root = find(node)
            out[(node[1], node[2])] = ids.setdefault(root, len(ids))
    # only keep domains with at least two interfaces in them
    counts: dict[int, int] = {}
    for d in out.values():
        counts[d] = counts.get(d, 0) + 1
    return {k: v for k, v in out.items() if counts[v] > 1}
