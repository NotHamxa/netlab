# NETLAB: Automated Networking Lab Grader

A Packet Tracer style networking lab in the browser, with automatic grading. It opens on a free workspace: drag in
routers, switches, PCs and servers, connect them, configure them (IOS-style CLI or Config tab) and watch packets
move. Open a lab and a lab window appears with the instructions and two buttons: **Check Results** (instant, as
often as you like) and **Submit** (the official grade, on real Linux containers when Docker is running). Every
failed check says why it failed.

Plans: [docs/PLAN.md](docs/PLAN.md) (v1) and [docs/PLAN-v2-packet-tracer.md](docs/PLAN-v2-packet-tracer.md) (v2).

## What it does
- **Devices**: Router (Cisco 2911, Gi0/0-0/2), Switch (Cisco 2960, Fa0/1-24 + Gi0/1-2), PC, Server.
- **Cabling**: Automatic picks free ports, Cable lets you choose them; link lights turn green when both ends are up
  (router interfaces start `shutdown`, like real IOS).
- **Router / switch CLI**: user/privileged/config/interface/sub-interface/VLAN/ACL modes, abbreviations
  (`conf t`, `sh ip int br`, `no shut`), `?` help, `% Invalid input detected at '^' marker.`, `do`, link up/down
  messages, Tab completion, `| include/exclude/begin/section`, `show running-config`, `show ip route`, `show ip interface brief`, `show access-lists` (with match
  counters), `show arp`, `show vlan brief`, `show mac address-table`, `show interfaces trunk`, `ping`, `traceroute`.
- **ACLs**: standard, extended and named; wildcard masks, `host`/`any`, `eq/neq/gt/lt/range`, `established`,
  implicit deny, `ip access-group ... in|out`.
- **Switching**: MAC learning per VLAN, flooding, access/trunk ports, allowed/native VLANs, 802.1Q tags,
  router-on-a-stick sub-interfaces (`encapsulation dot1Q`).
- **DHCP**: pools, excluded addresses and relay (`ip helper-address`) on routers, DHCP mode on PCs.
- **OSPF**: `router ospf`, areas, cost, passive interfaces, router ID, `default-information originate`, neighbours,
  rerouting when a link goes down. Static routes are supported too; RIP, EIGRP, NAT and STP are not.
- **PC Desktop**: IP Configuration (static or DHCP), Web Browser and Command Prompt (`ipconfig [/all] [/renew]`,
  `ping [-n]`, `tracert`, `arp -a/-d`, `telnet`, `ssh`).
- **Config tabs**: GUI forms for routers/switches/hosts; every change runs the equivalent IOS commands and lists them.
- **Realtime / Simulation mode**: send a ping with the Packet tool; Simulation mode steps through every frame with
  animated envelopes and an inspector (Ethernet, ARP, IPv4, ICMP/TCP, and the decision each device made).
- **Grading**: interface, route, VLAN, ACL, ping, TCP and path checks with hints and automatic diagnosis
  ("R2: no route to 192.168.3.0", "denied by ACL 110 ... implicit deny"). Graded by the simulator or on Docker
  (each switch VLAN becomes a Docker network; routers get real interfaces, routes and iptables ACLs, a BIRD daemon
  for OSPF and dnsmasq for DHCP).

## Requirements
- Python 3.12+ (tested on 3.14), Node 20+ (tested on 24)
- Docker Desktop (optional: without it, grading uses the built-in simulator)

## Run it
Backend (FastAPI, port 8000):
```bash
cd backend
python -m venv .venv
.venv/Scripts/activate        # Windows (Git Bash: source .venv/Scripts/activate)
pip install -r requirements.txt
uvicorn app.main:app --port 8000
```
On Windows with Python 3.14, uvicorn's `--reload` can hang after detecting a change; restart the server after
editing `backend/app`. Lab YAML files in `backend/labs/` are re-read automatically.

Frontend (React + Vite + shadcn/ui, port 5173):
```bash
cd frontend
npm install
npm run dev                   # add -- --host to open it to your local network
```
Open http://localhost:5173. The first Docker grading run builds the `netlab-node` image (1-2 minutes).

## Tests
```bash
cd backend
.venv/Scripts/python -m pytest
```
Reference solutions in `backend/labs/solutions/` are typed into the CLI by the tests, then graded.

## Layout
```
backend/app/
  main.py                 API: labs, validate, console (CLI / Command Prompt), pdu (simulation), submissions
  assignment.py           lab + check schema
  net/model.py            devices, ports, configs, links
  net/engine.py           packet engine: L1 links, ARP, switching/VLANs, routing, ICMP, TCP, ACLs, event log
  net/ios.py              IOS-style CLI       net/show.py   show commands + running-config
  net/pc.py               PC Command Prompt   net/acl.py    ACL parse/format/match
  net/dhcp.py             DHCP leases         net/ospf.py   OSPF neighbours and routes
  net/l2.py               broadcast domains
  net/session.py          per-browser live network state (ARP/MAC tables, ACL counters)
  grader/                 validator, checks, engine (pipeline), docker_runner (real containers)
backend/labs/             lab YAML files + CLI-script reference solutions
node-image/Dockerfile     Alpine node used for Docker grading
frontend/src/
  components/topology/    canvas (React Flow), Cisco-style icons, cables with link lights and packet animation
  components/device/      device windows: CLI terminal, router/switch/PC config, PC desktop
  components/workspace/   menus and toolbar, device bar, lab window, simulation panel, submit dialog
  pages/                  Workspace (free or lab), Submission, Instructor
```

## Adding a lab
Create `backend/labs/<id>.yaml` (`id`, `title`, `description` markdown, `requirements.devices`,
`starterTopology`, `checks`) and a reference solution `backend/labs/solutions/<id>.yaml` (`links`, `hosts`, `dhcp`,
`cli` scripts per device). Keep the answer out of the description and hints: students see both. The tests prove the lab is solvable.
