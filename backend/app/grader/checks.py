"""Evaluate assignment checks. Probes (ping/tcp/path) go through a prober (simulator or Docker);
configuration checks read the device config; diagnosis always comes from the simulator."""

from __future__ import annotations

from ipaddress import IPv4Address, IPv4Interface, IPv4Network

from app.assignment import AclCheck, Check, InterfaceCheck, PathCheck, PingCheck, RouteCheck, TcpCheck, VlanCheck
from app.net import ospf
from app.net.addr import mask_to_prefix, normalize_iface, parse_ip, short_iface
from app.net.engine import Network, resolve_target


class SimProber:
    """Probes on the packet engine."""

    name = "simulate"

    def __init__(self, net: Network):
        self.net = net

    def ping(self, device: str, dst: IPv4Address) -> tuple[bool, str, list[str], str]:
        results = self.net.ping(device, dst, 4)
        ok = any(r.status == "reply" for r in results)
        last = results[-1]
        out = "\n".join(f"{r.status}" + (f" from {r.from_ip}" if r.from_ip else "") for r in results)
        reason = next((r.reason for r in reversed(results) if r.reason), "")
        return ok, out, forward_path(self.net, last.flow, device, dst), reason

    def tcp(self, device: str, dst: IPv4Address, port: int) -> tuple[bool, str, list[str], str]:
        r = self.net.tcp_connect(device, dst, port)
        return r.status == "open", f"tcp/{port}: {r.status}", forward_path(self.net, r.flow, device, dst), r.reason

    def path(self, device: str, dst: IPv4Address) -> tuple[bool, list[str], str]:
        hops = self.net.traceroute(device, dst, max_hops=15)
        names = [device]
        reached = False
        lines = []
        for n, row in enumerate(hops, start=1):
            frm = next((r.from_ip for r in row if r.from_ip), None)
            lines.append(f"{n}  {frm or '*'}")
            if frm:
                owner = self.net.ip_owner(IPv4Address(frm)) or frm
                names.append(owner)
            if any(r.status == "reply" for r in row):
                reached = True
        return reached, names, "\n".join(lines)


def forward_path(net: Network, flow: int, source: str, dst: IPv4Address) -> list[str]:
    """Devices the request crossed (switches included), from the event log of one probe."""
    path = [source]
    for e in net.flow_events(flow):
        l3 = e.layers.get("l3")
        if not l3 or l3.get("dst") != str(dst) or not e.to_device or e.from_device == e.to_device:
            continue
        if e.from_device == path[-1]:
            path.append(e.to_device)
    return path


def _norm_port(port: str) -> str:
    return normalize_iface(port) or port


def run_check(check: Check, net: Network, prober) -> dict:
    result = {"id": check.id, "title": check.title, "type": check.type, "points": check.points, "earned": 0,
              "passed": False, "message": "", "hint": check.hint, "diagnosis": None, "output": "", "path": []}
    try:
        passed = _evaluate(check, net, prober, result)
    except ValueError as exc:
        passed = False
        result["message"] = str(exc)
    result["passed"] = passed
    result["earned"] = check.points if passed else 0
    if passed:
        result["hint"] = None
    return result


def _device(net: Network, name: str, kind: str | None = None):
    dev = net.devices.get(name)
    if dev is None:
        raise ValueError(f"your network has no device named '{name}'")
    if kind and dev.type != kind and not (kind == "host" and dev.type in ("pc", "server")):
        raise ValueError(f"'{name}' is a {dev.type}, this check needs a {kind}")
    return dev


def _target(net: Network, target: str) -> IPv4Address:
    ip = resolve_target(net, target)
    if ip is None:
        raise ValueError(f"'{target}' has no IP address yet")
    return ip


