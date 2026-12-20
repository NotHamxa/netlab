"""DHCP: which address every 'DHCP' host gets.

Leases are worked out from the topology (first free address of the pool, in device order) instead of being
remembered, so the canvas, the simulator and the Docker grader always agree on them. A host finds a server
when a router in its broadcast domain has a matching pool, or relays to one with 'ip helper-address'.
"""

from __future__ import annotations

from ipaddress import IPv4Address, IPv4Network
from typing import TYPE_CHECKING

from app.net.addr import network_of, parse_ip, short_iface
from app.net.model import DhcpPool, HostIp

if TYPE_CHECKING:
    from app.net.engine import Network


def pool_for(net: Network, router: str, ip: IPv4Address) -> tuple[str, DhcpPool, IPv4Network] | None:
    for name, pool in net.devices[router].router.dhcp_pools.items():
        subnet = network_of(pool.network, pool.mask)
        if subnet is not None and ip in subnet:
            return name, pool, subnet
    return None


def reaches(net: Network, device: str, dst: IPv4Address) -> bool:
    """Follow routing tables from router to router (used for relayed requests)."""
    for _ in range(16):
        if net.owns_ip(device, dst):
            return True
        hop = net.route(device, dst)
        if isinstance(hop, str):
            return False
        owner = next((d for d in net.devices for i in net.l3[d]
                      if i.ip == hop[1] and net.segments.get((d, i.name)) == net.segments.get((device, hop[0].name), -1)), None)
        if owner is None or net.devices[owner].type != "router":
            return False
        device = owner
    return False


def _find_server(net: Network, host: str, port: str):
    """(router, pool name, pool, subnet) or a reason string."""
    if not net.link_up(host, port):
        return "DHCP failed: the network cable is unplugged or the link is down"
    segment = net.segments.get((host, port))
    near = [i for d in net.devices if net.devices[d].type == "router" for i in net.l3[d]
            if segment is not None and net.segments.get((d, i.name)) == segment and net.l3_up(i)]
    if not near:
        return "DHCP failed: there is no router with an IP address in this network"
    reason = f"DHCP failed: {near[0].device} has no DHCP pool for {near[0].network}"
    for i in near:
        found = pool_for(net, i.device, i.ip)
        if found:
            return (i.device, *found)
        helper = parse_ip(net.devices[i.device].router.interfaces[i.name].helper or "")
        if helper is None:
            continue
        server = net.ip_owner(helper)
        if server is None or net.devices[server].type != "router":
            reason = f"DHCP failed: no DHCP server has the helper address {helper}"
        elif not (reaches(net, i.device, helper) and reaches(net, server, i.ip)):
            reason = f"DHCP failed: {i.device} relays to {helper}, but there is no route there and back"
        else:
            found = pool_for(net, server, i.ip)
            if found:
                return (server, *found)
            reason = f"DHCP failed: {server} has no DHCP pool for {i.network} ({i.device} {short_iface(i.name)})"
    return reason


def assign(net: Network) -> None:
    """Fill net.leases and net.dhcp_errors."""
    hosts = [d for d, dev in net.devices.items() if dev.type in ("pc", "server") and dev.host.ip.dhcp]
    if not hosts:
        return
    used = {i.ip for ifs in net.l3.values() for i in ifs}  # IOS pings an address before offering it
    for host in hosts:
        found = _find_server(net, host, net.devices[host].ports[0])
        if isinstance(found, str):
            net.dhcp_errors[host] = found
            continue
        router, pool_name, pool, subnet = found
        banned = [(parse_ip(x.start), parse_ip(x.end)) for x in net.devices[router].router.dhcp_excluded]
        banned = [(a, b) for a, b in banned if a is not None and b is not None]
        free = next((ip for ip in subnet.hosts() if ip not in used and not any(a <= ip <= b for a, b in banned)), None)
        if free is None:
            net.dhcp_errors[host] = f"DHCP failed: pool {pool_name} on {router} has no free addresses"
            continue
        used.add(free)
        net.leases[host] = HostIp(address=str(free), mask=str(subnet.netmask), gateway=pool.default_router, dns=pool.dns, dhcp=True)


def bindings(net: Network, router: str) -> list[tuple[str, HostIp]]:
    """Leases handed out by this router."""
    out = []
    for host, lease in net.leases.items():
        found = _find_server(net, host, net.devices[host].ports[0])
        if not isinstance(found, str) and found[0] == router:
            out.append((host, lease))
    return out
