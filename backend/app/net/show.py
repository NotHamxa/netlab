"""IOS 'show' command output and running-config generation, formatted like Packet Tracer."""

from __future__ import annotations

from ipaddress import IPv4Network

from app.net import acl as acllib
from app.net import dhcp
from app.net.addr import cisco_mac, mask_to_prefix, network_of, parse_ip, short_iface
from app.net.engine import Network


def _status(net: Network, device: str, port: str) -> tuple[str, str]:
    if not net.admin_up(device, port):
        return "administratively down", "down"
    return ("up", "up") if net.link_up(device, port) else ("down", "down")


# --- router -------------------------------------------------------------------------
def ip_interface_brief(net: Network, device: str) -> str:
    dev = net.devices[device]
    lines = [f"{'Interface':<23}{'IP-Address':<16}OK? Method {'Status':<22}Protocol"]
    if dev.type == "router":
        for name in sorted(dev.router.interfaces):
            cfg = dev.router.interfaces[name]
            st, proto = _status(net, device, name)
            ip = cfg.ip if cfg.ip else "unassigned"
            method = "manual" if cfg.ip else "unset "
            lines.append(f"{name:<23}{ip:<16}YES {method:<7}{st:<22}{proto}")
    else:
        for port in dev.ports:
            st, proto = _status(net, device, port)
            lines.append(f"{port:<23}{'unassigned':<16}YES {'manual':<7}{st:<22}{proto}")
    return "\n".join(lines)


def _classful(net: IPv4Network) -> IPv4Network:
    first = int(net.network_address) >> 24
    plen = 8 if first < 128 else 16 if first < 192 else 24
    return IPv4Network(f"{net.network_address}/{plen}", strict=False)


CODES = """Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP
       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area
       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2
       E1 - OSPF external type 1, E2 - OSPF external type 2, E - EGP
       i - IS-IS, L1 - IS-IS level-1, L2 - IS-IS level-2, ia - IS-IS inter area
       * - candidate default, U - per-user static route, o - ODR
       P - periodic downloaded static route"""


def ip_route(net: Network, device: str) -> str:
    rows = net.routing_table(device)
    default = next((r for r in rows if r["net"].prefixlen == 0), None)
    out = [CODES, ""]
    out.append(f"Gateway of last resort is {default['via']} to network 0.0.0.0" if default else "Gateway of last resort is not set")
    out.append("")
    groups: dict[IPv4Network, list[dict]] = {}
    for r in rows:
        if r["net"].prefixlen == 0:
            continue
        groups.setdefault(_classful(r["net"]), []).append(r)

    def line(r: dict, pad: str) -> str:
        if r["code"] in ("C", "L"):
            return f"{r['code']}{pad}{r['net']} is directly connected, {r['iface']}"
        return f"{r['code']}{pad}{r['net']} [1/0] via {r['via']}"

    for major in sorted(groups, key=lambda n: int(n.network_address)):
        entries = sorted(groups[major], key=lambda r: (int(r["net"].network_address), r["net"].prefixlen))
        masks = {r["net"].prefixlen for r in entries}
        if len(entries) == 1 and entries[0]["net"] == major:
            out.append(line(entries[0], "    "))
            continue
        if len(masks) > 1:
            out.append(f"     {major} is variably subnetted, {len(entries)} subnets, {len(masks)} masks")
        else:
            out.append(f"     {major.network_address}/{next(iter(masks))} is subnetted, {len(entries)} subnets")
        out.extend(line(r, "       ") for r in entries)
    if default:
        out.append(f"S*   0.0.0.0/0 [1/0] via {default['via']}")
    return "\n".join(out)


def ip_interface(net: Network, device: str, only: str | None = None) -> str:
    out = []
    for name, cfg in sorted(net.devices[device].router.interfaces.items()):
        if only and name != only:
            continue
        st, proto = _status(net, device, name)
        out.append(f"{name} is {st}, line protocol is {proto}")
        if not cfg.ip:
            out.append("  Internet protocol processing disabled")
            continue
        out += [f"  Internet address is {cfg.ip}/{mask_to_prefix(cfg.mask)}", "  Broadcast address is 255.255.255.255",
                f"  Helper address is {cfg.helper or 'not set'}",
                f"  Outgoing access list is {cfg.acl_out or 'not set'}", f"  Inbound  access list is {cfg.acl_in or 'not set'}"]
    return "\n".join(out)


