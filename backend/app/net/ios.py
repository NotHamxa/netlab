"""Cisco IOS style CLI for routers and switches.

Modes: user (R1>), privileged (R1#), config (R1(config)#), interface, interface range, DHCP pool,
named ACL and line. Commands can be abbreviated ('conf t', 'sh ip int br', 'no shut'); unknown
input gets the usual '% Invalid input detected at '^' marker.' with the caret under the bad word.
"""

from __future__ import annotations

import copy
import re
from dataclasses import dataclass, field
from typing import Callable

from app.net import acl as acllib
from app.net import show
from app.net.addr import mask_to_prefix, network_of, normalize_iface, parse_ip, prefix_to_mask
from app.net.engine import Network
from app.net.model import NAME_RE, Acl, DhcpExcluded, DhcpPool, RouterInterface, StaticRoute, Topology

PROMPTS = {
    "user": ">", "priv": "#", "config": "(config)#", "config-if": "(config-if)#", "config-if-range": "(config-if-range)#",
    "config-std-nacl": "(config-std-nacl)#", "config-ext-nacl": "(config-ext-nacl)#", "config-line": "(config-line)#",
    "config-dhcp": "(dhcp-config)#",
}
INVALID = "% Invalid input detected at '^' marker."


class CliError(Exception):
    def __init__(self, message: str, token: int | None = None):
        super().__init__(message)
        self.token = token


class Completion(Exception):
    """Raised instead of running a command when the word being looked at is the one to complete."""

    def __init__(self, options: list[str]):
        super().__init__()
        self.options = options


class Partial(str):
    """The unfinished last word of a line, for '?' and Tab."""


@dataclass
class Ctx:
    topo: Topology
    device: str
    state: dict
    net: Callable[[], Network]
    out: list[str] = field(default_factory=list)
    changed: bool = False
    renamed: str | None = None

    @property
    def dev(self):
        return self.topo.devices[self.device]

    @property
    def is_router(self) -> bool:
        return self.dev.type == "router"

    def say(self, text: str) -> None:
        if text:
            self.out.append(text)


def prompt(device: str, state: dict) -> str:
    return device + PROMPTS.get(state.get("mode", "user"), ">")


def kw(tokens: list[str], i: int, options: list[str]) -> str:
    """Match tokens[i] against keywords allowing unique abbreviations."""
    if i >= len(tokens):
        raise CliError("% Incomplete command.")
    if isinstance(tokens[i], Partial):
        raise Completion([o for o in options if o.lower().startswith(tokens[i].lower())])
    tok = tokens[i].lower()
    if tok in options:
        return tok
    cands = [o for o in options if o.startswith(tok)]
    if len(cands) == 1:
        return cands[0]
    if len(cands) > 1:
        raise CliError(f'% Ambiguous command: "{" ".join(tokens[: i + 1])}"')
    raise CliError(INVALID, i)


def need(tokens: list[str], i: int) -> str:
    if i >= len(tokens):
        raise CliError("% Incomplete command.")
    if isinstance(tokens[i], Partial):
        raise Completion([])
    return tokens[i]


# =================================================================================
def run(topo: Topology, device: str, line: str, state: dict, net: Callable[[], Network]) -> dict:
    """Execute one CLI line. Returns {output, state, changed, renamed}."""
    state = {"mode": "user", **(state or {})}
    ctx = Ctx(topo, device, state, net)
    text = line.rstrip()
    tokens = text.split()
    current_prompt = prompt(device, state)
    if not tokens:
        return _result(ctx)
    try:
        if text.endswith("?"):
            _help(ctx, text[:-1])
        else:
            _dispatch(ctx, tokens)
    except CliError as e:
        if e.token is not None:
            offset = len(current_prompt) + _token_offset(text, e.token)
            ctx.say(" " * offset + "^\n" + str(e))
        else:
            ctx.say(str(e))
    return _result(ctx)


def _result(ctx: Ctx) -> dict:
    name = ctx.renamed or ctx.device
    return {"output": "\n".join(ctx.out), "state": ctx.state, "changed": ctx.changed, "renamed": ctx.renamed,
            "prompt": prompt(name, ctx.state)}


def _token_offset(text: str, index: int) -> int:
    spans = [m.start() for m in re.finditer(r"\S+", text)]
    return spans[index] if index < len(spans) else len(text) + 1