def _evaluate(check: Check, net: Network, prober, result: dict) -> bool:
    if isinstance(check, (PingCheck, TcpCheck)):
        _device(net, check.source)
        dst = _target(net, check.to)
        want = check.expect == "success"
        if isinstance(check, PingCheck):
            ok, out, path, reason = prober.ping(check.source, dst)
            verb = "ping"
        else:
            ok, out, path, reason = prober.tcp(check.source, dst, check.port)
            verb = f"open tcp/{check.port} on"
        result.update(output=out, path=path)
        result["message"] = f"{check.source} {'can' if ok else 'cannot'} {verb} {check.to} ({dst})"
        if ok != want:
            result["message"] += ", expected it " + ("to work" if want else "to be blocked")
            result["diagnosis"] = reason or ("the traffic was allowed" if ok else None)
        return ok == want

    if isinstance(check, RouteCheck):
        dev = _device(net, check.device, "router")
        if check.protocol == "ospf" and dev.router.ospf is None:
            result["message"] = f"OSPF is not running on {check.device}"
            return False
        want = IPv4Network("0.0.0.0/0") if check.destination == "default" else IPv4Network(check.destination, strict=False)
        via = _target(net, check.via) if check.via else None
        # like a real lookup: any usable route that covers the destination counts (longest prefix wins),
        # so a default route is a valid answer unless the lab asks for a specific next hop
        covering = [r for r in net.routing_table(check.device) if r["code"] != "L" and want.subnet_of(r["net"])]
        rows = sorted(covering, key=lambda r: r["net"].prefixlen, reverse=True)[:1]
        configured = [r for r in dev.router.routes if parse_ip(r.network) == want.network_address
                      and mask_to_prefix(r.mask) == want.prefixlen]
        result["output"] = "\n".join(f"{r['code']} {r['net']}" + (f" via {r['via']}" if r["via"] else f" {r['iface']}") for r in net.routing_table(check.device))
        if not rows:
            if configured:
                result["message"] = f"{check.device} has 'ip route {want.network_address} ...' but the route is not active"
                result["diagnosis"] = "the next hop is not reachable on an up interface (check the cable, IP and 'no shutdown')"
            else:
                result["message"] = f"{check.device} has no route to {want}"
                if check.protocol == "ospf":
                    result["diagnosis"] = ospf.explain(net, check.device) or None
            return False
        learned = "ospf" if rows[0]["code"].startswith("O") else "static" if rows[0]["code"] == "S" else "connected"
        if check.protocol and learned != check.protocol:
            result["message"] = f"{check.device} reaches {want} with a {learned} route, the lab asks for {'an OSPF' if check.protocol == 'ospf' else 'a static'} route"
            return False
        if via is not None and not any(r["via"] == via for r in rows):
            result["message"] = f"{check.device} routes {want} via {rows[0]['via'] or 'a connected interface'}, expected via {via}"
            return False
        shown = rows[0]["net"]
        result["message"] = f"{check.device} reaches {want} using {'the default route' if shown.prefixlen == 0 else shown}" + (
            f" via {rows[0]['via']}" if rows[0]["via"] else " (directly connected)")
        return True

    if isinstance(check, InterfaceCheck):
        dev = _device(net, check.device)
        port = _norm_port(check.port)
        if dev.type == "router":
            cfg = dev.router.interfaces.get(port)
            if cfg is None:
                raise ValueError(f"{check.device} has no interface {short_iface(port)}")
            ip_s, mask_s = cfg.ip, cfg.mask
            phys = port.split(".")[0]
            up = net.link_up(check.device, phys) and not cfg.shutdown
        elif dev.type in ("pc", "server"):
            if check.method and dev.host.ip.dhcp != (check.method == "dhcp"):
                result["message"] = f"{check.device} uses {'DHCP' if dev.host.ip.dhcp else 'a static address'}, the lab asks for {'DHCP' if check.method == 'dhcp' else 'a static address'}"
                return False
            if dev.host.ip.dhcp and check.device not in net.leases:
                result["message"] = f"{check.device} did not get an address from DHCP"
                result["diagnosis"] = net.dhcp_errors.get(check.device)
                return False
            ip_s, mask_s = net.host_ip(check.device).address, net.host_ip(check.device).mask
            up = net.link_up(check.device, dev.ports[0])
        else:
            raise ValueError("switch ports have no IP address")
        prefix = mask_to_prefix(mask_s) if mask_s else None
        have = IPv4Interface(f"{ip_s}/{prefix}") if parse_ip(ip_s) and prefix is not None else None
        result["output"] = f"{short_iface(port)}: {have or 'no IP'}, {'up' if up else 'down'}"
        if have is None:
            result["message"] = f"{check.device} {short_iface(port)} has no valid IP address"
            return False
        if check.ip and have != IPv4Interface(check.ip):
            result["message"] = f"{check.device} {short_iface(port)} is {have}, expected {check.ip}"
            return False
        if check.subnet and have.network != IPv4Network(check.subnet, strict=False):
            result["message"] = f"{check.device} {short_iface(port)} is {have}, expected an address in {check.subnet}"
            return False
        if check.first and have.ip < IPv4Address(check.first):
            result["message"] = f"{check.device} got {have.ip}, but addresses below {check.first} should be reserved"
            return False
        if check.up and not up:
            result["message"] = f"{check.device} {short_iface(port)} is {have} but the link is down"
            result["diagnosis"] = "check the cable and 'no shutdown' on both ends"
            return False
        result["message"] = f"{check.device} {short_iface(port)} is {have}" + (" and up" if check.up else "")
        return True

    if isinstance(check, PathCheck):
        _device(net, check.source)
        dst = _target(net, check.to)
        reached, names, out = prober.path(check.source, dst)
        it = iter(names)
        ok = reached and all(n in it for n in check.through)
        result.update(output=out, path=names)
        result["message"] = f"route from {check.source} to {check.to}: {' -> '.join(names)}" + ("" if ok else f", expected through {' -> '.join(check.through)}")
        if not ok and not reached:
            _, _, _, reason = SimProber(net).ping(check.source, dst)
            result["diagnosis"] = reason
        return ok

    if isinstance(check, VlanCheck):
        dev = _device(net, check.device, "switch")
        port = _norm_port(check.port)
        sp = dev.switch.ports.get(port)
        if sp is None:
            raise ValueError(f"{check.device} has no port {short_iface(port)}")
        result["output"] = f"{short_iface(port)}: mode {sp.mode}, access VLAN {sp.access_vlan}"
        if check.mode and sp.mode != check.mode:
            result["message"] = f"{check.device} {short_iface(port)} is in {sp.mode} mode, expected {check.mode}"
            return False
        if check.vlan is not None and (sp.mode != "access" or sp.access_vlan != check.vlan):
            result["message"] = f"{check.device} {short_iface(port)} is not an access port in VLAN {check.vlan}"
            return False
        result["message"] = f"{check.device} {short_iface(port)} is {sp.mode}" + (f" in VLAN {sp.access_vlan}" if sp.mode == "access" else "")
        return True

    if isinstance(check, AclCheck):
        dev = _device(net, check.device, "router")
        wanted = _norm_port(check.port) if check.port else None
        if wanted and wanted not in dev.router.interfaces:
            raise ValueError(f"{check.device} has no interface {short_iface(wanted)}")
        applied = [(p, way, name) for p, cfg in dev.router.interfaces.items() for way, name in (("in", cfg.acl_in), ("out", cfg.acl_out))
                   if name and wanted in (None, p) and check.direction in (None, way)]
        result["output"] = "\n".join(f"{short_iface(p)} {way}: ACL {name}" for p, way, name in applied)
        if not applied:
            where = f"{check.direction + ' ' if check.direction else ''}on {check.device}{' ' + short_iface(wanted) if wanted else ''}"
            result["message"] = f"no ACL is applied {where}"
            if dev.router.acls:
                result["diagnosis"] = f"ACL {next(iter(dev.router.acls))} exists but does nothing until an interface uses it ('ip access-group ... in' or 'out')"
            return False
        defined = [(p, way, name) for p, way, name in applied if name in dev.router.acls]
        if not defined:
            result["message"] = f"ACL {applied[0][2]} is applied on {short_iface(applied[0][0])} but it is not defined"
            return False
        right = [x for x in defined if not check.kind or dev.router.acls[x[2]].kind == check.kind]
        if not right:
            name = defined[0][2]
            result["message"] = f"ACL {name} is {dev.router.acls[name].kind}, the lab asks for {'an extended' if check.kind == 'extended' else 'a standard'} ACL"
            return False
        port, way, name = right[0]
        result["message"] = f"{dev.router.acls[name].kind} ACL {name} is applied {way} on {check.device} {short_iface(port)}"
        return True

    raise ValueError(f"unsupported check type '{check.type}'")
