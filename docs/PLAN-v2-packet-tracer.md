# NETLAB v2: Packet Tracer realism

Status: phases A-G built (see section 5). Docker grading supports the v2 model.

Update (2026-12-20, v3): the screen was rebuilt around one Packet Tracer style workspace (free workspace by default,
lab window with Check Results and Submit, device bar, undo, delete and automatic cables), and DHCP and OSPF were added.
The README describes the current state.

Goal: devices should look and behave like the ones in Cisco Packet Tracer and the CCNA course. PCs get an
IP Configuration dialog and a Command Prompt; routers and switches get an IOS-style CLI; switches really
switch (MAC learning, VLANs); routers really route and filter (ACLs); and students can watch packets move.

---

## 1. What changes, in one picture

```
today                                   v2
-----                                   --
"switch" = a LAN bubble                 switch = real device with ports Fa0/1..24, MAC table, VLANs
cable = device <-> LAN                  cable = port <-> port (pick the port, like Packet Tracer)
router IPs typed in a side panel        router configured in an IOS CLI (or Config tab), interfaces
                                        start "shutdown" with red link lights until "no shutdown"
firewall rules = our own format         real ACLs: standard / extended / named, wildcard masks,
                                        implicit deny, "ip access-group 101 in", hit counters
"Send packet" result text               Command Prompt (ping, tracert, ipconfig, arp -a) and a
                                        Simulation mode that steps through each frame/packet
```

---

## 2. Devices

### 2.1 PC / Server (device window tabs: **Config**, **Desktop**)
- **IP Configuration** dialog: Static / DHCP, IPv4 address, subnet mask (dotted, e.g. 255.255.255.0),
  default gateway, DNS server. Exactly like Packet Tracer's Desktop > IP Configuration.
- **Command Prompt** (terminal look):
  - `ipconfig`, `ipconfig /all`
  - `ping <ip|name>` (4 replies, "Request timed out", "Destination host unreachable", TTL, time)
  - `tracert <ip>`
  - `arp -a` (shows the ARP cache that real pings filled)
  - `nslookup` (later, with DNS)
- Server extras: services on/off (HTTP 80, SSH 22, DNS, DHCP later).

### 2.2 Router (tabs: **Config**, **CLI**)
Ports: `GigabitEthernet0/0`, `0/1`, `0/2` (abbreviations `g0/0`, `gi0/0` accepted).
Interfaces are **shutdown by default**; link light turns green only after `no shutdown` on both ends.

IOS modes and prompts: `Router>` → `enable` → `Router#` → `configure terminal` → `Router(config)#` →
`interface g0/0` → `Router(config-if)#`. `exit`, `end`, `?` help, Tab completion, command abbreviations
(`conf t`, `sh ip int br`, `no shut`), "% Invalid input detected" errors like the real thing.

Commands (first version):
| Area | Commands |
|---|---|
| Basics | `hostname R1`, `enable`, `configure terminal`, `exit`, `end`, `do <cmd>` |
| Interfaces | `interface g0/0`, `ip address 10.0.1.1 255.255.255.0`, `no shutdown`, `shutdown`, `description ...` |
| Routing | `ip route 10.1.3.0 255.255.255.0 10.0.12.2`, `ip route 0.0.0.0 0.0.0.0 <next-hop>` |
| ACLs | `access-list 10 permit 10.0.2.0 0.0.0.255`, `access-list 101 deny tcp 10.0.1.0 0.0.0.255 host 10.0.3.10 eq 22`, `access-list 101 permit ip any any`, `ip access-list extended NAME` + numbered entries, `ip access-group 101 in/out` |
| Inter-VLAN | sub-interfaces `interface g0/0.10`, `encapsulation dot1Q 10` (router-on-a-stick) |
| Show | `show ip interface brief`, `show ip route`, `show running-config`, `show access-lists` (with match counters), `show interfaces`, `show arp` |
| Tools | `ping`, `traceroute` from the router |
| Later | `router ospf 1` / `network ... area 0`, `router rip`, `ip dhcp pool`, `ip nat inside/outside` |

### 2.3 Switch (tabs: **Config**, **CLI**)
Ports `FastEthernet0/1` to `0/24` plus `GigabitEthernet0/1-2`. All ports in VLAN 1 by default.
- Real L2 behaviour: **MAC address learning**, flooding unknown destinations, per-VLAN broadcast domains.
- Commands: `vlan 10`, `name SALES`, `interface fa0/1`, `switchport mode access`, `switchport access vlan 10`,
  `switchport mode trunk`, `switchport trunk allowed vlan 10,20`, `interface range fa0/1 - 10`, `shutdown`.
- Show: `show vlan brief`, `show mac address-table`, `show interfaces trunk`, `show running-config`.
- Later: STP (`show spanning-tree`), port security, Layer 3 switch with SVIs (`interface vlan 10`).