def _dispatch(ctx: Ctx, tokens: list[str]) -> None:
    mode = ctx.state["mode"]
    if mode in ("user", "priv"):
        return _exec(ctx, tokens)
    first = "" if isinstance(tokens[0], Partial) else tokens[0].lower()
    if first == "do":
        if len(tokens) == 1:
            raise CliError("% Incomplete command.")
        saved = dict(ctx.state)
        ctx.state["mode"] = "priv"
        try:
            _exec(ctx, tokens[1:], from_do=True)
        finally:
            ctx.state.clear()
            ctx.state.update(saved)
        return
    if first == "end":
        ctx.state.clear()
        ctx.state["mode"] = "priv"
        return
    if first == "exit":
        ctx.state.clear()
        ctx.state["mode"] = "priv" if mode == "config" else "config"
        return
    handler = {
        "config-if": _iface_mode, "config-if-range": _iface_mode,
        "config-std-nacl": _nacl_mode, "config-ext-nacl": _nacl_mode,
        "config-line": _line_mode, "config-dhcp": _dhcp_mode,
    }.get(mode)
    if handler is not None:
        try:
            return handler(ctx, tokens)
        except CliError as e:
            if e.token != 0:
                raise
            # like IOS: a global config command typed in a sub-mode works and drops you back to config mode
            saved = dict(ctx.state)
            ctx.state.clear()
            ctx.state["mode"] = "config"
            try:
                return _config(ctx, tokens)
            except CliError:
                ctx.state.clear()
                ctx.state.update(saved)
                raise e from None
    return _config(ctx, tokens)


# ---------------------------------------------------------------- exec (> and #) ----
EXEC_USER = ["enable", "exit", "logout", "ping", "show", "traceroute", "disable"]
EXEC_PRIV = ["clear", "configure", "copy", "disable", "enable", "exit", "logout", "ping", "reload", "show",
             "traceroute", "write"]


def _exec(ctx: Ctx, tokens: list[str], from_do: bool = False) -> None:
    priv = ctx.state["mode"] == "priv"
    options = EXEC_PRIV if priv else EXEC_USER
    try:
        cmd = kw(tokens, 0, options)
    except CliError as e:
        if e.token == 0 and len(tokens) == 1 and not from_do:
            raise CliError(f'Translating "{tokens[0]}"...domain server (255.255.255.255)\n'
                           "% Unknown command or computer name, or unable to find computer address") from None
        raise
    if cmd == "enable":
        ctx.state["mode"] = "priv"
    elif cmd == "disable":
        ctx.state["mode"] = "user"
    elif cmd in ("exit", "logout"):
        ctx.state["mode"] = "user"
        ctx.say(f"\n{ctx.device} con0 is now available\n\nPress RETURN to get started.")
    elif cmd == "configure":
        if len(tokens) > 1:
            kw(tokens, 1, ["terminal", "memory", "network"])
        ctx.say("Enter configuration commands, one per line.  End with CNTL/Z.")
        ctx.state["mode"] = "config"
    elif cmd == "show":
        _show(ctx, tokens, priv)
    elif cmd == "ping":
        _ping(ctx, tokens)
    elif cmd == "traceroute":
        _traceroute(ctx, tokens)
    elif cmd in ("write", "copy"):
        if cmd == "copy" and len(tokens) < 3:
            raise CliError("% Incomplete command.")
        if cmd == "copy":
            ctx.say("Destination filename [startup-config]? ")
        ctx.say("Building configuration...\n[OK]")
    elif cmd == "reload":
        ctx.say("% NETLAB keeps devices running; 'reload' is not needed here.")
    elif cmd == "clear":
        what = kw(tokens, 1, ["arp-cache", "mac-address-table", "mac", "access-list", "ip"])
        net = ctx.net()
        if what == "arp-cache":
            net.arp[ctx.device] = {}
        elif what in ("mac-address-table", "mac"):
            net.mac_table[ctx.device] = {}
        elif what == "access-list":
            for key in [k for k in net.acl_hits if k[0] == ctx.device]:
                del net.acl_hits[key]


def _filtered(text: str, tokens: list[str]) -> str:
    """show ... | include|exclude|begin|section <text>"""
    how = kw(tokens, 1, ["include", "exclude", "begin", "section"])
    pattern = " ".join([need(tokens, 2), *tokens[3:]])
    try:
        rx = re.compile(pattern)
    except re.error:
        rx = re.compile(re.escape(pattern))
    lines = text.splitlines()
    if how == "include":
        return "\n".join(line for line in lines if rx.search(line))
    if how == "exclude":
        return "\n".join(line for line in lines if not rx.search(line))
    if how == "begin":
        start = next((n for n, line in enumerate(lines) if rx.search(line)), len(lines))
        return "\n".join(lines[start:])
    out, keep = [], False
    for line in lines:
        if not line.startswith(" "):
            keep = bool(rx.search(line))
        if keep:
            out.append(line)
    return "\n".join(out)