# --- DHCP -----------------------------------------------------------------------------
def dhcp_binding(net: Network, device: str) -> str:
    out = [f"{'IP address':<17}{'Client-ID/':<24}{'Lease expiration':<24}Type", f"{'':<17}Hardware address"]
    for host, lease in dhcp.bindings(net, device):
        mac = cisco_mac(net.mac[(host, net.devices[host].ports[0])])
        out.append(f"{lease.address:<17}{mac:<24}{'--':<24}Automatic")
    return "\n".join(out)


def dhcp_pool(net: Network, device: str) -> str:
    out = []
    for name, pool in net.devices[device].router.dhcp_pools.items():
        subnet = network_of(pool.network, pool.mask)
        out += [f"Pool {name} :", f" Network          : {subnet or 'not set'}", f" Default router   : {pool.default_router or 'not set'}",
                f" DNS server       : {pool.dns or 'not set'}"]
        if subnet is not None:
            leased = sum(parse_ip(lease.address) in subnet for _, lease in dhcp.bindings(net, device))
            out += [f" Total addresses  : {max(subnet.num_addresses - 2, 0)}", f" Leased addresses : {leased}"]
        out.append("")
    return "\n".join(out).rstrip()


def access_lists(net: Network, device: str, only: str | None = None) -> str:
    acls = net.devices[device].router.acls
    out = []
    for name, acl in acls.items():
        if only and name != only:
            continue
        label = "Standard" if acl.kind == "standard" else "Extended"
        out.append(f"{label} IP access list {name}")
        for e in acl.entries:
            text = acllib.format_entry(acl.kind, e)
            hits = net.acl_hit_count(device, name, e.seq, text)
            out.append(f"    {e.seq} {text}" + (f" ({hits} match(es))" if hits else ""))
    return "\n".join(out)


def arp(net: Network, device: str) -> str:
    out = [f"{'Protocol':<10}{'Address':<17}{'Age (min)':<11}{'Hardware Addr':<16}{'Type':<7}Interface"]
    for i in net.l3[device]:
        if net.l3_up(i):
            out.append(f"{'Internet':<10}{str(i.ip):<17}{'-':<11}{cisco_mac(i.mac):<16}{'ARPA':<7}{i.name}")
    for ip, (mac, ifname) in sorted(net.arp.get(device, {}).items()):
        out.append(f"{'Internet':<10}{str(ip):<17}{'0':<11}{cisco_mac(mac):<16}{'ARPA':<7}{ifname}")
    return "\n".join(out)


def interfaces(net: Network, device: str, only: str | None = None) -> str:
    dev = net.devices[device]
    names = list(dev.router.interfaces) if dev.type == "router" else list(dev.ports)
    out = []
    for name in names:
        if only and name != only:
            continue
        st, proto = _status(net, device, name)
        out.append(f"{name} is {st}, line protocol is {proto}")
        hw = "CN Gigabit Ethernet" if name.startswith("Gigabit") else "Lance"
        mac = cisco_mac(net.mac[(device, name)])
        out.append(f"  Hardware is {hw}, address is {mac} (bia {mac})")
        if dev.type == "router":
            cfg = dev.router.interfaces[name]
            if cfg.description:
                out.append(f"  Description: {cfg.description}")
            prefix = mask_to_prefix(cfg.mask) if cfg.mask else None
            if cfg.ip and prefix is not None:
                out.append(f"  Internet address is {cfg.ip}/{prefix}")
        out.append("  MTU 1500 bytes, BW 1000000 Kbit, DLY 10 usec,")
        out.append("     reliability 255/255, txload 1/255, rxload 1/255")
    return "\n".join(out) if out else "% Invalid input detected at '^' marker."


