"""Run a NETLAB topology on real Linux containers.

  * every layer-2 segment (a cable, or a switch VLAN) is its own Docker network
  * PC/server: address (static, or leased with a real DHCP exchange), default gateway, listening TCP services (nc)
  * router: interfaces (+ 802.1Q sub-interfaces), static routes, OSPF (BIRD), DHCP server and relay (dnsmasq),
    IOS ACLs translated to iptables (one chain per ACL, first match wins, implicit deny = REJECT with
    admin-prohibited like IOS)
  * switch: not a container; every switch VLAN (followed across trunks) becomes one Docker network,
    so access ports, trunks, native VLANs and router-on-a-stick map onto real broadcast domains
"""

from __future__ import annotations

import base64
import json
import re
import shlex
import time
import uuid
from ipaddress import IPv4Address
from pathlib import Path
from typing import Callable

import docker
from docker.errors import APIError, ImageNotFound, NotFound

from app.grader.checks import SimProber
from app.net import dhcp, ospf
from app.net.addr import mask_to_prefix, network_of, parse_ip, short_iface
from app.net.engine import Network
from app.net.l2 import l2_domains
from app.net.model import AclEntry, PortMatch, Topology

IMAGE = "netlab-node:3"  # bump together with node-image/Dockerfile so an old image is rebuilt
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
            self.log(f"started {dev.type} {name}")

        # the order matters: routing first (DHCP relays need it), then leases, then the ACLs that filter traffic
        routers = [n for n in self.containers if self.topo.devices[n].type == "router"]
        for name in routers:
            self._cfg_router(name)
        self._start_ospf(routers)
        for name in routers:
            self._start_dhcp(name)
        for name in self.containers:
            if name not in routers:
                self._cfg_host(name)
        for name in routers:
            self._cfg_acls(name)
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
        ip = self.net.host_ip(name)
        prefix = mask_to_prefix(ip.mask) if ip.mask else None
        if ip.dhcp:
            if (name, port) in self.port_net:
                code, _ = self.sh(name, f"udhcpc -i {linux_name(port)} -n -q -t 5 -T 1")
                _, got = self.sh(name, f"ip -4 -o addr show dev {linux_name(port)} | awk '{{print $4}}'")
                self.log(f"  {name}: DHCP lease {got}" if code == 0 and got else f"  {name}: no DHCP server answered")
        elif parse_ip(ip.address) and prefix is not None and (name, port) in self.port_net:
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

    def _write(self, name: str, path: str, text: str) -> None:
        self.sh(name, f"echo {base64.b64encode(text.encode()).decode()} | base64 -d > {path}")

    def _start_ospf(self, routers: list[str]) -> None:
        """One BIRD daemon per OSPF router, with 1 second hellos so grading does not wait 40 s for adjacencies."""
        expected: dict[str, set[str]] = {}
        for name in routers:
            proc = self.topo.devices[name].router.ospf
            ifs = [i for i in ospf.interfaces(self.net, name) if (name, i.l3.name) in self.port_net]
            if proc is None or not ifs:
                continue
            areas: dict[int, list[str]] = {}
            for i in ifs:
                opts = f"cost {i.cost}; " + ("stub yes;" if i.passive else "type broadcast; hello 1; dead 4; wait 2; retransmit 2;")
                areas.setdefault(i.area, []).append(f'    interface "{linux_name(i.l3.name)}" {{ {opts} }};')
            originate = proc.default_originate and any(r["net"].prefixlen == 0 for r in self.net.local_routes(name))
            static = 'protocol static gw { ipv4; route 0.0.0.0/0 unreachable; }\n' if originate else ""
            export = 'filter { if proto = "gw" then { ospf_metric2 = 1; accept; } reject; }' if originate else "none"
            body = "\n".join(f"  area {a} {{\n" + "\n".join(lines) + "\n  };" for a, lines in sorted(areas.items()))
            self._write(name, "/etc/bird.conf", (
                f"router id {ospf.router_id(self.net, name)};\nprotocol device {{ scan time 1; }}\n"
                f'protocol kernel {{ ipv4 {{ import none; export where proto = "o"; }}; }}\n{static}'
                f"protocol ospf v2 o {{\n  ipv4 {{ import all; export {export}; }};\n{body}\n}}\n"))
            code, out = self.sh(name, "bird -c /etc/bird.conf")
            if code:
                raise RuntimeError(f"{name}: OSPF daemon did not start: {out}")
            expected[name] = {str(r["net"]) for r in self.net.routing_table(name) if r["code"].startswith("O")}
        if not expected:
            return
        self.log(f"OSPF running on {', '.join(expected)}, waiting for it to converge")
        waiting = dict(expected)
        deadline = time.monotonic() + 30
        while waiting and time.monotonic() < deadline:
            time.sleep(1)
            for name in list(waiting):
                _, out = self.sh(name, "ip -j route show proto bird")
                have = {r["dst"] for r in json.loads(out or "[]")}
                have = {"0.0.0.0/0" if d == "default" else d if "/" in d else f"{d}/32" for d in have}
                if waiting[name] <= have:
                    del waiting[name]
        for name, nets in waiting.items():
            self.log(f"  {name}: some OSPF routes did not show up in time ({', '.join(sorted(nets))})")
        if not waiting:
            self.log("OSPF converged")

    def _start_dhcp(self, name: str) -> None:
        """dnsmasq as DHCP server and/or relay. Each PC is pinned to the address the simulator shows on the canvas."""
        cfg = self.topo.devices[name].router
        args: list[str] = []
        for n, pool in enumerate(cfg.dhcp_pools.values()):
            subnet = network_of(pool.network, pool.mask)
            if subnet is None or subnet.prefixlen > 30:
                continue
            tag = f"p{n}"
            args.append(f"--dhcp-range=set:{tag},{subnet[1]},{subnet[-2]},{subnet.netmask}")
            args.append(f"--dhcp-option=tag:{tag},3" + (f",{pool.default_router}" if pool.default_router else ""))
            if pool.dns:
                args.append(f"--dhcp-option=tag:{tag},6,{pool.dns}")
        if args:
            for host, lease in dhcp.bindings(self.net, name):
                mac = next(iter(self.containers[host].attrs["NetworkSettings"]["Networks"].values()))["MacAddress"]
                args.append(f"--dhcp-host={mac},{lease.address}")
        for ifname, iface in cfg.interfaces.items():
            if iface.helper and iface.ip and (name, ifname) in self.port_net:
                args.append(f"--dhcp-relay={iface.ip},{iface.helper}")
        if args:
            code, out = self.sh(name, shlex.join(["dnsmasq", "--port=0", "--no-resolv", "--no-hosts", "--no-ping", "--dhcp-authoritative",
                                                  "--dhcp-leasefile=/tmp/leases", *args]))
            if code:
                self.log(f"  {name}: DHCP service problem: {out}")

    def _cfg_acls(self, name: str) -> None:
        cfg = self.topo.devices[name].router
        if cfg.ospf is not None:  # the simulator does not filter routing protocols either
            self.sh(name, "iptables -A INPUT -p 89 -j ACCEPT")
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