def _show(ctx: Ctx, tokens: list[str], priv: bool) -> None:
    if "|" in tokens:
        cut = tokens.index("|")
        sub = Ctx(ctx.topo, ctx.device, ctx.state, ctx.net)
        _show(sub, tokens[:cut], priv)
        ctx.say(_filtered("\n".join(sub.out), tokens[cut:]))
        return
    router = ctx.is_router
    opts = ["access-lists", "arp", "interfaces", "ip", "running-config", "startup-config", "version", "history"]
    if not router:
        opts += ["mac", "mac-address-table"]
    if not priv:
        opts = [o for o in opts if o not in ("running-config", "startup-config")]
    what = kw(tokens, 1, opts)
    net = ctx.net()
    d = ctx.device
    if what == "ip":
        sub = kw(tokens, 2, ["interface", "route", "access-lists", "arp", "dhcp"] if router else ["interface"])
        if sub == "interface":
            name = None
            if len(tokens) > 3:
                name = normalize_iface(" ".join(tokens[3:]))
                if name is None:
                    kw(tokens, 3, ["brief"])
                    ctx.say(show.ip_interface_brief(net, d))
                    return
                if name not in (_router_ifaces(ctx) if router else ctx.dev.ports):
                    raise CliError(INVALID, 3)
            ctx.say(show.ip_interface(net, d, name) if router else "% NETLAB: switch ports have no IP address.")
        elif sub == "dhcp":
            ctx.say(show.dhcp_binding(net, d) if kw(tokens, 3, ["binding", "pool"]) == "binding" else show.dhcp_pool(net, d))
        elif sub == "route":
            ctx.say(show.ip_route(net, d))
        elif sub == "access-lists":
            ctx.say(show.access_lists(net, d))
        elif sub == "arp":
            ctx.say(show.arp(net, d))
    elif what in ("running-config", "startup-config"):
        text = show.running_config(net, d)
        if len(tokens) > 2:
            kw(tokens, 2, ["interface"])
            name = normalize_iface(" ".join([need(tokens, 3), *tokens[4:]]))
            block = _filtered(text, ["|", "section", f"^interface {re.escape(name)}$"]) if name else ""
            if not block:
                raise CliError(INVALID, 3)
            text = f"Building configuration...\n\nCurrent configuration : {len(block)} bytes\n!\n{block}\nend"
        ctx.say(text)
    elif what == "access-lists":
        if not router:
            raise CliError(INVALID, 1)
        ctx.say(show.access_lists(net, d, tokens[2] if len(tokens) > 2 else None))
    elif what == "arp":
        ctx.say(show.arp(net, d) if router else "")
    elif what == "interfaces":
        if len(tokens) > 2:
            name = normalize_iface(" ".join(tokens[2:]))
            if name is None:
                raise CliError(INVALID, 2)
            ctx.say(show.interfaces(net, d, name))
        else:
            ctx.say(show.interfaces(net, d))
    elif what == "version":
        ctx.say(show.version(net, d))
    elif what == "history":
        ctx.say("")
    elif what in ("mac", "mac-address-table"):
        if what == "mac":
            kw(tokens, 2, ["address-table"])
        ctx.say(show.mac_table(net, d))


def _ping(ctx: Ctx, tokens: list[str]) -> None:
    target = need(tokens, 1)
    ip = parse_ip(target)
    if ip is None:
        raise CliError(f'Translating "{target}"...domain server (255.255.255.255)\n% Unrecognized host or address, or protocol not running.')
    net = ctx.net()
    results = net.ping(ctx.device, ip, 5)
    marks = "".join("!" if r.status == "reply" else "U" if r.status == "unreachable" else "." for r in results)
    ok = sum(r.status == "reply" for r in results)
    ctx.say("Type escape sequence to abort.")
    ctx.say(f"Sending 5, 100-byte ICMP Echos to {ip}, timeout is 2 seconds:")
    ctx.say(marks)
    tail = f", round-trip min/avg/max = 0/0/{1 if ok else 0} ms" if ok else ""
    ctx.say(f"Success rate is {ok * 20} percent ({ok}/5){tail}")


