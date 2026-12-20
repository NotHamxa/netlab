"""Live networks per browser workspace, so ARP caches, MAC tables and ACL counters persist between commands."""

from __future__ import annotations

import hashlib
import json
import threading
from collections import OrderedDict

from app.net.engine import Network
from app.net.model import Topology

_MAX_SESSIONS = 200
_sessions: OrderedDict[str, tuple[str, Network]] = OrderedDict()
_lock = threading.Lock()


def fingerprint(topo: Topology) -> str:
    data = topo.dump()
    for dev in data.get("devices", {}).values():
        dev.pop("position", None)  # moving a device on the canvas is not a network change
    return hashlib.sha1(json.dumps(data, sort_keys=True).encode()).hexdigest()


def network_for(session_id: str | None, topo: Topology) -> Network:
    """Return the session's network for this exact topology, rebuilding (and keeping state) when it changed."""
    if not session_id:
        return Network(topo)
    fp = fingerprint(topo)
    with _lock:
        entry = _sessions.get(session_id)
        if entry is not None and entry[0] == fp:
            entry[1].topo = topo
            entry[1].devices = topo.devices
            _sessions.move_to_end(session_id)
            return entry[1]
        net = Network(topo, prev=entry[1] if entry else None)
        _sessions[session_id] = (fp, net)
        _sessions.move_to_end(session_id)
        while len(_sessions) > _MAX_SESSIONS:
            _sessions.popitem(last=False)
        return net


def factory(session_id: str | None, topo: Topology):
    """A callable that always gives the network matching the topology as it is *now* (the CLI mutates it)."""
    return lambda: network_for(session_id, topo)
