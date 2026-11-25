"""Deploy a topology as real containers.

Each network becomes a Docker bridge used only as a layer-2 segment (a switch or a cable).
Docker's own addressing is removed inside every container and replaced with the student's
configuration (IPs, routes, iptables rules, listening services). Interfaces are renamed to the
network name, so `ip route` inside a node reads like the student's design.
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

from app.grader.simulator import Probe
from app.topology import Topology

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
    """Remove containers/networks left behind by crashed runs."""
    client = docker.from_env()
    removed = 0
    for container in client.containers.list(all=True, filters={"label": LABEL}):
        container.remove(force=True)
        removed += 1
    for network in client.networks.list(filters={"label": LABEL}):
        network.remove()
    return removed


class DockerRunner:
    name = "docker"

    def __init__(self, topo: Topology, log: Callable[[str], None] | None = None):
        self.topo = topo
        self.log = log or (lambda line: None)
        self.client = docker.from_env()
        self.run_id = uuid.uuid4().hex[:8]
        self.prefix = f"netlab-{self.run_id}"
        self.containers: dict = {}
        self.networks: dict = {}
        self.ip_to_node = topo.node_by_ip()

    # -- helpers -----------------------------------------------------------
    def sh(self, node: str, cmd: str, detach: bool = False) -> tuple[int, str]:
        res = self.containers[node].exec_run(["sh", "-c", cmd], detach=detach)
        if detach:
            return 0, ""
        return res.exit_code, (res.output or b"").decode(errors="replace").strip()

    def _ensure_image(self) -> None:
        try:
            self.client.images.get(IMAGE)
        except ImageNotFound:
            self.log(f"building node image {IMAGE} (first run only)")
            self.client.images.build(path=str(NODE_IMAGE_DIR), tag=IMAGE, rm=True)

    # -- runner interface --------------------------------------------------
    def setup(self) -> list[str]:
        self._ensure_image()
        labels = {LABEL: self.run_id}
        for name in self.topo.networks:
            self.networks[name] = self.client.networks.create(
                f"{self.prefix}-{name}",
                driver="bridge",
                labels=labels,
                options={"com.docker.network.bridge.enable_ip_masquerade": "false"},
            )
        self.log(f"created {len(self.networks)} network(s)")

        for name, node in self.topo.nodes.items():
            ifaces = [i for i in node.interfaces if i.network in self.networks]
            sysctls = {
                "net.ipv4.ip_forward": "1" if node.kind == "router" else "0",
                "net.ipv4.conf.all.rp_filter": "0",
                "net.ipv4.conf.default.rp_filter": "0",
                "net.ipv6.conf.all.disable_ipv6": "1",
            }
            kwargs = {"network": f"{self.prefix}-{ifaces[0].network}"} if ifaces else {"network_mode": "none"}
            container = self.client.containers.create(
                IMAGE, name=f"{self.prefix}-{name}", hostname=name, command=["sleep", "infinity"],
                cap_add=["NET_ADMIN", "NET_RAW"], sysctls=sysctls, labels=labels, detach=True, **kwargs,
            )
            for iface in ifaces[1:]:
                self.networks[iface.network].connect(container)
            container.start()
            container.reload()
            self.containers[name] = container
            self._configure(name, container, ifaces)
            self.log(f"started {node.kind} {name}")
        return [f"docker deployment {self.prefix} ready"]

    def _configure(self, name: str, container, ifaces) -> None:
        node = self.topo.nodes[name]
        settings = container.attrs["NetworkSettings"]["Networks"]
        _, links_raw = self.sh(name, "ip -j link")
        links = json.loads(links_raw or "[]")
        cmds: list[str] = []
        for iface in ifaces:
            mac = settings.get(f"{self.prefix}-{iface.network}", {}).get("MacAddress", "").lower()
            dev = next((l["ifname"] for l in links if l.get("address", "").lower() == mac), None)
            if dev is None:
                raise RuntimeError(f"could not find {name}'s interface on {iface.network}")
            cmds += [
                f"ip addr flush dev {dev}",
                f"ip link set dev {dev} down",
                f"ip link set dev {dev} name {iface.network}",
                f"ip link set dev {iface.network} up",
            ]
            if iface.ip:
                cmds.append(f"ip addr add {iface.ip} dev {iface.network}")
        cmds.append("ip route del default 2>/dev/null; true")
        for cmd in cmds:
            code, out = self.sh(name, cmd)
            if code != 0:
                raise RuntimeError(f"{name}: '{cmd}' failed: {out}")
        # student config: failures are reported, not fatal (they are part of what is graded)
        for route in node.routes:
            code, out = self.sh(name, f"ip route replace {route.to} via {route.via}")
            if code != 0:
                self.log(f"  {name}: route {route.to} via {route.via} rejected: {out}")
        for rule in node.firewall:
            code, out = self.sh(name, shlex.join(rule.iptables_args()))
            if code != 0:
                self.log(f"  {name}: firewall rule rejected: {out}")
        for service in node.services:
            self.sh(name, f"nc -lk {service.port} >/dev/null 2>&1", detach=True)

    def ping(self, src: str, dst: IPv4Address) -> Probe:
        code, out = self.sh(src, f"ping -c 2 -W 1 {dst}")
        return Probe(code == 0, out)

    def tcp(self, src: str, dst: IPv4Address, port: int) -> Probe:
        code, out = self.sh(src, f"nc -z -w 2 {dst} {port}")
        return Probe(code == 0, out or f"nc exit code {code}")

    def path(self, src: str, dst: IPv4Address) -> Probe:
        _, out = self.sh(src, f"traceroute -I -n -q 1 -w 1 -m 15 {dst}")
        hops = [src]
        reached = False
        for line in out.splitlines()[1:]:
            match = re.match(r"\s*\d+\s+(\d+\.\d+\.\d+\.\d+)", line)
            if not match:
                if hops[-1] != "*":
                    hops.append("*")  # collapse runs of unanswered hops
                continue
            ip = match.group(1)
            hops.append(self.ip_to_node.get(ip, ip))
            reached = ip == str(dst)
        return Probe(reached, out, hops)

    def routes(self, node: str) -> list[tuple[str, str | None]]:
        _, out = self.sh(node, "ip -j route")
        entries = []
        for r in json.loads(out or "[]"):
            dst = r.get("dst", "")
            if dst != "default" and "/" not in dst:
                dst += "/32"
            entries.append((dst, r.get("gateway")))
        return entries

    def addresses(self, node: str) -> dict[str, list[str]]:
        _, out = self.sh(node, "ip -j addr")
        result: dict[str, list[str]] = {}
        for link in json.loads(out or "[]"):
            for addr in link.get("addr_info", []):
                if addr.get("family") == "inet" and link["ifname"] != "lo":
                    result.setdefault(link["ifname"], []).append(f"{addr['local']}/{addr['prefixlen']}")
        return result

    def teardown(self) -> None:
        for container in self.containers.values():
            try:
                container.remove(force=True)
            except (APIError, NotFound):
                pass
        for network in self.networks.values():
            try:
                network.remove()
            except (APIError, NotFound):
                pass
        self.log("cleaned up containers and networks")
