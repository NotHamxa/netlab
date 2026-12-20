"""Run a NETLAB topology on real Linux containers.

  * every layer-2 segment (a cable, or a switch VLAN) is its own Docker network
  * PC/server: address, default gateway, listening TCP services (nc)
  * router: interfaces (+ 802.1Q sub-interfaces), static routes, IOS ACLs translated to iptables
    (one chain per ACL, first match wins, implicit deny = REJECT with admin-prohibited like IOS)
  * switch: not a container; every switch VLAN (followed across trunks) becomes one Docker network,
    so access ports, trunks, native VLANs and router-on-a-stick map onto real broadcast domains
"""

from __future__ import annotations

import json
import re
import shlex
import uuid
from ipaddress import IPv4Address
from pathlib import Path
from typing import Callable

import docker
from docker.errors import APIError, ImageNotFound, NotFound

from app.grader.checks import SimProber
from app.net.addr import mask_to_prefix, parse_ip, short_iface
from app.net.engine import Network, vlan_allowed
from app.net.model import AclEntry, PortMatch, Topology

IMAGE = "netlab-node:latest"
NODE_IMAGE_DIR = Path(__file__).resolve().parents[3] / "node-image"
LABEL = "netlab.run"


def docker_status() -> tuple[bool, str]:
    try:
        docker.from_env().ping()
        return True, ""
    except Exception as exc:
        return False, str(exc)


def cleanup_stale() -> int:
    client = docker.from_env()
    removed = 0
    for c in client.containers.list(all=True, filters={"label": LABEL}):
        c.remove(force=True)
        removed += 1
    for n in client.networks.list(filters={"label": LABEL}):
        n.remove()
    return removed


def linux_name(port: str) -> str:
    """GigabitEthernet0/0.10 -> gi0-0.10 (Linux interface names: max 15 chars, no '/')."""
    short = short_iface(port).lower()
    return short.replace("/", "-")


def _inv(wildcard: str) -> str:
    w = int(IPv4Address(wildcard))
    return str(IPv4Address(~w & 0xFFFFFFFF))


def _addr_arg(flag: str, ip: str, wildcard: str) -> list[str]:
    if wildcard == "255.255.255.255":
        return []
    return [flag, f"{ip}/{_inv(wildcard)}"]


def _port_arg(flag: str, p: PortMatch | None) -> list[str]:
    if p is None:
        return []
    if p.op == "eq":
        return [flag, str(p.port)]
    if p.op == "neq":
        return ["!", flag, str(p.port)]
    if p.op == "gt":
        return [flag, f"{p.port + 1}:65535"]
    if p.op == "lt":
        return [flag, f"0:{max(0, p.port - 1)}"]
    return [flag, f"{p.port}:{p.port2}"]


def acl_rules(chain: str, kind: str, entries: list[AclEntry]) -> list[list[str]]:
    rules: list[list[str]] = [["iptables", "-N", chain]]
    for e in entries:
        args = ["iptables", "-A", chain]
        if kind == "extended" and e.proto != "ip":
            args += ["-p", e.proto]
        args += _addr_arg("-s", e.src, e.src_wildcard)
        if kind == "extended":
            args += _addr_arg("-d", e.dst, e.dst_wildcard)
            if e.proto in ("tcp", "udp"):
                args += _port_arg("--sport", e.src_port) + _port_arg("--dport", e.dst_port)
                if e.established:
                    args += ["!", "--tcp-flags", "ACK,RST", "NONE"]
            if e.proto == "icmp" and e.icmp_type:
                args += ["--icmp-type", "echo-request" if e.icmp_type == "echo" else "echo-reply"]
        target = ["-j", "RETURN"] if e.action == "permit" else ["-j", "REJECT", "--reject-with", "icmp-admin-prohibited"]
        rules.append(args + target)
    rules.append(["iptables", "-A", chain, "-j", "REJECT", "--reject-with", "icmp-admin-prohibited"])
    return rules


def l2_domains(net: Network) -> dict[tuple[str, str], int]:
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