def _traceroute(ctx: Ctx, tokens: list[str]) -> None:
    ip = parse_ip(need(tokens, 1))
    if ip is None:
        raise CliError("% Unrecognized host or address, or protocol not running.")
    net = ctx.net()
    ctx.say("Type escape sequence to abort.")
    ctx.say(f"Tracing the route to {ip}\n")
    for n, row in enumerate(net.traceroute(ctx.device, ip, max_hops=30), start=1):
        frm = next((r.from_ip for r in row if r.from_ip), None)
        cells = [("0 msec" if r.status in ("reply", "ttl-exceeded") else "!H" if r.status == "unreachable" else "*") for r in row]
        ctx.say(f"  {n:<3} {frm or '':<16}" + "  ".join(f"{c:<7}" for c in cells))


# ------------------------------------------------------------------ global config ----
def _config(ctx: Ctx, tokens: list[str]) -> None:
    opts = ["hostname", "interface", "ip", "access-list", "no", "line", "enable", "banner", "service", "cdp",
            "username", "clock", "logging", "router", "spanning-tree"]
    if not ctx.is_router:
        opts += ["vlan", "vtp"]  # recognised only to explain that VLANs are not simulated
    cmd = kw(tokens, 0, opts)
    if cmd == "hostname":
        _hostname(ctx, tokens)
    elif cmd == "interface":
        _enter_interface(ctx, tokens)
    elif cmd == "ip":
        _config_ip(ctx, tokens, negate=False)
    elif cmd == "access-list":
        _numbered_acl(ctx, tokens, 0)
    elif cmd == "no":
        _config_no(ctx, tokens)
    elif cmd in ("vlan", "vtp"):
        raise CliError("% NETLAB: VLANs are not simulated, so every switch port is in the same network.")
    elif cmd == "line":
        ctx.state.update({"mode": "config-line"})
    elif cmd == "router":
        _enter_router(ctx, tokens, negate=False)
    elif cmd in ("enable", "username", "spanning-tree"):
        ctx.say(f"% NETLAB: '{cmd}' is accepted but not simulated, it changes nothing here.")
    # banner, service, cdp, clock, logging: accepted, no effect


def _enter_router(ctx: Ctx, tokens: list[str], negate: bool) -> None:
    if not ctx.is_router:
        raise CliError(INVALID, 0)
    kw(tokens, 2 if negate else 1, ["ospf", "rip", "eigrp", "bgp"])
    raise CliError("% NETLAB routers use static routes only: add them with 'ip route <network> <mask> <next hop>'.")


def _hostname(ctx: Ctx, tokens: list[str]) -> None:
    new = need(tokens, 1)
    if not NAME_RE.match(new):
        raise CliError("% Hostname contains illegal characters", 1)
    if new != ctx.device and new in ctx.topo.devices:
        raise CliError(f"% NETLAB: another device is already called {new}")
    ctx.topo.rename_device(ctx.device, new)
    ctx.renamed = new
    ctx.device = new
    ctx.changed = True


def _router_ifaces(ctx: Ctx) -> dict[str, RouterInterface]:
    return ctx.dev.router.interfaces


def _enter_interface(ctx: Ctx, tokens: list[str]) -> None:
    rest = tokens[1:]
    if not rest:
        raise CliError("% Incomplete command.")
    if isinstance(rest[0], Partial):
        kw(rest, 0, ["GigabitEthernet"] if ctx.is_router else ["FastEthernet", "GigabitEthernet", "range"])
    if rest[0].lower().startswith("ra") and "range".startswith(rest[0].lower()):
        if ctx.is_router:
            raise CliError(INVALID, 1)
        names = _parse_range(ctx, " ".join(rest[1:]))
        ctx.state.update({"mode": "config-if-range", "ifaces": names})
        return
    if "." in " ".join(rest):
        raise CliError("% NETLAB: sub-interfaces are not available, because VLANs are not simulated.")
    name = normalize_iface(" ".join(rest))
    if name is None or name not in ctx.dev.ports:
        raise CliError(INVALID, 1)
    ctx.state.update({"mode": "config-if", "iface": name})


