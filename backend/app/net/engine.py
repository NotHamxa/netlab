"""Layered packet engine (L1 links, L2 Ethernet/ARP/switching/VLANs, L3 routing/ICMP/ACLs, L4 TCP).

Behaves like Packet Tracer / real IOS where it matters for teaching:
  * router interfaces must be 'no shutdown' and cabled to an enabled port for the link to come up
  * hosts queue a packet while they ARP; routers drop it (so the first ping through a router times out)
  * switches learn MAC addresses per VLAN, flood unknown/broadcast frames, tag frames on trunks
  * ACLs are first-match with an implicit deny, applied in/out per interface, with hit counters
  * every frame on a cable is recorded as an event (Simulation mode, diagnosis, grading)
"""

from __future__ import annotations

import heapq
import itertools
from collections import defaultdict
from dataclasses import dataclass, field, replace
from ipaddress import IPv4Address, IPv4Network

from functools import cached_property

from app.net import acl as acllib
from app.net import dhcp, ospf
from app.net.addr import BROADCAST_MAC, make_mac, network_of, parent_iface, parse_ip, short_iface
from app.net.l2 import l2_domains, vlan_allowed
from app.net.model import HostIp, Topology

HOST_TTL = 128
ROUTER_TTL = 255
MAX_STEPS = 6000


# --- packets ---------------------------------------------------------------------
@dataclass(frozen=True)
class IpPacket:
    src: IPv4Address
    dst: IPv4Address
    proto: str  # icmp | tcp | udp
    ttl: int
    flow: int
    icmp_type: str | None = None  # echo-request | echo-reply | time-exceeded | unreachable
    icmp_code: str | None = None  # host | net | admin (administratively prohibited)
    sport: int | None = None
    dport: int | None = None
    tcp_flags: tuple[str, ...] = ()


@dataclass(frozen=True)
class ArpPacket:
    op: str  # request | reply
    sender_ip: IPv4Address
    sender_mac: str
    target_ip: IPv4Address
    target_mac: str
    flow: int = -1  # the PDU that caused this ARP (for Simulation mode)


@dataclass(frozen=True)
class Frame:
    src_mac: str
    dst_mac: str
    vlan: int | None
    payload: IpPacket | ArpPacket

    @property
    def flow(self) -> int:
        return self.payload.flow

    @property
    def kind(self) -> str:
        return "ARP" if isinstance(self.payload, ArpPacket) else self.payload.proto.upper()


@dataclass
class L3If:
    device: str
    name: str
    ip: IPv4Address
    network: IPv4Network
    mac: str
    port: str
    vlan: int | None
    acl_in: str | None = None
    acl_out: str | None = None


@dataclass
class Event:
    id: int
    time: int
    flow: int
    from_device: str
    from_port: str
    to_device: str
    to_port: str
    kind: str
    summary: str
    layers: dict
    result: str = ""
    status: str = "ok"  # ok | dropped

    def to_dict(self) -> dict:
        return {
            "id": self.id, "time": self.time, "flow": self.flow,
            "fromDevice": self.from_device, "fromPort": self.from_port,
            "toDevice": self.to_device, "toPort": self.to_port,
            "kind": self.kind, "summary": self.summary, "layers": self.layers,
            "result": self.result, "status": self.status,
        }


@dataclass
class ProbeResult:
    status: str  # reply | timeout | unreachable | ttl-exceeded | error | open | refused | filtered
    from_ip: str | None = None
    ttl: int | None = None
    time_ms: int = 0
    reason: str = ""
    flow: int = 0


