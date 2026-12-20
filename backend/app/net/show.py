"""IOS 'show' command output and running-config generation, formatted like Packet Tracer."""

from __future__ import annotations

from ipaddress import IPv4Network

from app.net import acl as acllib
from app.net import dhcp, ospf
from app.net.addr import cisco_mac, mask_to_prefix, network_of, parent_iface, parse_ip, short_iface
from app.net.engine import Network, vlan_allowed
from app.net.model import RESERVED_VLANS


def _status(net: Network, device: str, port: str, sub: str | None = None) -> tuple[str, str]:
    dev = net.devices[device]
    admin = net.admin_up(device, port)
    if sub is not None:
        cfg = dev.router.interfaces.get(sub)
        if cfg is not None and cfg.shutdown:
            return "administratively down", "down"
    if not admin:
        return "administratively down", "down"
    return ("up", "up") if net.link_up(device, port) else ("down", "down")


# --- router -------------------------------------------------------------------------
def ip_interface_brief(net: Network, device: str) -> str:
    dev = net.devices[device]
    lines = [f"{'Interface':<23}{'IP-Address':<16}OK? Method {'Status':<22}Protocol"]
    if dev.type == "router":
        names = sorted(dev.router.interfaces, key=lambda n: (parent_iface(n), n))
        for name in names:
            cfg = dev.router.interfaces[name]
            st, proto = _status(net, device, parent_iface(name), name if "." in name else None)
            ip = cfg.ip if cfg.ip else "unassigned"
            method = "manual" if cfg.ip else "unset "
            lines.append(f"{name:<23}{ip:<16}YES {method:<7}{st:<22}{proto}")
    else:
        for port in dev.ports:
            st, proto = _status(net, device, port)
            lines.append(f"{port:<23}{'unassigned':<16}YES {'manual':<7}{st:<22}{proto}")
        lines.append(f"{'Vlan1':<23}{'unassigned':<16}YES {'unset':<7}{'administratively down':<22}down")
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
        if r["code"].startswith("O"):
            return f"{r['code']:<{1 + len(pad)}}{r['net']} [110/{r['metric']}] via {r['via']}, 00:00:10, {r['iface']}"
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
        out.append(f"S*   0.0.0.0/0 [1/0] via {default['via']}" if default["code"] == "S"
                   else f"O*E2 0.0.0.0/0 [110/{default['metric']}] via {default['via']}, 00:00:10, {default['iface']}")
    return "\n".join(out)


def ip_interface(net: Network, device: str, only: str | None = None) -> str:
    out = []
    for name, cfg in sorted(net.devices[device].router.interfaces.items(), key=lambda kv: (parent_iface(kv[0]), kv[0])):
        if only and name != only:
            continue
        st, proto = _status(net, device, parent_iface(name), name if "." in name else None)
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


# --- OSPF -----------------------------------------------------------------------------
def _roles(net: Network, device: str, others: list[str]) -> dict[str, str]:
    """DR, BDR and DROTHER on one segment: the highest router ID wins, everyone has priority 1."""
    ranked = sorted([device, *others], key=lambda d: int(parse_ip(ospf.router_id(net, d)) or 0), reverse=True)
    return {d: ("DR", "BDR")[n] if n < 2 else "DROTHER" for n, d in enumerate(ranked)}


def ospf_neighbor(net: Network, device: str) -> str:
    group = ospf.neighbors(net, device)
    out = ["", f"{'Neighbor ID':<16}{'Pri':<6}{'State':<16}{'Dead Time':<12}{'Address':<16}Interface"]
    for mine, other, theirs in group:
        role = _roles(net, device, [o for m, o, _ in group if m.l3.name == mine.l3.name])[other]
        out.append(f"{ospf.router_id(net, other):<16}{'1':<6}{'FULL/' + role:<16}{'00:00:35':<12}{str(theirs.l3.ip):<16}{mine.l3.name}")
    return "\n".join(out)


