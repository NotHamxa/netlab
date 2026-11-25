# NETLAB: Automated Networking Lab Assignment Grader

Status: MVP built (see section 6). Decisions are in section 7.

**One-liner:** an instructor publishes a networking lab. A student builds a virtual topology for it
(hosts, routers, LANs, IPs, routes, firewall rules). NETLAB checks the design, actually runs it in
Docker containers, tests connectivity and configuration, and returns a score with feedback that
explains *why* something failed.

**Stack:** FastAPI (backend + grader), React + Vite + TypeScript (frontend), Docker (network emulation),
SQLite (storage, can move to Postgres later).

---

## 1. Users and roles

**Decided: no login for now.** The app is open: anyone can use every page, including the instructor pages.
A submission just asks for the student's name (and roll number). The name is remembered in the browser,
so history works without accounts. Accounts and roles can be added later without changing the pages.

| Area | What it does |
|---|---|
| Student side | browse labs, build/submit a topology, see results and feedback, resubmit, see history (filtered by name) |
| Instructor side (open for now) | create/edit labs, write checks, see all submissions, export grades |

Later: login with two roles (JWT), instructor pages locked to instructors, students see only their own submissions.

---

## 2. Features

### 2.1 MVP (must have for the demo)
1. **Lab catalogue**: list of assignments with title, difficulty, points, deadline.
2. **Lab page**: description (markdown), required nodes, list of checks the student will be graded on (with points).
3. **Topology editor**: student writes topology in YAML (starter template prefilled).
4. **Live validation**: as they type, show errors like duplicate IP, IP outside subnet, next hop not reachable,
   missing required node, plus a **topology diagram** that redraws live.
5. **Submit and grade**: backend builds the topology in Docker, runs the checks, tears it down.
6. **Results page**: score, each check pass/fail, command output (ping/traceroute), instructor hint,
   and an automatic **diagnosis** ("packet dropped at r1: no route to 10.0.3.0/24").
7. **Submission history** per student per lab.
8. **2-3 sample labs**: static routing, multi-router routing, firewall rules.

### 2.2 Should have
- Instructor UI to create/edit labs and checks (otherwise labs are YAML files in the repo).
- "Simulate" mode: grade without Docker using a Python packet-walk simulator (fast, also used for the diagnosis text).
- Live run log while grading (WebSocket/SSE): "creating r1... applying routes... running check 3/6".
- Highlight the failing packet's path on the topology diagram.
- Grades export (CSV) for the instructor.

### 2.3 Nice to have ("extend with more protocols and automatic feedback" from the brief)
- **Visual drag-and-drop topology builder** (instead of, or alongside, YAML).
- Dynamic routing with FRR: OSPF / RIP labs, checks like "r1 has OSPF neighbor r2", "route learned via OSPF".
- NAT, DHCP, DNS, VLAN labs.
- Web terminal into a running node (students can debug with `ping`, `ip route` themselves).
- LLM-written feedback summary from the report.
- Deadlines, attempt limits, leaderboard.

---

## 3. Page layouts (wireframes)

### 3.1 Lab catalogue `/`
```
+--------------------------------------------------------------+
| NETLAB                       [Labs] [Instructor]  Name: Ali v |
+--------------------------------------------------------------+
|  Labs                                                        |
|  +-------------------+ +-------------------+ +-------------+ |
|  | Lab 1             | | Lab 2             | | Lab 3       | |
|  | Static routing    | | Three routers     | | Firewall    | |
|  | Easy  . 30 pts    | | Medium . 50 pts   | | Medium      | |
|  | Best: 30/30  ok   | | Not attempted     | | Due Dec 10  | |
|  +-------------------+ +-------------------+ +-------------+ |
+--------------------------------------------------------------+
```

### 3.2 Lab workspace `/labs/:id` (main page, students spend most time here)
```
+--------------------------------------------------------------+
| < Labs   Lab 1: Static routing                      30 pts   |
+---------------------------+----------------------------------+
| [Task] [Checks] [History] |   Topology diagram (live)        |
|                           |                                  |
| Connect LAN1 and LAN2     |     (h1)--[lan1]--(r1)--[lan2]--(h2)
| through router r1 ...     |                                  |
|                           +----------------------------------+
| Required: h1 host,        |  YAML editor                     |
|  h2 host, r1 router       |  networks:                       |
|                           |    lan1: { subnet: 10.0.1.0/24 } |
| Checks:                   |  nodes:                          |
|  - h1 can ping h2  10pts  |    h1: ...                       |
|  - h1 default route 5pts  +----------------------------------+
|  - path h1>r1>h2   5pts   | ! line 12: 10.0.3.5 is not in    |
|                           |   lan2 (10.0.2.0/24)             |
|                           | [Simulate]   [Submit for grading]|
+---------------------------+----------------------------------+
```

### 3.3 Result page `/submissions/:id`
```
+--------------------------------------------------------------+
| Lab 1 . Submission #4 . Docker . 12.3 s        Score 20 / 30  |
+--------------------------------------------------------------+
| [ok]  h1 can ping h2                                10 / 10   |
| [ok]  h1 has a default route via r1                  5 / 5    |
| [x]   h2 can reach h1's web server (tcp 80)          0 / 10   |
|       Diagnosis: request h2 -> r1 -> h1 arrived, but nothing  |
|       listens on tcp port 80 (connection refused)             |
|       Hint: add a service on h1                               |
|       > show raw output                                       |
| [ok]  path h1 -> r1 -> h2                            5 / 5    |
+--------------------------------------------------------------+
| Topology diagram with the failing path highlighted in red     |
+--------------------------------------------------------------+
```