def describe(frame: Frame) -> tuple[str, dict]:
    p = frame.payload
    l2 = {"src": frame.src_mac, "dst": frame.dst_mac, "vlan": frame.vlan,
          "type": "ARP (0x0806)" if isinstance(p, ArpPacket) else "IPv4 (0x0800)"}
    if isinstance(p, ArpPacket):
        summary = (f"ARP request: who has {p.target_ip}? tell {p.sender_ip}" if p.op == "request"
                   else f"ARP reply: {p.sender_ip} is at {p.sender_mac}")
        return summary, {"l2": l2, "arp": {"op": p.op, "senderIp": str(p.sender_ip), "senderMac": p.sender_mac,
                                           "targetIp": str(p.target_ip), "targetMac": p.target_mac}}
    l3 = {"src": str(p.src), "dst": str(p.dst), "ttl": p.ttl, "protocol": p.proto.upper()}
    if p.proto == "icmp":
        l4 = {"type": p.icmp_type, "code": p.icmp_code}
        label = {"echo-request": "echo request", "echo-reply": "echo reply", "time-exceeded": "time exceeded",
                 "unreachable": f"destination unreachable ({p.icmp_code or 'host'})"}.get(p.icmp_type or "", p.icmp_type)
        summary = f"ICMP {label} {p.src} -> {p.dst}"
    else:
        l4 = {"srcPort": p.sport, "dstPort": p.dport, "flags": list(p.tcp_flags)}
        summary = f"{p.proto.upper()} {'/'.join(p.tcp_flags) or ''} {p.src}:{p.sport} -> {p.dst}:{p.dport}".replace("  ", " ")
    return summary, {"l2": l2, "l3": l3, ("icmp" if p.proto == "icmp" else "tcp"): l4}


