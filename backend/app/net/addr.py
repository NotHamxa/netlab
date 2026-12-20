"""Small helpers: IPv4 + masks, Cisco interface names, MAC addresses."""

from __future__ import annotations

import hashlib
import re
from ipaddress import IPv4Address, IPv4Network

BROADCAST_MAC = "FFFF.FFFF.FFFF"

# --- interface names ------------------------------------------------------------
IFACE_TYPES = [("GigabitEthernet", "Gi"), ("FastEthernet", "Fa"), ("Vlan", "Vlan")]
_IFACE_RE = re.compile(r"^\s*([A-Za-z]+)\s*(\d+(?:/\d+)*(?:\.\d+)?)\s*$")


def normalize_iface(text: str) -> str | None:
    """'g0/0', 'gi 0/0', 'GigabitEthernet0/0.10', 'fa0/1' -> full IOS name. None if not an interface name."""
    m = _IFACE_RE.match(text)
    if not m:
        return None
    word, number = m.group(1).lower(), m.group(2)
    for full, _short in IFACE_TYPES:
        if full.lower().startswith(word):
            return f"{full}{number}"
    return None


def short_iface(name: str) -> str:
    for full, short in IFACE_TYPES:
        if name.startswith(full):
            return short + name[len(full):]
    return name


def parent_iface(name: str) -> str:
    return name.split(".", 1)[0]


def subif_number(name: str) -> int | None:
    return int(name.split(".", 1)[1]) if "." in name else None


# --- IPv4 -----------------------------------------------------------------------
def parse_ip(text: str) -> IPv4Address | None:
    try:
        return IPv4Address(text.strip())
    except (ValueError, AttributeError):
        return None


def mask_to_prefix(mask: str) -> int | None:
    """'255.255.255.0' -> 24. None if not a valid contiguous mask."""
    ip = parse_ip(mask)
    if ip is None:
        return None
    bits = f"{int(ip):032b}"
    if "01" in bits:
        return None
    return bits.count("1")


def prefix_to_mask(prefix: int) -> str:
    return str(IPv4Network(f"0.0.0.0/{prefix}").netmask)


def network_of(ip: str, mask: str) -> IPv4Network | None:
    prefix = mask_to_prefix(mask)
    if parse_ip(ip) is None or prefix is None:
        return None
    return IPv4Network(f"{ip}/{prefix}", strict=False)


def wildcard_match(addr: IPv4Address, base: str, wildcard: str) -> bool:
    b, w = parse_ip(base), parse_ip(wildcard)
    if b is None or w is None:
        return False
    care = ~int(w) & 0xFFFFFFFF
    return (int(addr) & care) == (int(b) & care)


# --- MAC ------------------------------------------------------------------------
def make_mac(device: str, port: str) -> str:
    """Stable Cisco-style MAC (xxxx.xxxx.xxxx) for a device port."""
    digest = hashlib.md5(f"{device}|{port}".encode()).hexdigest()[:10].upper()
    raw = "00" + digest
    return f"{raw[0:4]}.{raw[4:8]}.{raw[8:12]}"


def windows_mac(mac: str) -> str:
    """0001.4A2B.3C01 -> 00-01-4a-2b-3c-01 (what Windows ipconfig/arp show)."""
    raw = mac.replace(".", "").lower()
    return "-".join(raw[i:i + 2] for i in range(0, 12, 2))


def cisco_mac(mac: str) -> str:
    return mac.lower()