def ospf_interface(net: Network, device: str) -> str:
    group = ospf.neighbors(net, device)
    out = []
    for i in ospf.interfaces(net, device):
        count = sum(a.l3.name == i.l3.name for a, _, _ in group)
        out += [f"{i.l3.name} is up, line protocol is up", f"  Internet address is {i.l3.ip}/{i.l3.network.prefixlen}, Area {i.area}",
                f"  Process ID {net.devices[device].router.ospf.process_id}, Router ID {ospf.router_id(net, device)}, Network Type BROADCAST, Cost: {i.cost}",
                "  No Hellos (Passive interface)" if i.passive else "  Timer intervals configured, Hello 10, Dead 40, Wait 40, Retransmit 5",
                f"  Neighbor Count is {count}, Adjacent neighbor count is {count}"]
    return "\n".join(out)


def ospf_summary(net: Network, device: str) -> str:
    areas: dict[int, int] = {}
    for i in ospf.interfaces(net, device):
        areas[i.area] = areas.get(i.area, 0) + 1
    out = [f' Routing Process "ospf {net.devices[device].router.ospf.process_id}" with ID {ospf.router_id(net, device)}',
           f" Number of areas in this router is {len(areas)}. {len(areas)} normal 0 stub 0 nssa"]
    for area, n in sorted(areas.items()):
        out += [f"    Area {'BACKBONE(0)' if area == 0 else area}", f"        Number of interfaces in this area is {n}"]
    return "\n".join(out)


def ip_protocols(net: Network, device: str) -> str:
    proc = net.devices[device].router.ospf
    if proc is None:
        return ""
    out = ["", f'Routing Protocol is "ospf {proc.process_id}"', f"  Router ID {ospf.router_id(net, device)}", "  Maximum path: 4", "  Routing for Networks:"]
    out += [f"    {n.network} {n.wildcard} area {n.area}" for n in proc.networks]
    if proc.passive:
        out += ["  Passive Interface(s):"] + [f"    {p}" for p in proc.passive]
    return "\n".join(out + ["  Distance: (default is 110)"])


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
        phys = parent_iface(name)
        st, proto = _status(net, device, phys, name if "." in name else None)
        out.append(f"{name} is {st}, line protocol is {proto}")
        hw = "CN Gigabit Ethernet" if name.startswith("Gigabit") else "Lance"
        mac = cisco_mac(net.mac[(device, phys)])
        out.append(f"  Hardware is {hw}, address is {mac} (bia {mac})")
        if dev.type == "router":
            cfg = dev.router.interfaces[name]
            if cfg.description:
                out.append(f"  Description: {cfg.description}")
            prefix = mask_to_prefix(cfg.mask) if cfg.mask else None
            if cfg.ip and prefix is not None:
                out.append(f"  Internet address is {cfg.ip}/{prefix}")
            if cfg.vlan is not None:
                out.append(f"  Encapsulation 802.1Q Virtual LAN, Vlan ID  {cfg.vlan}")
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
def _wrap_ports(ports: list[str], width: int = 31) -> list[str]:
    lines, cur = [], ""
    for p in ports:
        piece = (", " if cur else "") + p
        if len(cur) + len(piece) > width:
            lines.append(cur + ",")
            cur = p
        else:
            cur += piece
    lines.append(cur)
    return lines


def vlan_brief(net: Network, device: str) -> str:
    cfg = net.devices[device].switch
    out = [f"{'VLAN':<5}{'Name':<33}{'Status':<10}Ports", "---- -------------------------------- --------- -------------------------------"]
    vlans = dict(sorted(cfg.vlans.items()))
    for vid, name in list(vlans.items()) + list(RESERVED_VLANS.items()):
        members = [short_iface(p) for p, sp in cfg.ports.items() if sp.mode == "access" and sp.access_vlan == vid]
        wrapped = _wrap_ports(members) if members else [""]
        status = "act/unsup" if vid in RESERVED_VLANS else "active"
        out.append(f"{vid:<5}{name:<33}{status:<10}{wrapped[0]}")
        out.extend(f"{'':<48}{w}" for w in wrapped[1:])
    return "\n".join(out)


