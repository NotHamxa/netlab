"""Static checks on a topology. Errors block grading; warnings are hints shown while building."""

from __future__ import annotations

from collections import Counter
from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING, Literal

from pydantic import ValidationError

from app.net.addr import mask_to_prefix, network_of, parse_ip, short_iface
from app.net.engine import Network
from app.net.model import Topology

if TYPE_CHECKING:
    from app.assignment import Assignment


@dataclass
class Issue:
    level: Literal["error", "warning"]
    code: str
    message: str
    path: str = ""  # devices.<name> or links.<i>

    def to_dict(self) -> dict:
        return asdict(self)


def parse_topology(source: str | dict) -> tuple[Topology | None, list[Issue]]:
    try:
        return Topology.load(source), []
    except ValidationError as exc:
        return None, [Issue("error", "schema", e["msg"], ".".join(str(p) for p in e["loc"])) for e in exc.errors()]
    except Exception as exc:  # YAML syntax and friends
        return None, [Issue("error", "syntax", str(exc))]


def validate(topo: Topology, assignment: Assignment | None = None) -> list[Issue]:
    issues: list[Issue] = []
    err = lambda code, msg, path="": issues.append(Issue("error", code, msg, path))  # noqa: E731
    warn = lambda code, msg, path="": issues.append(Issue("warning", code, msg, path))  # noqa: E731

    # --- cabling -------------------------------------------------------------------
    used: Counter = Counter()
    for i, link in enumerate(topo.links):
        for end in (link.a, link.b):
            dev = topo.devices.get(end.device)
            if dev is None:
                err("unknown-device", f"cable {i + 1} goes to unknown device '{end.device}'", f"links.{i}")
            elif end.port not in dev.ports:
                err("unknown-port", f"{end.device} has no port {end.port}", f"devices.{end.device}")
            used[(end.device, end.port)] += 1
        if link.a.device == link.b.device:
            err("self-link", f"{link.a.device} is cabled to itself", f"devices.{link.a.device}")
    for (d, p), n in used.items():
        if n > 1:
            err("port-reused", f"{d} {short_iface(p)} has {n} cables plugged in", f"devices.{d}")
    cabled = {d for d, _ in used}

    net = Network(topo)

    # --- per device ----------------------------------------------------------------
    owners: dict[str, list[str]] = {}
    for name, dev in topo.devices.items():
        path = f"devices.{name}"
        if name not in cabled:
            warn("not-connected", f"{name} is not connected to anything yet", path)
        if dev.type in ("pc", "server"):
            ip = net.host_ip(name)
            if name in net.dhcp_errors:
                warn("dhcp-failed", f"{name}: {net.dhcp_errors[name]}", path)
                continue
            if not ip.address:
                warn("no-ip", f"{name} has no IP address (Desktop > IP Configuration)", path)
                continue
            if parse_ip(ip.address) is None:
                warn("bad-ip", f"{name}: '{ip.address}' is not a valid IPv4 address", path)
                continue
            if mask_to_prefix(ip.mask) is None:
                warn("bad-mask", f"{name}: '{ip.mask or '(empty)'}' is not a valid subnet mask", path)
                continue
            lan = network_of(ip.address, ip.mask)
            if lan.prefixlen < 31 and ip.address in (str(lan.network_address), str(lan.broadcast_address)):
                warn("reserved-ip", f"{name}: {ip.address} is the {'network' if ip.address == str(lan.network_address) else 'broadcast'} address of {lan}", path)
            gw = parse_ip(ip.gateway) if ip.gateway else None
            if ip.gateway and gw is None:
                warn("bad-gateway", f"{name}: '{ip.gateway}' is not a valid gateway address", path)
            elif gw is not None and gw not in lan:
                warn("gateway-outside", f"{name}: gateway {gw} is not inside {lan}", path)
            owners.setdefault(ip.address, []).append(name)
        elif dev.type == "router":
            cfg = dev.router
            for ifname, iface in cfg.interfaces.items():
                phys = ifname.split(".")[0]
                label = f"{name} {short_iface(ifname)}"
                if iface.ip:
                    owners.setdefault(iface.ip, []).append(label)
                    if not iface.shutdown and "." not in ifname and (name, phys) not in used:
                        warn("no-cable", f"{label} has an IP address but no cable", path)
                    if iface.shutdown:
                        warn("shutdown", f"{label} has an IP address but is shut down (use 'no shutdown')", path)
                    if "." in ifname and iface.vlan is None:
                        warn("no-encapsulation", f"{label} needs 'encapsulation dot1Q <vlan>'", path)
                elif (name, phys) in used and "." not in ifname and not any(
                        k.startswith(phys + ".") for k in cfg.interfaces):
                    if not iface.shutdown:
                        warn("no-ip", f"{label} is cabled but has no IP address", path)
                for direction, acl in (("in", iface.acl_in), ("out", iface.acl_out)):
                    if acl and acl not in cfg.acls:
                        warn("acl-missing", f"{label}: ACL {acl} is applied {direction} but not defined (it permits everything)", path)
            up_nets = [network_of(i.ip, i.mask) for i in cfg.interfaces.values() if i.ip and not i.shutdown]
            for r in cfg.routes:
                nh = parse_ip(r.next_hop)
                if nh is not None and not any(n is not None and nh in n for n in up_nets):
                    warn("route-nexthop", f"{name}: next hop {r.next_hop} of route {r.network} is not on a connected, enabled subnet", path)
        elif dev.type == "switch":
            for port, sp in dev.switch.ports.items():
                peer = topo.peer(name, port)
                if peer and sp.mode == "trunk" and topo.devices.get(peer.device) and topo.devices[peer.device].type in ("pc", "server"):
                    warn("trunk-to-host", f"{name} {short_iface(port)} is a trunk but a PC is plugged in (use access mode)", path)
    for ip, who in owners.items():
        if len(who) > 1:
            warn("duplicate-ip", f"{ip} is used by {', '.join(who)}", f"devices.{who[0].split()[0]}")

    # --- assignment requirements -------------------------------------------------------
    if assignment:
        for dname, dtype in assignment.requirements.devices.items():
            dev = topo.devices.get(dname)
            if dev is None:
                err("missing-device", f"the lab needs a {dtype} named '{dname}'", "devices")
            elif dev.type != dtype:
                err("wrong-type", f"'{dname}' must be a {dtype}, not a {dev.type}", f"devices.{dname}")
        mx = assignment.requirements.max_devices
        if mx and len(topo.devices) > mx:
            err("too-many", f"at most {mx} devices are allowed, found {len(topo.devices)}", "devices")
    return issues