def _parse_range(ctx: Ctx, text: str) -> list[str]:
    names: list[str] = []
    for part in text.split(","):
        part = part.strip()
        m = re.match(r"^([A-Za-z]+\s*\d+/)(\d+)\s*-\s*(\d+)$", part)
        if m:
            base = normalize_iface(m.group(1) + m.group(2))
            if base is None:
                raise CliError(INVALID, 2)
            prefix = base.rsplit("/", 1)[0]
            for n in range(int(m.group(2)), int(m.group(3)) + 1):
                names.append(f"{prefix}/{n}")
        else:
            n = normalize_iface(part)
            if n is None:
                raise CliError(INVALID, 2)
            names.append(n)
    bad = [n for n in names if n not in ctx.dev.ports]
    if bad or not names:
        raise CliError(INVALID, 2)
    return names


def _config_ip(ctx: Ctx, tokens: list[str], negate: bool) -> None:
    opts = ["route", "access-list", "domain-lookup", "domain-name", "routing", "classless", "dhcp", "default-gateway"]
    sub = kw(tokens, 1, opts)
    if sub == "route":
        if not ctx.is_router:
            raise CliError(INVALID, 1)
        _ip_route(ctx, tokens, negate)
    elif sub == "access-list":
        if not ctx.is_router:
            raise CliError(INVALID, 1)
        kind = kw(tokens, 2, ["standard", "extended"])
        name = need(tokens, 3)
        acls = ctx.dev.router.acls
        if negate:
            acls.pop(name, None)
            ctx.changed = True
            return
        if name in acls and acls[name].kind != kind:
            raise CliError(f"% {name} access list type mismatch")
        acls.setdefault(name, Acl(kind=kind))
        ctx.changed = True
        ctx.state.update({"mode": "config-std-nacl" if kind == "standard" else "config-ext-nacl", "acl": name})
    elif sub == "dhcp":
        _config_dhcp(ctx, tokens, negate)
    # domain-lookup, domain-name, routing, classless, default-gateway: accepted


def _config_dhcp(ctx: Ctx, tokens: list[str], negate: bool) -> None:
    if not ctx.is_router:
        raise CliError("% NETLAB: DHCP pools are configured on a router.")
    cfg = ctx.dev.router
    if kw(tokens, 2, ["excluded-address", "pool"]) == "pool":
        name = need(tokens, 3)
        ctx.changed = True
        if negate:
            cfg.dhcp_pools.pop(name, None)
            return
        cfg.dhcp_pools.setdefault(name, DhcpPool())
        ctx.state.update({"mode": "config-dhcp", "pool": name})
        return
    start = need(tokens, 3)
    end = need(tokens, 4) if len(tokens) > 4 else start
    for i, text in ((3, start), (4, end)):
        if parse_ip(text) is None:
            raise CliError(INVALID, i)
    if parse_ip(end) < parse_ip(start):
        raise CliError("% Low address must be less than or equal to high address.")
    cfg.dhcp_excluded = [x for x in cfg.dhcp_excluded if (x.start, x.end) != (start, end)]
    if not negate:
        cfg.dhcp_excluded.append(DhcpExcluded(start=start, end=end))
    ctx.changed = True


def _dhcp_mode(ctx: Ctx, tokens: list[str]) -> None:
    pool = ctx.dev.router.dhcp_pools.setdefault(ctx.state["pool"], DhcpPool())
    negate = tokens[0] == "no"
    t = tokens[1:] if negate else tokens
    off = 1 if negate else 0
    cmd = kw(t, 0, ["network", "default-router", "dns-server", "domain-name", "lease"])
    if cmd == "network":
        if negate:
            pool.network = pool.mask = ""
        else:
            net_s, mask_s = need(t, 1), need(t, 2)
            if parse_ip(net_s) is None:
                raise CliError(INVALID, off + 1)
            if mask_s.startswith("/") and mask_s[1:].isdigit() and int(mask_s[1:]) <= 32:
                mask_s = prefix_to_mask(int(mask_s[1:]))
            if mask_to_prefix(mask_s) is None:
                raise CliError(INVALID, off + 2)
            pool.network, pool.mask = str(network_of(net_s, mask_s).network_address), mask_s
    elif cmd in ("default-router", "dns-server"):
        value = "" if negate else need(t, 1)
        if value and parse_ip(value) is None:
            raise CliError(INVALID, off + 1)
        setattr(pool, "default_router" if cmd == "default-router" else "dns", value)
    else:
        return  # domain-name, lease: accepted
    ctx.changed = True