def version(net: Network, device: str) -> str:
    dev = net.devices[device]
    if dev.type == "router":
        return ("Cisco IOS Software, C2900 Software (C2900-UNIVERSALK9-M), Version 15.1(4)M5, RELEASE SOFTWARE (fc2)\n"
                "Technical Support: http://www.cisco.com/techsupport\n\n"
                f"{device} uptime is 1 hours, 0 minutes\n"
                "cisco CISCO2911/K9 (revision 1.0) with 491520K/32768K bytes of memory.\n"
                "3 Gigabit Ethernet interfaces\n(NETLAB simulated router)")
    return ("Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.0(2)SE4, RELEASE SOFTWARE (fc1)\n\n"
            f"{device} uptime is 1 hours, 0 minutes\n"
            "cisco WS-C2960-24TT-L (PowerPC405) processor with 65536K bytes of memory.\n"
            "24 FastEthernet interfaces\n2 Gigabit Ethernet interfaces\n(NETLAB simulated switch)")


# --- switch -------------------------------------------------------------------------
def mac_table(net: Network, device: str) -> str:
    out = ["          Mac Address Table", "-------------------------------------------", "",
           "Mac Address       Type        Ports", "-----------       --------    -----", ""]
    for mac, port in sorted(net.mac_table.get(device, {}).items()):
        out.append(f"{cisco_mac(mac):<18}{'DYNAMIC':<12}{short_iface(port)}")
    return "\n".join(out)


# --- running-config -------------------------------------------------------------------
def running_config(net: Network, device: str) -> str:
    dev = net.devices[device]
    body = ["!", "version 15.1" if dev.type == "router" else "version 15.0", "no service timestamps log datetime msec",
            "no service timestamps debug datetime msec", "no service password-encryption", "!", f"hostname {device}", "!"]
    if dev.type == "router":
        for x in dev.router.dhcp_excluded:
            body.append(f"ip dhcp excluded-address {x.start}" + (f" {x.end}" if x.end != x.start else ""))
        for name, pool in dev.router.dhcp_pools.items():
            body.append(f"ip dhcp pool {name}")
            if pool.network:
                body.append(f" network {pool.network} {pool.mask}")
            if pool.default_router:
                body.append(f" default-router {pool.default_router}")
            if pool.dns:
                body.append(f" dns-server {pool.dns}")
        if dev.router.dhcp_excluded or dev.router.dhcp_pools:
            body.append("!")
        for name in sorted(dev.router.interfaces):
            cfg = dev.router.interfaces[name]
            body.append(f"interface {name}")
            if cfg.description:
                body.append(f" description {cfg.description}")
            body.append(f" ip address {cfg.ip} {cfg.mask}" if cfg.ip else " no ip address")
            if cfg.helper:
                body.append(f" ip helper-address {cfg.helper}")
            if cfg.acl_in:
                body.append(f" ip access-group {cfg.acl_in} in")
            if cfg.acl_out:
                body.append(f" ip access-group {cfg.acl_out} out")
            body += [" duplex auto", " speed auto"]
            if cfg.shutdown:
                body.append(" shutdown")
            body.append("!")
        body += ["ip classless"]
        body += [f"ip route {r.network} {r.mask} {r.next_hop}" for r in dev.router.routes]
        body += ["!", "ip flow-export version 9", "!"]
        for name, a in dev.router.acls.items():
            if name.isdigit():
                body += [f"access-list {name} {acllib.format_entry(a.kind, e)}" for e in a.entries]
            else:
                body.append(f"ip access-list {a.kind} {name}")
                body += [f" {acllib.format_entry(a.kind, e)}" for e in a.entries]
        body.append("!")
    else:
        for port in dev.ports:
            sp = dev.switch.ports[port]
            body.append(f"interface {port}")
            if sp.description:
                body.append(f" description {sp.description}")
            if sp.shutdown:
                body.append(" shutdown")
            body.append("!")
    body += ["line con 0", "!", "line vty 0 4", " login", "!", "end"]
    text = "\n".join(body)
    return f"Building configuration...\n\nCurrent configuration : {len(text)} bytes\n{text}"