### 3.4 Instructor pages
- `/instructor/labs`: list, create, edit (form for metadata + YAML or form builder for checks), publish/unpublish.
- `/instructor/labs/:id/submissions`: table of students, best score, attempts, last submitted, export CSV.

---

## 4. Data formats

### Student topology (submission)
```yaml
name: my-solution
networks:
  lan1: { subnet: 10.0.1.0/24 }
  lan2: { subnet: 10.0.2.0/24 }
nodes:
  h1:
    kind: host
    interfaces: [{ network: lan1, ip: 10.0.1.10/24 }]
    routes: [{ to: default, via: 10.0.1.1 }]
  r1:
    kind: router
    interfaces:
      - { network: lan1, ip: 10.0.1.1/24 }
      - { network: lan2, ip: 10.0.2.1/24 }
    firewall:
      - { chain: FORWARD, action: DROP, proto: tcp, dst: 10.0.2.0/24, dport: 22 }
  h2:
    kind: host
    interfaces: [{ network: lan2, ip: 10.0.2.10/24 }]
    routes: [{ to: default, via: 10.0.2.1 }]
    services: [{ proto: tcp, port: 80 }]
```

### Assignment (lab)
```yaml
id: lab1-static-routing
title: "Lab 1: Static routing between two LANs"
requirements:
  nodes: { h1: host, h2: host, r1: router }
  maxNodes: 4
starterTopology: |
  ...
checks:
  - { id: ping-h1-h2, type: ping, from: h1, to: h2, points: 10, hint: "Does h1 have a default route?" }
  - { id: h1-default, type: route, node: h1, destination: default, via: r1, points: 5 }
  - { id: path, type: path, from: h1, to: h2, through: [r1], points: 5 }
  - { id: no-ssh, type: tcp, from: h1, to: h2, port: 22, expect: fail, points: 5 }
```

Check types: `ping`, `tcp`, `route`, `interface`, `path` (later: `ospfNeighbor`, `dnsResolves`, `dhcpLease`, `nat`).

---

## 5. Architecture

```
React (Vite)                         FastAPI
  catalogue / workspace / results ─► /api/* ─► SQLite (labs, submissions, results)
                                       │
                                       ▼
                                 grading engine
                     parse ─► validate ─► deploy ─► run checks ─► report
                                            │
                          +-----------------+------------------+
                          ▼                                    ▼
                   Docker runner                          Simulator runner
          (container per node, bridge net               (pure Python, no Docker,
           per LAN, ip/iptables applied inside)          also produces diagnosis)
```

**How Docker emulation works:** each node is a small Alpine container with `iproute2`, `iptables`, `ping`,
`traceroute`, `netcat`. Each LAN is a Docker bridge network used only as a switch (layer 2). Docker's own IPs
are removed and the student's IPs, routes, firewall rules and listening services are applied inside the
containers. Routers get IP forwarding on, hosts do not. This way student mistakes behave like real ones.
Mininet is the alternative in the brief, but it needs Linux, and we are on Windows, so Docker is the default.

### API
| Method | Path | Purpose |
|---|---|---|
| GET  | `/api/health` | backend status, Docker reachable or not |
| GET  | `/api/labs` | catalogue |
| GET  | `/api/labs/{id}` | lab detail |
| POST | `/api/validate` | parse + static validation + diagram data (called live by the editor) |
| POST | `/api/submissions` | submit, grading runs in background |
| GET  | `/api/submissions/{id}` | status + report |
| GET  | `/api/submissions?labId=&student=` | history |
| WS   | `/api/submissions/{id}/logs` | live log (should have) |
| POST/PUT/DELETE | `/api/labs...` | instructor CRUD (should have) |

### Repo layout
```
backend/
  app/
    main.py            FastAPI app + routes
    db.py              SQLite models
    topology.py        topology schema
    assignment.py      lab + check schema
    grader/
      validator.py     static checks
      simulator.py     packet-walk simulator + diagnosis
      docker_runner.py Docker deployment
      checks.py        check evaluation
      engine.py        pipeline + scoring
  labs/                lab YAML files + reference solutions
  tests/
node-image/Dockerfile  Alpine node with networking tools
frontend/
  src/pages/           Catalogue, Workspace, Result, Instructor*
  src/components/      TopologyDiagram, YamlEditor, CheckList, ResultCard
docs/
```

---

## 6. Milestones (suggested)

| # | Goal | Status |
|---|---|---|
| 1 | Grader core: validator + simulator + checks + 3 labs + tests | done |
| 2 | Docker runner: labs graded in real containers, results match simulator | done |
| 3 | API: endpoints above, background grading, SQLite | done |
| 4 | Frontend MVP: catalogue, drag-and-drop workspace, send packet, results | done |
| 5 | Polish: path highlight + CSV export + instructor page (done); WebSocket logs instead of polling, instructor lab editor (todo) | partly |
| later | Accounts | login, student/instructor roles, lock instructor pages |
| 6 | Extensions | OSPF/RIP via FRR, NAT/DHCP/DNS, drag-and-drop builder |
| 7 | Delivery | `docker compose up`, report, slides, demo script |

---

## 7. Decisions
1. Login: open app with a name field for now; accounts come later.
2. Editor: Packet Tracer style drag-and-drop canvas (React Flow), with a YAML tab that stays in sync.
3. Labs: YAML files in `backend/labs/` for now; instructor editor later.
4. Extra protocols: not chosen yet (candidates: OSPF, RIP, NAT, DHCP, DNS, VLAN).
5. Team: solo, building with AI.
6. UI: shadcn/ui (Radix, Nova preset) on Tailwind v4.
