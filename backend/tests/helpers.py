from pathlib import Path

import yaml

from app.assignment import load_assignments
from app.net import ios, session
from app.net.model import Link, LinkEnd, Topology

LABS = Path(__file__).resolve().parents[1] / "labs"
labs = load_assignments(LABS)


def type_commands(topo: Topology, device: str, script: str, session_id: str = "test") -> list[str]:
    """Type a CLI script into a device like a student would; returns the outputs."""
    state: dict = {}
    outputs = []
    for line in script.strip().splitlines():
        r = ios.run(topo, device, line, state, session.factory(session_id, topo))
        state = r["state"]
        device = r["renamed"] or device
        outputs.append(r["output"])
    return outputs


def solved(lab_id: str, skip_devices: tuple[str, ...] = ()) -> Topology:
    """Starter topology + the reference solution (cables, PC IP settings, CLI commands)."""
    lab = labs[lab_id]
    topo = Topology.from_yaml(lab.starter_topology)
    sol = yaml.safe_load((LABS / "solutions" / f"{lab_id}.yaml").read_text()) or {}
    for a, ap, b, bp in sol.get("links", []):
        topo.links.append(Link(a=LinkEnd(device=a, port=ap), b=LinkEnd(device=b, port=bp)))
    for name, (ip, mask, gw) in (sol.get("hosts") or {}).items():
        h = topo.devices[name].host.ip
        h.address, h.mask, h.gateway = ip, mask, gw
    for name in sol.get("dhcp") or []:
        topo.devices[name].host.ip.dhcp = True
    for device, script in (sol.get("cli") or {}).items():
        if device not in skip_devices:
            type_commands(topo, device, script, session_id=f"sol-{lab_id}")
    return topo