def mac_table(net: Network, device: str) -> str:
    out = ["          Mac Address Table", "-------------------------------------------", "",
           "Vlan    Mac Address       Type        Ports", "----    -----------       --------    -----", ""]
    for (vlan, mac), port in sorted(net.mac_table.get(device, {}).items()):
        out.append(f"{vlan:>4}    {cisco_mac(mac):<18}{'DYNAMIC':<12}{short_iface(port)}")
    return "\n".join(out)


def interfaces_trunk(net: Network, device: str) -> str:
    cfg = net.devices[device].switch
    trunks = [(p, sp) for p, sp in cfg.ports.items() if sp.mode == "trunk"]
    if not trunks:
        return ""
    out = [f"{'Port':<12}{'Mode':<13}{'Encapsulation':<15}{'Status':<14}Native vlan"]
    for p, sp in trunks:
        status = "trunking" if net.link_up(device, p) else "not-trunking"
        out.append(f"{short_iface(p):<12}{'on':<13}{'802.1q':<15}{status:<14}{sp.native_vlan}")
    out += ["", f"{'Port':<12}Vlans allowed on trunk"]
    for p, sp in trunks:
        out.append(f"{short_iface(p):<12}{'1-1005' if sp.allowed_vlans in ('all', '') else sp.allowed_vlans}")
    out += ["", f"{'Port':<12}Vlans allowed and active in management domain"]
    for p, sp in trunks:
        active = [str(v) for v in sorted(cfg.vlans) if vlan_allowed(sp.allowed_vlans, v)]
        out.append(f"{short_iface(p):<12}{','.join(active)}")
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
        for name in sorted(dev.router.interfaces, key=lambda n: (parent_iface(n), n)):
            cfg = dev.router.interfaces[name]
            body.append(f"interface {name}")
            if cfg.description:
                body.append(f" description {cfg.description}")
            if cfg.vlan is not None:
                body.append(f" encapsulation dot1Q {cfg.vlan}")
            body.append(f" ip address {cfg.ip} {cfg.mask}" if cfg.ip else " no ip address")
            if cfg.helper:
                body.append(f" ip helper-address {cfg.helper}")
            if cfg.ospf_cost:
                body.append(f" ip ospf cost {cfg.ospf_cost}")
            if cfg.acl_in:
                body.append(f" ip access-group {cfg.acl_in} in")
            if cfg.acl_out:
                body.append(f" ip access-group {cfg.acl_out} out")
            if "." not in name:
                body += [" duplex auto", " speed auto"]
            if cfg.shutdown:
                body.append(" shutdown")
            body.append("!")
        if dev.router.ospf:
            o = dev.router.ospf
            body.append(f"router ospf {o.process_id}")
            body += [f" router-id {o.router_id}"] if o.router_id else []
            body.append(" log-adjacency-changes")
            body += [f" passive-interface {p}" for p in o.passive]
            body += [f" network {n.network} {n.wildcard} area {n.area}" for n in o.networks]
            body += [" default-information originate"] if o.default_originate else []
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
            if sp.mode == "access":
                if sp.access_vlan != 1:
                    body.append(f" switchport access vlan {sp.access_vlan}")
                    body.append(" switchport mode access")
            else:
                if sp.native_vlan != 1:
                    body.append(f" switchport trunk native vlan {sp.native_vlan}")
                if sp.allowed_vlans not in ("all", ""):
                    body.append(f" switchport trunk allowed vlan {sp.allowed_vlans}")
                body.append(" switchport mode trunk")
            if sp.shutdown:
                body.append(" shutdown")
            body.append("!")
        body += ["interface Vlan1", " no ip address", " shutdown", "!"]
    body += ["line con 0", "!", "line vty 0 4", " login", "!", "end"]
    text = "\n".join(body)
    return f"Building configuration...\n\nCurrent configuration : {len(text)} bytes\n{text}"