def _ip_route(ctx: Ctx, tokens: list[str], negate: bool) -> None:
    net_s, mask_s = need(tokens, 2), need(tokens, 3)
    if parse_ip(net_s) is None:
        raise CliError(INVALID, 2)
    if mask_to_prefix(mask_s) is None:
        raise CliError(INVALID, 3)
    routes = ctx.dev.router.routes
    if negate:
        nh = tokens[4] if len(tokens) > 4 else None
        before = len(routes)
        routes[:] = [r for r in routes if not (r.network == net_s and r.mask == mask_s and (nh is None or r.next_hop == nh))]
        if len(routes) == before:
            ctx.say("%No matching route to delete")
        ctx.changed = True
        return
    nh_s = need(tokens, 4)
    if parse_ip(nh_s) is None:
        if normalize_iface(nh_s):
            raise CliError("% NETLAB: use a next-hop IP address instead of an exit interface (for example: ip route 10.1.3.0 255.255.255.0 10.0.12.2)")
        raise CliError(INVALID, 4)
    net = network_of(net_s, mask_s)
    if str(net.network_address) != net_s:
        raise CliError("%Inconsistent address and mask")
    if any(i.ip == nh_s for i in _router_ifaces(ctx).values()):
        raise CliError("%Invalid next hop address (it's this router)")
    if not any(r.network == net_s and r.mask == mask_s and r.next_hop == nh_s for r in routes):
        routes.append(StaticRoute(network=net_s, mask=mask_s, next_hop=nh_s))
    ctx.changed = True


def _numbered_acl(ctx: Ctx, tokens: list[str], start: int) -> None:
    """tokens[start] == 'access-list'"""
    if not ctx.is_router:
        raise CliError(INVALID, start)
    name = need(tokens, start + 1)
    kind = acllib.acl_kind_for_number(name)
    if kind is None:
        raise CliError(INVALID, start + 1)
    acls = ctx.dev.router.acls
    if start + 2 < len(tokens) and tokens[start + 2].lower() in ("remark",):
        return
    acl = acls.get(name) or Acl(kind=kind)
    try:
        entry = acllib.parse_entry(kind, tokens[start + 2:], acllib.next_seq(acl))
    except acllib.AclSyntaxError as e:
        raise CliError(str(e), start + 2 + e.token_index if "Invalid" in str(e) else None) from None
    acl.entries.append(entry)
    acls[name] = acl
    ctx.changed = True


def _config_no(ctx: Ctx, tokens: list[str]) -> None:
    opts = ["ip", "access-list", "hostname", "enable", "banner", "service", "cdp", "logging", "spanning-tree"]
    if ctx.is_router:
        opts.append("router")
    sub = kw(tokens, 1, opts)
    if sub == "ip":
        _config_ip(ctx, tokens[1:], negate=True)
    elif sub == "router":
        _enter_router(ctx, tokens, negate=True)
    elif sub == "access-list":
        name = need(tokens, 2)
        if ctx.is_router:
            ctx.dev.router.acls.pop(name, None)
            ctx.changed = True


# ------------------------------------------------------------------ interface mode ----
def _targets(ctx: Ctx) -> list[str]:
    return ctx.state.get("ifaces") or [ctx.state["iface"]]


def _link_messages(ctx: Ctx, before: dict[tuple[str, str], bool]) -> None:
    net = ctx.net()
    for (d, p), was in before.items():
        now = net.link_up(d, p)
        if d != ctx.device:
            continue
        if now and not was:
            ctx.say(f"\n%LINK-5-CHANGED: Interface {p}, changed state to up\n\n"
                    f"%LINEPROTO-5-UPDOWN: Line protocol on Interface {p}, changed state to up")
        elif was and not now:
            ctx.say(f"\n%LINK-5-CHANGED: Interface {p}, changed state to administratively down\n"
                    f"%LINEPROTO-5-UPDOWN: Line protocol on Interface {p}, changed state to down")


def _set_shutdown(ctx: Ctx, value: bool) -> None:
    names = _targets(ctx)
    net = ctx.net()
    before = {(ctx.device, n): net.link_up(ctx.device, n) for n in names}
    for n in names:
        if ctx.is_router:
            _router_ifaces(ctx)[n].shutdown = value
        else:
            ctx.dev.switch.ports[n].shutdown = value
    ctx.changed = True
    _link_messages(ctx, before)


def _iface_mode(ctx: Ctx, tokens: list[str]) -> None:
    if ctx.is_router:
        return _router_iface(ctx, tokens)
    return _switch_iface(ctx, tokens)


