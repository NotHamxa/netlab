// Mirrors backend/app/topology.py and backend/app/assignment.py (camelCase JSON).

export type Position = { x: number; y: number }

export type Interface = { network: string; ip?: string | null }
export type Route = { to: string; via: string }
export type Chain = 'INPUT' | 'FORWARD' | 'OUTPUT'
export type Action = 'ACCEPT' | 'DROP' | 'REJECT'
export type Proto = 'all' | 'tcp' | 'udp' | 'icmp'
export type FirewallRule = {
  chain: Chain
  action: Action
  proto: Proto
  src?: string | null
  dst?: string | null
  dport?: number | null
}
export type Service = { proto: 'tcp'; port: number }

export type DeviceKind = 'host' | 'router'
export type Device = {
  kind: DeviceKind
  position?: Position
  interfaces: Interface[]
  routes: Route[]
  firewall: FirewallRule[]
  services: Service[]
}

export type NetworkKind = 'switch' | 'link'
export type Network = {
  kind: NetworkKind
  subnet?: string | null
  description?: string | null
  position?: Position
}

export type Topology = {
  name: string
  networks: Record<string, Network>
  nodes: Record<string, Device>
}

export type Issue = { level: 'error' | 'warning'; code: string; message: string; path: string }

export type CheckType = 'ping' | 'tcp' | 'route' | 'interface' | 'path'
export type CheckDef = {
  id: string
  type: CheckType
  title: string
  points: number
  hint?: string | null
  from?: string
  to?: string
  port?: number
  expect?: 'success' | 'fail'
  node?: string
  network?: string
  destination?: string
  via?: string | null
  through?: string[]
}

export type Difficulty = 'easy' | 'medium' | 'hard'
export type LabSummary = {
  id: string
  title: string
  summary: string
  difficulty: Difficulty
  points: number
  checkCount: number
}
export type Lab = LabSummary & {
  description: string
  requirements: { nodes: Record<string, DeviceKind>; maxNodes?: number | null }
  starterTopology: string
  checks: CheckDef[]
}

export type CheckResult = {
  id: string
  title: string
  type: CheckType
  points: number
  earned: number
  passed: boolean
  message: string
  hint: string | null
  diagnosis: string | null
  output: string
  path: string[]
}

export type GradeStatus = 'queued' | 'running' | 'done' | 'invalid' | 'error'
export type Report = {
  mode: 'simulate' | 'docker'
  status: GradeStatus
  score: number
  maxScore: number
  issues: Issue[]
  checks: CheckResult[]
  logs: string[]
  durationMs: number
}

export type SubmissionSummary = {
  id: number
  labId: string
  studentName: string
  rollNumber: string
  mode: 'simulate' | 'docker'
  status: GradeStatus
  score: number
  maxScore: number
  createdAt: string
  finishedAt: string | null
}
export type Submission = SubmissionSummary & { topology: Topology; report: Partial<Report> }

export type TraceResult = {
  destination: string
  ok: boolean
  forward: string[]
  reply: string[]
  reason: string
}

export type Health = { status: string; docker: boolean; dockerError: string | null; labs: number }