class DockerRunner:
    """Hosts and routers run as containers. Switches are not containers: each switch VLAN (joined across
    trunks and cables as the simulator decides) becomes one Docker network, and router sub-interfaces
    attach to their VLAN's network directly. IP, ARP, routing and ACLs (iptables) then run on real Linux."""

    name = "docker"

    def __init__(self, topo: Topology, net: Network, log: Callable[[str], None] | None = None):
        self.topo = topo
        self.net = net
        self.sim = SimProber(net)
        self.log = log or (lambda line: None)
        self.client = docker.from_env()
        self.run_id = uuid.uuid4().hex[:8]
        self.prefix = f"netlab-{self.run_id}"
        self.containers: dict = {}
        self.networks: list = []
        self.port_net: dict[tuple[str, str], str] = {}  # (device, interface) -> docker network

    def sh(self, device: str, cmd: str, detach: bool = False) -> tuple[int, str]:
        res = self.containers[device].exec_run(["sh", "-c", cmd], detach=detach)
        if detach:
            return 0, ""
        return res.exit_code, (res.output or b"").decode(errors="replace").strip()

    def _ensure_image(self) -> None:
        try:
            self.client.images.get(IMAGE)
        except ImageNotFound:
            self.log(f"building node image {IMAGE} (first run only)")
            self.client.images.build(path=str(NODE_IMAGE_DIR), tag=IMAGE, rm=True)

    # ------------------------------------------------------------------ setup ----
    def setup(self) -> list[str]:
        self._ensure_image()
        labels = {LABEL: self.run_id}
        domains = l2_domains(self.net)
        names: dict[int, str] = {}
        for endpoint, dom in sorted(domains.items(), key=lambda kv: kv[1]):
            if dom not in names:
                names[dom] = f"{self.prefix}-seg{dom}"
                self.networks.append(self.client.networks.create(
                    names[dom], driver="bridge", labels=labels,
                    options={"com.docker.network.bridge.enable_ip_masquerade": "false"}))
            self.port_net[endpoint] = names[dom]
        self.log(f"created {len(self.networks)} layer-2 segment(s) from cables, switches and VLANs")

        for name, dev in self.topo.devices.items():
            if dev.type == "switch":
                continue
            mine = [(i, n) for (d, i), n in self.port_net.items() if d == name]
            sysctls = {"net.ipv4.ip_forward": "1" if dev.type == "router" else "0",
                       "net.ipv4.conf.all.rp_filter": "0", "net.ipv4.conf.default.rp_filter": "0",
                       "net.ipv4.conf.all.send_redirects": "0", "net.ipv6.conf.all.disable_ipv6": "1"}
            kwargs = {"network": mine[0][1]} if mine else {"network_mode": "none"}
            c = self.client.containers.create(IMAGE, name=f"{self.prefix}-{name.lower()}", hostname=name,
                                              command=["sleep", "infinity"], cap_add=["NET_ADMIN", "NET_RAW"],
                                              sysctls=sysctls, labels=labels, detach=True, **kwargs)
            self.containers[name] = c
            for _iface, netname in mine[1:]:
                self.client.networks.get(netname).connect(c)
            c.start()
            c.reload()
            self._rename(name, c, mine)
            if dev.type == "router":
                self._cfg_router(name)
            else:
                self._cfg_host(name)
            self.log(f"started {dev.type} {name}")
        return [f"docker deployment {self.prefix} ready"]

    def _rename(self, name: str, c, mine: list[tuple[str, str]]) -> None:
        settings = c.attrs["NetworkSettings"]["Networks"]
        _, raw = self.sh(name, "ip -j link")
        links = json.loads(raw or "[]")
        for iface, netname in mine:
            mac = settings.get(netname, {}).get("MacAddress", "").lower()
            dev = next((l["ifname"] for l in links if l.get("address", "").lower() == mac), None)
            if dev is None:
                raise RuntimeError(f"could not find {name} {iface}")
            new = linux_name(iface)
            for cmd in (f"ip addr flush dev {dev}", f"ip link set dev {dev} down", f"ip link set dev {dev} name {new}",
                        f"ip link set dev {new} up"):
                code, out = self.sh(name, cmd)
                if code:
                    raise RuntimeError(f"{name}: {cmd}: {out}")
        self.sh(name, "ip route del default 2>/dev/null; true")

    def _cfg_host(self, name: str) -> None:
        dev = self.topo.devices[name]
        port = dev.ports[0]
        ip = dev.host.ip
        prefix = mask_to_prefix(ip.mask) if ip.mask else None
        if parse_ip(ip.address) and prefix is not None and (name, port) in self.port_net:
            self.sh(name, f"ip addr add {ip.address}/{prefix} dev {linux_name(port)}")
            if parse_ip(ip.gateway):
                code, out = self.sh(name, f"ip route add default via {ip.gateway}")
                if code:
                    self.log(f"  {name}: default gateway {ip.gateway} rejected: {out}")
        for s in dev.host.services:
            self.sh(name, f"nc -lk {s.port} >/dev/null 2>&1", detach=True)

    def _cfg_router(self, name: str) -> None:
        cfg = self.topo.devices[name].router
        for ifname, iface in sorted(cfg.interfaces.items()):
            if (name, ifname) not in self.port_net:
                continue
            prefix = mask_to_prefix(iface.mask) if iface.mask else None
            if parse_ip(iface.ip) and prefix is not None:
                self.sh(name, f"ip addr add {iface.ip}/{prefix} dev {linux_name(ifname)}")
        for r in cfg.routes:
            prefix = mask_to_prefix(r.mask)
            code, out = self.sh(name, f"ip route replace {r.network}/{prefix} via {r.next_hop}")
            if code:
                self.log(f"  {name}: ip route {r.network} {r.mask} {r.next_hop} is not active ({out})")
        chains: dict[str, str] = {}
        for i, (aname, acl) in enumerate(cfg.acls.items()):
            chain = f"ACL{i}-{re.sub(r'[^A-Za-z0-9]', '', aname)[:20]}"
            chains[aname] = chain
            for rule in acl_rules(chain, acl.kind, acl.entries):
                self.sh(name, shlex.join(rule))
        for ifname, iface in cfg.interfaces.items():
            if (name, ifname) not in self.port_net:
                continue
            lname = linux_name(ifname)
            for direction, aname in (("in", iface.acl_in), ("out", iface.acl_out)):
                if not aname or aname not in chains:
                    continue  # IOS: an undefined ACL permits everything
                if direction == "in":
                    self.sh(name, f"iptables -A FORWARD -i {lname} -j {chains[aname]}")
                    self.sh(name, f"iptables -A INPUT -i {lname} -j {chains[aname]}")
                else:
                    self.sh(name, f"iptables -A FORWARD -o {lname} -j {chains[aname]}")

    # ------------------------------------------------------------------ probes ----
    def ping(self, device: str, dst: IPv4Address):
        code, out = self.sh(device, f"ping -c 3 -W 1 {dst}")
        ok = code == 0
        _, _, path, reason = self.sim.ping(device, dst)
        return ok, out, path, "" if ok else reason

    def tcp(self, device: str, dst: IPv4Address, port: int):
        code, out = self.sh(device, f"nc -z -w 2 {dst} {port}")
        ok = code == 0
        _, _, path, reason = self.sim.tcp(device, dst, port)
        return ok, out or f"nc exit code {code}", path, "" if ok else reason

    def path(self, device: str, dst: IPv4Address):
        _, out = self.sh(device, f"traceroute -I -n -q 1 -w 1 -m 15 {dst}")
        names, reached = [device], False
        for line in out.splitlines()[1:]:
            m = re.match(r"\s*\d+\s+(\d+\.\d+\.\d+\.\d+)", line)
            if not m:
                continue
            ip = IPv4Address(m.group(1))
            names.append(self.net.ip_owner(ip) or str(ip))
            reached = ip == dst
        return reached, names, out

    def teardown(self) -> None:
        for c in self.containers.values():
            try:
                c.remove(force=True)
            except (APIError, NotFound):
                pass
        for n in self.networks:
            try:
                n.remove()
            except (APIError, NotFound):
                pass
        self.log("cleaned up containers and cables")


