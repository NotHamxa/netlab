"""Cisco IOS access lists: parse 'permit/deny ...' text, print it back, and match packets."""

from __future__ import annotations

from app.net.addr import parse_ip, wildcard_match
from app.net.model import Acl, AclEntry, PortMatch

PORT_NAMES = {"www": 80, "http": 80, "https": 443, "telnet": 23, "ftp": 21, "ftp-data": 20, "smtp": 25,
              "domain": 53, "pop3": 110, "ssh": 22, "tftp": 69, "snmp": 161, "bootps": 67, "bootpc": 68}
PORT_DISPLAY = {80: "www", 23: "telnet", 21: "ftp", 20: "ftp-data", 25: "smtp", 53: "domain", 110: "pop3"}


class AclSyntaxError(ValueError):
    def __init__(self, message: str, token_index: int):
        super().__init__(message)
        self.token_index = token_index


def acl_kind_for_number(name: str) -> str | None:
    if not name.isdigit():
        return None
    n = int(name)
    if 1 <= n <= 99 or 1300 <= n <= 1999:
        return "standard"
    if 100 <= n <= 199 or 2000 <= n <= 2699:
        return "extended"
    return None


def _addr(tokens: list[str], i: int, need_wildcard: bool) -> tuple[str, str, int]:
    if i >= len(tokens):
        raise AclSyntaxError("% Incomplete command.", i)
    tok = tokens[i].lower()
    if tok == "any":
        return "0.0.0.0", "255.255.255.255", i + 1
    if tok == "host":
        if i + 1 >= len(tokens) or parse_ip(tokens[i + 1]) is None:
            raise AclSyntaxError("% Invalid input detected at '^' marker.", i + 1)
        return tokens[i + 1], "0.0.0.0", i + 2
    if parse_ip(tokens[i]) is None:
        raise AclSyntaxError("% Invalid input detected at '^' marker.", i)
    if i + 1 < len(tokens) and parse_ip(tokens[i + 1]) is not None:
        return tokens[i], tokens[i + 1], i + 2
    if need_wildcard:
        raise AclSyntaxError("% Incomplete command.", i + 1)
    return tokens[i], "0.0.0.0", i + 1


def _port_value(tok: str, i: int) -> int:
    if tok.isdigit() and 0 <= int(tok) <= 65535:
        return int(tok)
    if tok.lower() in PORT_NAMES:
        return PORT_NAMES[tok.lower()]
    raise AclSyntaxError("% Invalid input detected at '^' marker.", i)


def _port(tokens: list[str], i: int) -> tuple[PortMatch | None, int]:
    if i < len(tokens) and tokens[i].lower() in ("eq", "neq", "gt", "lt", "range"):
        op = tokens[i].lower()
        if i + 1 >= len(tokens):
            raise AclSyntaxError("% Incomplete command.", i + 1)
        p1 = _port_value(tokens[i + 1], i + 1)
        if op == "range":
            if i + 2 >= len(tokens):
                raise AclSyntaxError("% Incomplete command.", i + 2)
            return PortMatch(op=op, port=p1, port2=_port_value(tokens[i + 2], i + 2)), i + 3
        return PortMatch(op=op, port=p1), i + 2
    return None, i


