# NETLAB: Automated Networking Lab Grader

Students build a network on a Packet Tracer style canvas (PCs, routers, switches, cables, IPs, routes,
firewall rules, services). NETLAB validates it, deploys it as real Docker containers, runs connectivity and
configuration checks, and returns a score with feedback explaining every failure.

See [docs/PLAN.md](docs/PLAN.md) for features, page layouts and the roadmap.

## Requirements
- Python 3.12+ (tested on 3.14)
- Node 20+ (tested on 24)
- Docker Desktop (optional: without it, grading falls back to the built-in simulator)

## Run it

Backend (FastAPI, port 8000):
```bash
cd backend
python -m venv .venv
.venv/Scripts/activate        # Windows (Git Bash: source .venv/Scripts/activate)
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```
On Windows with Python 3.14, uvicorn's `--reload` can hang after detecting a change (the old worker never exits).
If edits to `backend/app` stop taking effect, stop the server and start it again (or run without `--reload`).
Lab YAML files in `backend/labs/` are re-read automatically, no restart needed.

Frontend (React + Vite + shadcn/ui, port 5173):
```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. The first Docker grading run builds the `netlab-node` image (about 1-2 minutes); later runs take about 10 seconds.

## Tests
```bash
cd backend
.venv/Scripts/python -m pytest
```

## Layout
```
backend/
  app/main.py              API routes
  app/topology.py          topology schema (what students build)
  app/assignment.py        lab + check schema
  app/grader/validator.py  static checks (duplicate IPs, wrong subnet, bad next hop...)
  app/grader/simulator.py  packet-walk simulator: Send packet tool, diagnosis, no-Docker grading
  app/grader/docker_runner.py  deploys a topology as containers
  app/grader/checks.py     ping / tcp / route / interface / path checks
  app/grader/engine.py     grading pipeline + scoring
  labs/*.yaml              labs (add a file to add a lab)
  labs/solutions/          reference solutions (used by tests)
node-image/Dockerfile      Alpine node with iproute2, iptables, ping, traceroute, netcat
frontend/src/
  pages/                   Labs, Workspace, Submission, Instructor
  components/topology/     canvas (React Flow), device config panel
  components/workspace/    packet tool, checks list, submit dialog
```

## Adding a lab
Create `backend/labs/<id>.yaml` with `id`, `title`, `description` (markdown), `requirements`,
`starterTopology` and `checks`, then restart the backend. Put a reference solution in
`backend/labs/solutions/<id>.yaml` so the tests prove the lab is solvable.