def _router_iface(ctx: Ctx, tokens: list[str]) -> None:
    name = ctx.state["iface"]
    cfg = _router_ifaces(ctx)[name]
    negate = tokens[0].lower() == "no"
    t = tokens[1:] if negate else tokens
    if not t:
        raise CliError("% Incomplete command.")
    off = 1 if negate else 0
    cmd = kw(t, 0, ["ip", "shutdown", "description", "duplex", "speed", "mtu", "bandwidth", "cdp"])
    if cmd == "shutdown":
        return _set_shutdown(ctx, not negate)
    if cmd == "description":
        cfg.description = "" if negate else " ".join(t[1:])
        ctx.changed = True
        return
    if cmd == "ip":
        sub = kw(t, 1, ["address", "access-group", "helper-address", "nat"])
        if sub == "helper-address":
            value = None if negate else need(t, 2)
            if value and parse_ip(value) is None:
                raise CliError(INVALID, off + 2)
            cfg.helper = value
            ctx.changed = True
            return
        if sub == "address":
            if negate:
                cfg.ip, cfg.mask = "", ""
                ctx.changed = True
                return
            if need(t, 2).lower() == "dhcp":
                raise CliError("% NETLAB: router interfaces need a static address.")
            ip_s, mask_s = need(t, 2), need(t, 3)
            if parse_ip(ip_s) is None:
                raise CliError(INVALID, off + 2)
            prefix = mask_to_prefix(mask_s)
            if prefix is None:
                raise CliError(INVALID, off + 3)
            net = network_of(ip_s, mask_s)
            if prefix < 31 and ip_s in (str(net.network_address), str(net.broadcast_address)):
                raise CliError(f"Bad mask /{prefix} for address {ip_s}")
            for other, ocfg in _router_ifaces(ctx).items():
                onet = network_of(ocfg.ip, ocfg.mask) if ocfg.ip else None
                if other != name and onet is not None and onet.overlaps(net):
                    raise CliError(f"% {net.network_address} overlaps with {other}")
            cfg.ip, cfg.mask = ip_s, mask_s
            ctx.changed = True
            return
        if sub == "access-group":
            acl_name = need(t, 2)
            direction = kw(t, 3, ["in", "out"])
            attr = "acl_in" if direction == "in" else "acl_out"
            setattr(cfg, attr, None if negate else acl_name)
            ctx.changed = True
            return
        raise CliError(f"% NETLAB: 'ip {sub}' is not supported yet.")
    # duplex / speed / mtu / bandwidth / cdp: accepted


def _switch_iface(ctx: Ctx, tokens: list[str]) -> None:
    """Switch ports: on or off, and a description. There are no VLANs, so every port is in one network."""
    ports = [ctx.dev.switch.ports[n] for n in _targets(ctx)]
    negate = tokens[0].lower() == "no"
    t = tokens[1:] if negate else tokens
    if not t:
        raise CliError("% Incomplete command.")
    cmd = kw(t, 0, ["switchport", "shutdown", "description", "spanning-tree", "duplex", "speed", "ip", "cdp"])
    if cmd == "shutdown":
        return _set_shutdown(ctx, not negate)
    if cmd == "description":
        for p in ports:
            p.description = "" if negate else " ".join(t[1:])
        ctx.changed = True
        return
    if cmd == "ip":
        raise CliError("% NETLAB: a switch port has no IP address; give the address to a PC or a router interface.")
    if cmd == "switchport":
        raise CliError("% NETLAB: VLANs are not simulated, so every switch port is in the same network already.")
    # spanning-tree portfast, duplex, speed, cdp: accepted, no effect


# ------------------------------------------------------------------ acl / line ----
def _nacl_mode(ctx: Ctx, tokens: list[str]) -> None:
    name = ctx.state["acl"]
    acl = ctx.dev.router.acls.setdefault(name, Acl(kind="standard" if ctx.state["mode"] == "config-std-nacl" else "extended"))
    if tokens[0].lower() == "no":
        seq = need(tokens, 1)
        if seq.isdigit():
            acl.entries = [e for e in acl.entries if e.seq != int(seq)]
        else:
            text = " ".join(tokens[1:])
            acl.entries = [e for e in acl.entries if acllib.format_entry(acl.kind, e) != text]
        ctx.changed = True
        return
    start = 0
    seq = acllib.next_seq(acl)
    if tokens[0].isdigit():
        seq, start = int(tokens[0]), 1
    first = kw(tokens, start, ["permit", "deny", "remark"])
    if first == "remark":
        return
    words = [first] + tokens[start + 1:]
    try:
        entry = acllib.parse_entry(acl.kind, words, seq)
    except acllib.AclSyntaxError as e:
        raise CliError(str(e), start + e.token_index if "Invalid" in str(e) else None) from None
    acl.entries = sorted([e for e in acl.entries if e.seq != seq] + [entry], key=lambda e: e.seq)
    ctx.changed = True