class Network:
    def __init__(self, topo: Topology, prev: Network | None = None):
        self.topo = topo
        self.devices = topo.devices
        self.mac = {(d, p): make_mac(d, p) for d, dev in self.devices.items() for p in dev.ports}
        self.peers: dict[tuple[str, str], tuple[str, str]] = {}
        for link in topo.links:
            a, b = (link.a.device, link.a.port), (link.b.device, link.b.port)
            if a in self.mac and b in self.mac:
                self.peers[a], self.peers[b] = b, a
        self.leases: dict[str, HostIp] = {}
        self.dhcp_errors: dict[str, str] = {}
        self.l3: dict[str, list[L3If]] = {d: self._build_l3(d) for d in self.devices}
        dhcp.assign(self)
        for d in self.leases:
            self.l3[d] = self._build_l3(d)

        # state that survives config changes within a session (like a running Packet Tracer file)
        self.arp: dict[str, dict[IPv4Address, tuple[str, str]]] = defaultdict(dict)
        self.mac_table: dict[str, dict[tuple[int, str], str]] = defaultdict(dict)
        self.acl_hits: dict[tuple[str, str, int, str], int] = defaultdict(int)
        if prev is not None:
            for d in self.devices:
                own = {i.ip for i in self.l3[d]}
                self.arp[d] = {ip: v for ip, v in prev.arp.get(d, {}).items() if ip not in own}
                self.mac_table[d] = {k: port for k, port in prev.mac_table.get(d, {}).items()
                                     if (d, port) in self.mac and (d, port) in self.peers}
            self.acl_hits.update(prev.acl_hits)

        self.events: list[Event] = []
        self.inbox: dict[int, list[tuple]] = defaultdict(list)
        self.drops: dict[int, str] = {}
        self.pending: dict[tuple[str, IPv4Address], list[tuple[L3If, IpPacket]]] = defaultdict(list)
        self._queue: list = []
        self._tick = itertools.count()
        self._next_flow = 1 if prev is None else prev._next_flow
        self._flows = itertools.count(self._next_flow)
        self._event_ids = itertools.count(1 if prev is None else prev._last_event_id + 1)
        self._last_event_id = 0 if prev is None else prev._last_event_id
        self.storm = False

    # --- static facts ---------------------------------------------------------
    @cached_property
    def segments(self) -> dict[tuple[str, str], int]:
        """(device, interface) -> broadcast domain id."""
        return l2_domains(self)

    @cached_property
    def ospf_routes(self) -> dict[str, list[dict]]:
        return ospf.compute(self)

    def host_ip(self, device: str) -> HostIp:
        """The IP settings a PC/server is really using: static ones, or its DHCP lease."""
        cfg = self.devices[device].host.ip
        return self.leases.get(device, HostIp(dhcp=True)) if cfg.dhcp else cfg

    def _build_l3(self, name: str) -> list[L3If]:
        dev = self.devices[name]
        out: list[L3If] = []
        if dev.type in ("pc", "server"):
            ip = self.host_ip(name)
            net = network_of(ip.address, ip.mask)
            if net is not None:
                port = dev.ports[0]
                out.append(L3If(name, port, IPv4Address(ip.address), net, make_mac(name, port), port, None))
        elif dev.type == "router":
            for ifname, cfg in dev.router.interfaces.items():
                net = network_of(cfg.ip, cfg.mask)
                if net is None:
                    continue
                phys = parent_iface(ifname)
                if phys not in dev.ports:
                    continue
                if "." in ifname and cfg.vlan is None:
                    continue
                out.append(L3If(name, ifname, IPv4Address(cfg.ip), net, make_mac(name, phys), phys, cfg.vlan,
                                cfg.acl_in, cfg.acl_out))
        return out

    def admin_up(self, device: str, port: str) -> bool:
        dev = self.devices.get(device)
        if dev is None:
            return False
        if dev.type == "router":
            iface = dev.router.interfaces.get(port)
            return iface is not None and not iface.shutdown
        if dev.type == "switch":
            sp = dev.switch.ports.get(port)
            return sp is not None and not sp.shutdown
        return True

    def link_up(self, device: str, port: str) -> bool:
        peer = self.peers.get((device, port))
        return peer is not None and self.admin_up(device, port) and self.admin_up(*peer)

    def l3_up(self, i: L3If) -> bool:
        if not self.link_up(i.device, i.port):
            return False
        if "." in i.name:
            sub = self.devices[i.device].router.interfaces.get(i.name)
            return sub is not None and not sub.shutdown
        return True

    def owns_ip(self, device: str, ip: IPv4Address) -> L3If | None:
        return next((i for i in self.l3[device] if i.ip == ip), None)

    def ip_owner(self, ip: IPv4Address) -> str | None:
        for d, ifs in self.l3.items():
            if any(i.ip == ip for i in ifs):
                return d
        return None

    def default_ttl(self, device: str) -> int:
        return ROUTER_TTL if self.devices[device].type == "router" else HOST_TTL

    # --- routing --------------------------------------------------------------------
    def routing_table(self, device: str) -> list[dict]:
        """Router RIB entries: code C/L/S/O, network, next hop, interface (only usable routes)."""
        rows = self.local_routes(device)
        if self.devices[device].type == "router":
            known = {r["net"] for r in rows if r["code"] != "L"}  # connected and static beat OSPF (distance 110)
            rows += [r for r in self.ospf_routes.get(device, []) if r["net"] not in known]
        return rows

    def local_routes(self, device: str) -> list[dict]:
        """Connected, local and static routes (everything OSPF does not need to know about)."""
        rows: list[dict] = []
        up = [i for i in self.l3[device] if self.l3_up(i)]
        for i in up:
            rows.append({"code": "C", "net": i.network, "via": None, "iface": i.name, "l3": i, "ad": 0, "metric": 0})
            rows.append({"code": "L", "net": IPv4Network(f"{i.ip}/32"), "via": None, "iface": i.name, "l3": i, "ad": 0, "metric": 0})
        dev = self.devices[device]
        if dev.type == "router":
            for r in dev.router.routes:
                net = network_of(r.network, r.mask)
                nh = parse_ip(r.next_hop)
                if net is None or nh is None:
                    continue
                out = next((i for i in up if nh in i.network), None)
                if out is None:  # one level of recursion through another static route
                    for r2 in dev.router.routes:
                        n2, h2 = network_of(r2.network, r2.mask), parse_ip(r2.next_hop)
                        if n2 is not None and h2 is not None and nh in n2 and r2 is not r:
                            out = next((i for i in up if h2 in i.network), None)
                            if out:
                                break
                if out is not None:
                    rows.append({"code": "S", "net": net, "via": nh, "iface": out.name, "l3": out, "ad": 1, "metric": 0})
        return rows

    def route(self, device: str, dst: IPv4Address) -> tuple[L3If, IPv4Address, str] | str:
        """(out interface, next hop, description) or a reason string."""
        dev = self.devices[device]
        ifs = self.l3[device]
        up = [i for i in ifs if self.l3_up(i)]
        if dev.type in ("pc", "server"):
            if not ifs:
                return self.dhcp_errors.get(device, "this device has no IP address")
            if not up:
                return "the network cable is unplugged or the link is down"
            i = up[0]
            if dst in i.network:
                return i, dst, "directly connected"
            gw = parse_ip(self.host_ip(device).gateway)
            if gw is None:
                return f"{dst} is outside {i.network} and no default gateway is set"
            if gw not in i.network:
                return f"the default gateway {gw} is not in this PC's subnet {i.network}"
            return i, gw, f"via default gateway {gw}"
        if dev.type != "router":
            return "switches do not route IP packets"
        best = None
        for row in self.routing_table(device):
            if row["code"] == "L" or dst not in row["net"]:
                continue
            key = (row["net"].prefixlen, -row["ad"])
            if best is None or key > best[0]:
                best = (key, row)
        if best is None:
            return f"no route to {dst} in the routing table"
        row = best[1]
        if row["code"] == "C":
            return row["l3"], dst, f"directly connected on {short_iface(row['iface'])}"
        if row["code"].startswith("O"):
            return row["l3"], row["via"], f"OSPF route {row['net']} via {row['via']}"
        return row["l3"], row["via"] if row["via"] in row["l3"].network else self._resolve_nh(device, row["via"]), \
            f"static route {row['net']} via {row['via']}"

    def _resolve_nh(self, device: str, nh: IPv4Address) -> IPv4Address:
        for r in self.devices[device].router.routes:
            n, h = network_of(r.network, r.mask), parse_ip(r.next_hop)
            if n is not None and h is not None and nh in n:
                return h
        return nh

    # --- event plumbing --------------------------------------------------------------
    def _schedule(self, t: int, fn, *args) -> None:
        heapq.heappush(self._queue, (t, next(self._tick), fn, args))

    def _run(self) -> None:
        steps = 0
        while self._queue:
            t, _, fn, args = heapq.heappop(self._queue)
            fn(t, *args)
            steps += 1
            if steps > MAX_STEPS:
                self.storm = True
                self._queue.clear()

    def _new_event(self, t: int, flow: int, a: str, ap: str, b: str, bp: str, frame: Frame) -> Event:
        summary, layers = describe(frame)
        self._last_event_id = next(self._event_ids)
        ev = Event(self._last_event_id, t, flow, a, ap, b, bp, frame.kind, summary, layers)
        self.events.append(ev)
        return ev

    def _drop(self, flow: int, device: str, reason: str, ev: Event | None = None, frame: Frame | None = None, t: int = 0) -> None:
        if flow > 0:
            self.drops.setdefault(flow, f"{device}: {reason}")
        if ev is not None:
            ev.status = "dropped"
            ev.result = (ev.result + " " if ev.result else "") + reason
        elif frame is not None:
            e = self._new_event(t, flow, device, "", device, "", frame)
            e.status, e.result = "dropped", reason

    # --- L1/L2 -----------------------------------------------------------------------
    def _tx(self, t: int, device: str, port: str, frame: Frame, flow: int) -> None:
        if not self.admin_up(device, port):
            return self._drop(flow, device, f"{short_iface(port)} is administratively down (shutdown)", frame=frame, t=t)
        peer = self.peers.get((device, port))
        if peer is None:
            return self._drop(flow, device, f"nothing is plugged into {short_iface(port)}", frame=frame, t=t)
        if not self.admin_up(*peer):
            return self._drop(flow, device, f"link down: {peer[0]} {short_iface(peer[1])} is shut down", frame=frame, t=t)
        ev = self._new_event(t, flow, device, port, peer[0], peer[1], frame)
        self._schedule(t + 1, self._rx, peer[0], peer[1], frame, ev)

    def _rx(self, t: int, device: str, port: str, frame: Frame, ev: Event) -> None:
        kind = self.devices[device].type
        if kind == "switch":
            return self._rx_switch(t, device, port, frame, ev)
        mymac = self.mac[(device, port)]
        if frame.dst_mac not in (mymac, BROADCAST_MAC):
            ev.result = f"frame is for {frame.dst_mac}, not {device}: ignored"
            return
        if kind == "router":
            l3 = next((i for i in self.l3[device] if i.port == port and i.vlan == frame.vlan), None)
            if l3 is None:
                why = (f"no sub-interface with 'encapsulation dot1Q {frame.vlan}' on {short_iface(port)}"
                       if frame.vlan is not None else f"{short_iface(port)} has no IP address")
                return self._drop(frame.flow, device, why, ev)
        else:
            if frame.vlan is not None:
                return self._drop(frame.flow, device, "a PC cannot read 802.1Q tagged frames (is the switch port a trunk?)", ev)
            l3 = self.l3[device][0] if self.l3[device] else None
            if l3 is None:
                return self._drop(frame.flow, device, "no IP address configured", ev)
        self._l3_input(t, device, l3, frame, ev)

    def _rx_switch(self, t: int, sw: str, port: str, frame: Frame, ev: Event) -> None:
        cfg = self.devices[sw].switch
        pc = cfg.ports[port]
        if pc.mode == "access":
            if frame.vlan is not None:
                return self._drop(frame.flow, sw, f"tagged frame (VLAN {frame.vlan}) arrived on access port {short_iface(port)}", ev)
            vlan = pc.access_vlan
        else:
            vlan = frame.vlan if frame.vlan is not None else pc.native_vlan
            if not vlan_allowed(pc.allowed_vlans, vlan):
                return self._drop(frame.flow, sw, f"VLAN {vlan} is not allowed on trunk {short_iface(port)}", ev)
        if vlan not in cfg.vlans:
            return self._drop(frame.flow, sw, f"VLAN {vlan} does not exist on {sw} (create it with 'vlan {vlan}')", ev)

        table = self.mac_table[sw]
        learned = table.get((vlan, frame.src_mac)) != port
        table[(vlan, frame.src_mac)] = port
        note = f"learned {frame.src_mac} on {short_iface(port)} (VLAN {vlan}); " if learned else ""

        def carries(p: str) -> bool:
            sp = cfg.ports[p]
            return sp.access_vlan == vlan if sp.mode == "access" else vlan_allowed(sp.allowed_vlans, vlan)

        def send(p: str) -> None:
            sp = cfg.ports[p]
            tag = None if sp.mode == "access" or vlan == sp.native_vlan else vlan
            self._tx(t, sw, p, replace(frame, vlan=tag), frame.flow)

        out = table.get((vlan, frame.dst_mac)) if frame.dst_mac != BROADCAST_MAC else None
        if out is not None and out in cfg.ports:
            if out == port:
                ev.result = note + "destination is on the same port: filtered"
                return
            ev.result = note + f"MAC table lookup: {frame.dst_mac} is on {short_iface(out)}, forwarded"
            send(out)
            return
        targets = [p for p in self.devices[sw].ports if p != port and carries(p) and (sw, p) in self.peers]
        why = "broadcast" if frame.dst_mac == BROADCAST_MAC else "unknown destination"
        shown = ", ".join(short_iface(p) for p in targets) or "nowhere (no other port in this VLAN)"
        ev.result = note + f"{why}: flooded to {shown}"
        for p in targets:
            send(p)

    # --- L3 ---------------------------------------------------------------------------
    def _arp_learn(self, device: str, ip: IPv4Address, mac: str, l3: L3If) -> None:
        self.arp[device][ip] = (mac, l3.name)

    def _l3_input(self, t: int, device: str, l3: L3If, frame: Frame, ev: Event) -> None:
        p = frame.payload
        if isinstance(p, ArpPacket):
            if p.target_ip != l3.ip:
                ev.result = f"ARP is for {p.target_ip}, not {device}: ignored"
                return
            self._arp_learn(device, p.sender_ip, p.sender_mac, l3)
            if p.op == "request":
                ev.result = f"ARP request is for {device}: learned {p.sender_ip}, replying"
                reply = ArpPacket("reply", l3.ip, l3.mac, p.sender_ip, p.sender_mac, p.flow)
                self._tx(t, device, l3.port, Frame(l3.mac, p.sender_mac, l3.vlan, reply), p.flow)
            else:
                ev.result = f"ARP reply: {p.sender_ip} is at {p.sender_mac} (added to ARP table)"
                for out_if, pkt in self.pending.pop((device, p.sender_ip), []):
                    self._tx(t, device, out_if.port, Frame(out_if.mac, p.sender_mac, out_if.vlan, pkt), pkt.flow)
            return

        is_router = self.devices[device].type == "router"
        if is_router and l3.acl_in:
            ok, why = self._acl(device, l3.acl_in, p, f"inbound on {short_iface(l3.name)}")
            if not ok:
                self._drop(p.flow, device, why, ev)
                return self._icmp_error(t, device, l3, p, "unreachable", "admin")
        local = self.owns_ip(device, p.dst)
        if local is not None:
            return self._local(t, device, p, ev)
        if not is_router:
            ev.result = f"packet is for {p.dst}, not this host: dropped"
            return
        if p.ttl <= 1:
            self._drop(p.flow, device, "TTL expired in transit, sending ICMP time exceeded", ev)
            return self._icmp_error(t, device, l3, p, "time-exceeded", None)
        self._ip_out(t, device, replace(p, ttl=p.ttl - 1), ev, in_if=l3)

    def _acl(self, device: str, name: str, pkt: IpPacket, where: str) -> tuple[bool, str]:
        acl = self.devices[device].router.acls.get(name)
        if acl is None:
            return True, ""  # IOS: an applied but undefined ACL permits everything
        ok, idx = acllib.evaluate(acl, pkt)
        if idx is not None:
            e = acl.entries[idx]
            self.acl_hits[(device, name, e.seq, acllib.format_entry(acl.kind, e))] += 1
            line = f"line {e.seq} '{acllib.format_entry(acl.kind, e)}'"
        else:
            line = "the implicit 'deny any' at the end"
        return ok, ("" if ok else f"denied by ACL {name} {where} ({line})")

    def _ip_out(self, t: int, device: str, pkt: IpPacket, ev: Event | None, in_if: L3If | None = None) -> None:
        forwarded = in_if is not None
        r = self.route(device, pkt.dst)
        if isinstance(r, str):
            if ev is not None:
                self._drop(pkt.flow, device, r, ev)
            else:
                self.drops.setdefault(pkt.flow, f"{device}: {r}")
            if forwarded:
                self._icmp_error(t, device, in_if, pkt, "unreachable", "host")
            return
        out_if, nh, how = r
        if forwarded and out_if.acl_out:
            ok, why = self._acl(device, out_if.acl_out, pkt, f"outbound on {short_iface(out_if.name)}")
            if not ok:
                self._drop(pkt.flow, device, why, ev)
                return self._icmp_error(t, device, in_if, pkt, "unreachable", "admin")
        if ev is not None and forwarded:
            ev.result = (ev.result + "; " if ev.result else "") + f"routed ({how}) out {short_iface(out_if.name)}"
        entry = self.arp[device].get(nh)
        if entry is not None:
            return self._tx(t, device, out_if.port, Frame(out_if.mac, entry[0], out_if.vlan, pkt), pkt.flow)
        request = ArpPacket("request", out_if.ip, out_if.mac, nh, "0000.0000.0000", pkt.flow)
        if self.devices[device].type == "router":
            self.drops.setdefault(pkt.flow, f"{device}: no ARP entry for {nh} yet; the router sent an ARP request and dropped "
                                            "this packet (normal for the first packet, try again)")
            if ev is not None:
                ev.result += f"; no ARP entry for {nh}: ARP request sent, packet dropped"
        else:
            self.pending[(device, nh)].append((out_if, pkt))
        self._tx(t, device, out_if.port, Frame(out_if.mac, BROADCAST_MAC, out_if.vlan, request), pkt.flow)

    def _icmp_error(self, t: int, device: str, l3: L3If, pkt: IpPacket, kind: str, code: str | None) -> None:
        if pkt.proto == "icmp" and pkt.icmp_type not in ("echo-request", "echo-reply"):
            return  # never answer an ICMP error with another one
        err = IpPacket(l3.ip, pkt.src, "icmp", ROUTER_TTL, pkt.flow, icmp_type=kind, icmp_code=code)
        self._ip_out(t, device, err, None)

    def _local(self, t: int, device: str, p: IpPacket, ev: Event) -> None:
        if p.proto == "icmp":
            if p.icmp_type == "echo-request":
                ev.result = (ev.result + "; " if ev.result else "") + f"echo request for {device}: sending echo reply"
                reply = IpPacket(p.dst, p.src, "icmp", self.default_ttl(device), p.flow, icmp_type="echo-reply")
                return self._ip_out(t, device, reply, None)
            ev.result = (ev.result + "; " if ev.result else "") + f"received ICMP {p.icmp_type}"
            self.inbox[p.flow].append(("icmp", p.icmp_type, p.src, p.ttl, t, p.icmp_code))
            return
        if p.proto == "tcp":
            if "SYN" in p.tcp_flags and "ACK" not in p.tcp_flags:
                dev = self.devices[device]
                listening = dev.type in ("pc", "server") and any(s.port == p.dport for s in dev.host.services)
                flags = ("SYN", "ACK") if listening else ("RST", "ACK")
                ev.result = f"port {p.dport} is {'open: SYN-ACK' if listening else 'closed: RST'}"
                reply = IpPacket(p.dst, p.src, "tcp", self.default_ttl(device), p.flow, sport=p.dport, dport=p.sport, tcp_flags=flags)
                return self._ip_out(t, device, reply, None)
            ev.result = f"received TCP {'/'.join(p.tcp_flags)}"
            self.inbox[p.flow].append(("tcp", p.tcp_flags, p.src, p.ttl, t, None))

    # --- operations -------------------------------------------------------------------
    def new_flow(self) -> int:
        flow = next(self._flows)
        self._next_flow = flow + 1
        return flow

    def _source_for(self, device: str, dst: IPv4Address) -> tuple[IPv4Address | None, str]:
        r = self.route(device, dst)
        if isinstance(r, str):
            return None, r
        return r[0].ip, ""

    def send_probe(self, device: str, dst: IPv4Address, proto: str = "icmp", ttl: int | None = None,
                   dport: int | None = None) -> tuple[int, int]:
        """Send one echo request / TCP SYN and run the network. Returns (flow, start time)."""
        flow = self.new_flow()
        self.pending.clear()  # a packet still waiting for ARP from an earlier probe is gone (like a timed-out queue)
        if len(self.events) > 4000:
            self.events = self.events[-1500:]
        src, why = self._source_for(device, dst)
        start = 0
        if src is None:
            self.drops[flow] = f"{device}: {why}"
            return flow, start
        ttl = ttl or self.default_ttl(device)
        if proto == "icmp":
            pkt = IpPacket(src, dst, "icmp", ttl, flow, icmp_type="echo-request")
        else:
            pkt = IpPacket(src, dst, "tcp", ttl, flow, sport=49152 + flow % 16000, dport=dport, tcp_flags=("SYN",))
        if self.owns_ip(device, dst):  # pinging yourself
            self.inbox[flow].append(("icmp", "echo-reply", dst, ttl, 0, None) if proto == "icmp"
                                    else ("tcp", ("RST", "ACK"), dst, ttl, 0, None))
            return flow, start
        self._ip_out(start, device, pkt, None)
        self._run()
        return flow, start

    def ping_once(self, device: str, dst: IPv4Address, ttl: int | None = None) -> ProbeResult:
        flow, start = self.send_probe(device, dst, "icmp", ttl)
        for kind, typ, src, rttl, t, code in self.inbox.get(flow, []):
            if kind != "icmp":
                continue
            ms = max(0, (t - start) // 10)
            if typ == "echo-reply":
                return ProbeResult("reply", str(src), rttl, ms, flow=flow)
            if typ == "time-exceeded":
                return ProbeResult("ttl-exceeded", str(src), rttl, ms, flow=flow)
            if typ == "unreachable":
                return ProbeResult("unreachable", str(src), rttl, ms, reason=self.drops.get(flow, ""), flow=flow)
        if self.storm:
            self.storm = False
            return ProbeResult("timeout", reason="broadcast storm: there is a switching loop and no STP", flow=flow)
        return ProbeResult("timeout", reason=self.drops.get(flow, "no reply came back"), flow=flow)

    def ping(self, device: str, dst: IPv4Address, count: int = 4) -> list[ProbeResult]:
        return [self.ping_once(device, dst) for _ in range(count)]

    def traceroute(self, device: str, dst: IPv4Address, max_hops: int = 30, probes: int = 3) -> list[list[ProbeResult]]:
        hops: list[list[ProbeResult]] = []
        silent = 0
        for ttl in range(1, max_hops + 1):
            row = [self.ping_once(device, dst, ttl=ttl) for _ in range(probes)]
            hops.append(row)
            if any(r.status == "reply" for r in row) or any(r.status == "unreachable" for r in row):
                break
            silent = silent + 1 if all(r.status == "timeout" for r in row) else 0
            if silent >= 4:
                break
        return hops

    def tcp_connect(self, device: str, dst: IPv4Address, port: int) -> ProbeResult:
        for _attempt in range(2):  # the first SYN may be eaten by router ARP
            flow, start = self.send_probe(device, dst, "tcp", dport=port)
            for kind, typ, src, rttl, t, code in self.inbox.get(flow, []):
                if kind == "tcp":
                    status = "open" if "SYN" in typ else "refused"
                    return ProbeResult(status, str(src), rttl, flow=flow,
                                       reason="" if status == "open" else f"{dst} answered with RST: nothing listens on tcp/{port}")
                if kind == "icmp" and typ == "unreachable":
                    return ProbeResult("filtered", str(src), flow=flow, reason=self.drops.get(flow, ""))
            last = ProbeResult("filtered", flow=flow, reason=self.drops.get(flow, "no answer"))
        return last

    def flow_events(self, flow: int) -> list[Event]:
        return [e for e in self.events if e.flow == flow]

    def acl_hit_count(self, device: str, name: str, seq: int, text: str) -> int:
        return self.acl_hits.get((device, name, seq, text), 0)


def resolve_target(net: Network, target: str) -> IPv4Address | None:
    """'10.0.0.5', 'PC1', 'R1:Gi0/1' -> an IP address."""
    ip = parse_ip(target)
    if ip is not None:
        return ip
    from app.net.addr import normalize_iface

    name, _, port = target.partition(":")
    ifs = net.l3.get(name)
    if not ifs:
        return None
    if port:
        full = normalize_iface(port)
        for i in ifs:
            if i.name == full:
                return i.ip
        return None
    return ifs[0].ip

