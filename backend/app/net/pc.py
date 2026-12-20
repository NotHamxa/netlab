"""PC / server Command Prompt, like Packet Tracer's Desktop > Command Prompt."""

from __future__ import annotations

from typing import Callable

from app.net.addr import parse_ip
from app.net.engine import Network

PROMPT = "C:\\>"
HELP_TEXT = """Available Commands
?          Display the list of available commands
arp        Display the arp table
help       Display the list of available commands
ipconfig   Display network configuration
ping       Send echo messages
ssh        Test an SSH server (ssh -l user target)
telnet     Open a TCP connection (telnet target [port])
tracert    Trace route to destination"""


def _resolve(net: Network, target: str):
    ip = parse_ip(target)
    if ip is not None:
        return ip
    if target in net.devices:  # NETLAB convenience: ping by device name
        ifs = net.l3.get(target)
        return ifs[0].ip if ifs else None
    return None


def run(net_factory: Callable[[], Network], device: str, line: str) -> str:
    parts = line.strip().split()
    if not parts:
        return ""
    cmd = parts[0].lower()
    net = net_factory()
    dev = net.devices[device]
    if cmd in ("?", "help"):
        return HELP_TEXT
    if cmd == "ipconfig":
        flag = parts[1].lower() if len(parts) > 1 else ""
        if flag in ("/renew", "/release"):
            if not dev.host.ip.dhcp:
                return "Port is not in DHCP mode."
            if flag == "/release":
                return "NETLAB keeps DHCP leases up to date by itself. Choose Static in IP Configuration to drop one."
            if device not in net.leases:
                return net.dhcp_errors.get(device, "DHCP request failed.")
        ip = net.host_ip(device)
        lines = ["", "FastEthernet0 Connection:(default port)", "",
                 "   Connection-specific DNS Suffix..: "]
        if len(parts) > 1 and parts[1].lower() == "/all":
            from app.net.addr import windows_mac
            lines.append(f"   Physical Address................: {windows_mac(net.mac[(device, 'FastEthernet0')]).upper()}")
        lines += [f"   IPv4 Address....................: {ip.address or '0.0.0.0'}",
                  f"   Subnet Mask.....................: {ip.mask or '0.0.0.0'}",
                  f"   Default Gateway.................: {ip.gateway or '0.0.0.0'}"]
        if len(parts) > 1 and parts[1].lower() == "/all":
            lines.append(f"   DHCP Enabled....................: {'Yes' if dev.host.ip.dhcp else 'No'}")
            lines.append(f"   DNS Servers.....................: {ip.dns or '0.0.0.0'}")
        return "\n".join(lines) + "\n"
    if cmd == "arp":
        if len(parts) > 1 and parts[1].lower() == "-d":
            net.arp[device] = {}
            return ""
        if len(parts) < 2 or parts[1].lower() not in ("-a", "-g"):
            return "Usage: arp -a | arp -d"
        entries = net.arp.get(device, {})
        if not entries:
            return "No ARP Entries Found"
        out = ["  Internet Address      Physical Address      Type"]
        out += [f"  {str(ip):<22}{mac.lower():<22}dynamic" for ip, (mac, _) in sorted(entries.items())]
        return "\n".join(out)
    if cmd == "ping":
        count = 4
        args = parts[1:]
        if "-n" in args:
            i = args.index("-n")
            if i + 1 < len(args) and args[i + 1].isdigit():
                count = max(1, min(20, int(args[i + 1])))
                args = args[:i] + args[i + 2:]
        if not args:
            return "Usage: ping [-n count] <ip address>"
        ip = _resolve(net, args[0])
        if ip is None:
            return f"Ping request could not find host {args[0]}. Please check the name and try again."
        out = ["", f"Pinging {ip} with 32 bytes of data:", ""]
        received, times = 0, []
        for r in net.ping(device, ip, count):
            if r.status == "reply":
                received += 1
                times.append(r.time_ms)
                t = "time<1ms" if r.time_ms == 0 else f"time={r.time_ms}ms"
                out.append(f"Reply from {r.from_ip}: bytes=32 {t} TTL={r.ttl}")
            elif r.status == "unreachable":
                received += 1  # Windows counts these as received
                out.append(f"Reply from {r.from_ip}: Destination host unreachable.")
            elif r.status == "ttl-exceeded":
                received += 1
                out.append(f"Reply from {r.from_ip}: TTL expired in transit.")
            else:
                out.append("Request timed out.")
        lost = count - received
        out += ["", f"Ping statistics for {ip}:",
                f"    Packets: Sent = {count}, Received = {received}, Lost = {lost} ({round(lost * 100 / count)}% loss),"]
        if times:
            out += ["Approximate round trip times in milli-seconds:",
                    f"    Minimum = {min(times)}ms, Maximum = {max(times)}ms, Average = {sum(times) // len(times)}ms"]
        return "\n".join(out) + "\n"
    if cmd == "tracert":
        if len(parts) < 2:
            return "Usage: tracert <ip address>"
        ip = _resolve(net, parts[1])
        if ip is None:
            return f"Unable to resolve target system name {parts[1]}."
        out = ["", f"Tracing route to {ip} over a maximum of 30 hops: ", ""]
        for n, row in enumerate(net.traceroute(device, ip, max_hops=30), start=1):
            frm = next((r.from_ip for r in row if r.from_ip), None)
            cells = "".join(f"{('0 ms' if r.status in ('reply', 'ttl-exceeded') else '*'):<10}" for r in row)
            tail = frm if frm else "Request timed out."
            if any(r.status == "unreachable" for r in row):
                tail = f"{frm}  reports: Destination host unreachable."
            out.append(f"  {n:<3} {cells}{tail}")
        out += ["", "Trace complete."]
        return "\n".join(out) + "\n"
    if cmd in ("telnet", "ssh"):
        args = parts[1:]
        if cmd == "ssh":
            if len(args) < 3 or args[0].lower() != "-l":
                return "Usage: ssh -l username target"
            args = args[2:]
        if not args:
            return "Usage: telnet target [port]"
        port = args[1] if len(args) > 1 else ("22" if cmd == "ssh" else "23")
        if not port.isdigit() or not 1 <= int(port) <= 65535:
            return "Invalid port number."
        ip = _resolve(net, args[0])
        if ip is None:
            return f"Could not find host {args[0]}."
        status = net.tcp_connect(device, ip, int(port)).status
        if status == "open":
            return f"Trying {ip} ...Open\n\n[Port {port} answered. NETLAB has no login shell, so the connection was closed again.]"
        if status == "refused":
            return f"Trying {ip} ...\n% Connection refused by remote host"
        return f"Trying {ip} ...\n% Connection timed out; remote host not responding"
    if cmd == "cls":
        return ""
    return "Invalid Command."