def _line_mode(ctx: Ctx, tokens: list[str]) -> None:
    kw(tokens, 0, ["password", "login", "exec-timeout", "logging", "transport", "privilege", "no"])


# ------------------------------------------------------------------ help and Tab ----
DESCRIPTIONS = {
    "access": "Set access mode characteristics of the interface", "access-group": "Specify access control for packets",
    "access-list": "Add an access list entry", "access-lists": "List access lists", "address": "Set the IP address of an interface", "arp": "ARP table",
    "binding": "DHCP address bindings", "brief": "Brief summary of status and configuration", "clear": "Reset functions",
    "configure": "Enter configuration mode", "copy": "Copy from one file to another", "default-router": "Default router for the clients",
    "deny": "Specify packets to reject", "description": "Interface specific description", "dhcp": "Configure or show DHCP",
    "disable": "Turn off privileged commands", "dns-server": "DNS server for the clients", "do": "To run exec commands in config mode",
    "enable": "Turn on privileged commands",
    "end": "Exit from configure mode", "excluded-address": "Prevent DHCP from assigning certain addresses",
    "exit": "Exit from the current mode", "extended": "Extended access list",
    "helper-address": "Destination address for UDP broadcasts (DHCP relay)", "history": "Command history",
    "hostname": "Set system's network name", "interface": "Select an interface", "interfaces": "Interface status and configuration",
    "ip": "Internet Protocol commands", "line": "Configure a terminal line", "logout": "Exit from the EXEC",
    "mac": "MAC configuration", "mac-address-table": "MAC forwarding table",
    "network": "Network number and mask", "no": "Negate a command or set its defaults", "permit": "Specify packets to forward",
    "ping": "Send echo messages", "pool": "DHCP address pools",
    "route": "IP routing table / static routes", "router": "Routing protocols (not available: use static routes)",
    "running-config": "Current operating configuration", "show": "Show running system information",
    "shutdown": "Shutdown the selected interface", "standard": "Standard access list",
    "startup-config": "Contents of startup configuration", "switchport": "Set switching mode characteristics",
    "terminal": "Configure from the terminal", "traceroute": "Trace route to destination", "version": "System hardware and software status", "write": "Write running configuration to memory",
}


def _options(ctx: Ctx, before: str) -> list[str] | None:
    """Keywords that could come next, found by running the parser on a scratch copy of the network.
    [] means a value goes here, ["<cr>"] that the command is complete, None that it is wrong."""
    words: list[str] = before.split()
    if before.endswith(" ") or not words:
        words.append(Partial(""))
    else:
        words[-1] = Partial(words[-1])
    topo = ctx.topo.model_copy(deep=True)
    try:
        _dispatch(Ctx(topo, ctx.device, copy.deepcopy(ctx.state), lambda: Network(topo)), words)
    except Completion as c:
        first = len(words) == 1 and ctx.state["mode"] not in ("user", "priv")
        extra = [o for o in ("do", "end", "exit", "no") if first and o.startswith(words[0].lower())]
        return sorted({*c.options, *extra})
    except CliError:
        return None
    return ["<cr>"]


def complete(topo: Topology, device: str, line: str, state: dict) -> str:
    """Tab: the line with its last word completed, or unchanged when there is no single match."""
    if not line.strip() or line.endswith(" "):
        return line
    word = line.split()[-1]
    options = _options(Ctx(topo, device, {"mode": "user", **(state or {})}, lambda: Network(topo)), line) or []
    if len(options) != 1 or not options[0].lower().startswith(word.lower()):
        return line
    return f"{line[: len(line) - len(word)]}{options[0]} "


def _help(ctx: Ctx, before: str) -> None:
    options = _options(ctx, before)
    if options is None or (not options and before.split() and not before.endswith(" ")):
        ctx.say("% Unrecognized command")
    elif not options:
        ctx.say("  a name, number or A.B.C.D address goes here")
    else:
        ctx.say("\n".join(f"  {o:<22}{DESCRIPTIONS.get(o, '')}".rstrip() for o in options))