### 2.4 Two ways to configure, always in sync
- **Config tab** (GUI forms) and **CLI tab** both edit the same running-config. Typing a command updates the
  forms; changing a form appends the equivalent command, so beginners can learn the CLI by watching it.
- `show running-config` is generated from the device state, so it is always correct.

---

## 3. Canvas changes
- **Port-based cabling**: Cable tool asks which port on each end (popup list of free ports, like PT).
  Cable label shows the ports (`Gi0/0 - Fa0/1`).
- **Link lights**: green dot at each end when the port is up, red when shut down or the other side is down,
  amber while a switch port is "learning" (if we do STP).
- Device icons in Packet Tracer style (PC, server, router, switch), hostnames under them.
- Double-click a device to open its window (Config / CLI / Desktop tabs) as a floating, draggable window.
- **Simulation mode** (toggle, bottom right, like PT "Realtime / Simulation"):
  - event list (time, last device, at device, type: ARP / ICMP / TCP)
  - packets drawn as envelopes moving along cables, step forward/back, play
  - click an envelope to see its layers: Ethernet (src/dst MAC, VLAN tag), IP (src/dst, TTL), ICMP/TCP,
    and the decision taken at that device ("ACL 101 line 2 denied it", "no route", "MAC table lookup: Fa0/3")

---

## 4. How it works underneath

### 4.1 Source of truth
Each device stores a structured config (JSON): hostname, interfaces (ip, mask, shutdown, vlan mode,
sub-interfaces), static routes, ACLs, VLAN database, PC IP settings. The CLI parser turns commands into
changes to that config; the running-config is generated back from it. Submissions save this config.

### 4.2 Network engine (simulator, Python, backend)
Rebuilt as a real layered packet engine, used for the CLI, Command Prompt, Simulation mode and grading:
- L1: link up only if both ports are up (no shutdown) and cabled
- L2: Ethernet frames, ARP request/reply with ARP caches, switch MAC learning and flooding, 802.1Q tags on trunks
- L3: longest-prefix routing, TTL, ICMP echo / time-exceeded / unreachable
- ACLs: evaluated in order with wildcard masks, first match wins, implicit `deny any`, in/out per interface, hit counters
- Every step is recorded as an event, which feeds Simulation mode and the grader's diagnosis

### 4.3 Real containers (Docker grading) stay, but get closer to reality
- Every cable becomes its own 2-port Docker network (a real point-to-point L2 link).
- Switch container: Linux bridge with `vlan_filtering` (access/trunk ports and VLANs map 1:1).
- Router container: interfaces + `ip route`; sub-interfaces become `eth0.10` VLAN interfaces; ACLs are
  translated to iptables rules on the matching interface and direction, with the implicit deny.
- So the same student config is checked in the simulator (fast, while building) and on real Linux (final grade).

### 4.4 Grader additions
New check types: `vlan` (port X is in VLAN 10), `acl-applied` (ACL 101 inbound on g0/0), `config`
(e.g. hostname, interface up), `reachability-matrix` (who must / must not reach whom), plus the existing
ping/tcp/route/path checks. Feedback quotes the exact ACL line or missing command when possible.

---

## 5. Phases

| # | Phase | Contents | Status |
|---|---|---|---|
| A | Device model + port cabling | new config model, port picker on cables, link lights, PT-style icons, device window | done |
| B | PC Desktop | IP Configuration dialog, Command Prompt (ipconfig, ping, tracert, arp -a) on the new engine | done |
| C | Router IOS CLI | modes, interfaces, no shutdown, ip address/mask, static routes, show commands, ping/traceroute | done |
| D | ACLs | standard/extended/named, in/out, implicit deny, show access-lists counters, grader + Docker iptables | done |
| E | Real switches | MAC learning, VLANs, access/trunk, show vlan brief / mac address-table, router-on-a-stick | done |
| F | Simulation mode | event list, animated envelopes, per-layer packet inspector | done |
| G | Labs rewrite | port the 3 labs to the new model + new labs: VLANs, inter-VLAN routing, ACLs | done |
| Later | | OSPF/RIP, DHCP, NAT, DNS, STP, port security, L3 switch | |

Suggested order: A → B → C → D → G (ACL lab) → E → F. A+B+C+D already feels like Packet Tracer.

## 6. Decisions (made)
1. CLI: Cisco IOS style.
2. Engine: simulator first; Docker grading translated afterwards (switch VLANs become Docker networks,
   routers get real interfaces, static routes and iptables ACLs). Docker and simulator agree on all lab checks.
3. Scope: all phases A-G.
4. YAML: kept as an advanced / export view.
5. Next ideas: DHCP, NAT, OSPF/RIP, STP, DNS, port security, Layer 3 switch (SVIs), instructor lab editor, logins.