def parse_entry(kind: str, tokens: list[str], seq: int) -> AclEntry:
    """tokens start at permit/deny, e.g. ['deny', 'tcp', '10.0.1.0', '0.0.0.255', 'host', '10.0.3.10', 'eq', '22']"""
    if not tokens:
        raise AclSyntaxError("% Incomplete command.", 0)
    action = tokens[0].lower()
    if action not in ("permit", "deny"):
        raise AclSyntaxError("% Invalid input detected at '^' marker.", 0)
    if kind == "standard":
        src, wild, i = _addr(tokens, 1, need_wildcard=False)
        if i < len(tokens):
            raise AclSyntaxError("% Invalid input detected at '^' marker.", i)
        return AclEntry(seq=seq, action=action, proto="ip", src=src, src_wildcard=wild)

    if len(tokens) < 2:
        raise AclSyntaxError("% Incomplete command.", 1)
    proto = tokens[1].lower()
    if proto not in ("ip", "icmp", "tcp", "udp"):
        raise AclSyntaxError("% Invalid input detected at '^' marker.", 1)
    src, swild, i = _addr(tokens, 2, need_wildcard=True)
    sport, i = _port(tokens, i) if proto in ("tcp", "udp") else (None, i)
    dst, dwild, i = _addr(tokens, i, need_wildcard=True)
    dport, i = _port(tokens, i) if proto in ("tcp", "udp") else (None, i)
    entry = AclEntry(seq=seq, action=action, proto=proto, src=src, src_wildcard=swild, src_port=sport,
                     dst=dst, dst_wildcard=dwild, dst_port=dport)
    while i < len(tokens):
        word = tokens[i].lower()
        if word == "established" and proto == "tcp":
            entry.established = True
        elif word in ("echo", "echo-reply") and proto == "icmp":
            entry.icmp_type = word
        else:
            raise AclSyntaxError("% Invalid input detected at '^' marker.", i)
        i += 1
    return entry


def _fmt_addr(ip: str, wild: str, standard: bool = False) -> str:
    if wild == "255.255.255.255":
        return "any"
    if wild == "0.0.0.0":
        return ip if standard else f"host {ip}"
    return f"{ip} {wild}"


def _fmt_port(p: PortMatch | None) -> str:
    if p is None:
        return ""
    name = lambda n: PORT_DISPLAY.get(n, str(n))  # noqa: E731
    return f" {p.op} {name(p.port)}" + (f" {name(p.port2)}" if p.port2 is not None else "")


def format_entry(kind: str, e: AclEntry) -> str:
    """The text after the sequence number, as IOS prints it."""
    if kind == "standard":
        return f"{e.action} {_fmt_addr(e.src, e.src_wildcard, standard=True)}"
    text = f"{e.action} {e.proto} {_fmt_addr(e.src, e.src_wildcard)}{_fmt_port(e.src_port)} {_fmt_addr(e.dst, e.dst_wildcard)}{_fmt_port(e.dst_port)}"
    if e.established:
        text += " established"
    if e.icmp_type:
        text += f" {e.icmp_type}"
    return text


def next_seq(acl: Acl) -> int:
    return (max((e.seq for e in acl.entries), default=0) // 10 + 1) * 10


def _port_ok(p: PortMatch | None, value: int | None) -> bool:
    if p is None:
        return True
    if value is None:
        return False
    return {
        "eq": value == p.port,
        "neq": value != p.port,
        "gt": value > p.port,
        "lt": value < p.port,
        "range": p.port <= value <= (p.port2 or p.port),
    }[p.op]


def entry_matches(kind: str, e: AclEntry, pkt) -> bool:
    """pkt: engine IpPacket (src, dst, proto, sport, dport, tcp_flags, icmp_type)."""
    if not wildcard_match(pkt.src, e.src, e.src_wildcard):
        return False
    if kind == "standard":
        return True
    if e.proto != "ip" and e.proto != pkt.proto:
        return False
    if not wildcard_match(pkt.dst, e.dst, e.dst_wildcard):
        return False
    if e.proto in ("tcp", "udp"):
        if not _port_ok(e.src_port, pkt.sport) or not _port_ok(e.dst_port, pkt.dport):
            return False
        if e.established and not ({"ACK", "RST"} & set(pkt.tcp_flags)):
            return False
    if e.proto == "icmp" and e.icmp_type:
        wanted = "echo-request" if e.icmp_type == "echo" else "echo-reply"
        if pkt.icmp_type != wanted:
            return False
    return True


def evaluate(acl: Acl, pkt) -> tuple[bool, int | None]:
    """(permitted, index of the matching entry or None for the implicit deny)."""
    for idx, e in enumerate(acl.entries):
        if entry_matches(acl.kind, e, pkt):
            return e.action == "permit", idx
    return False, None

