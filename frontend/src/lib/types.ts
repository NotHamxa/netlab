// Mirrors backend/app/net/model.py and backend/app/assignment.py (camelCase JSON).

export type Position = { x: number; y: number }
export type DeviceType = 'pc' | 'server' | 'router' | 'switch'

export type HostIp = { address: string; mask: string; gateway: string; dns: string; dhcp: boolean }
export type Leases = Record<string, HostIp>
export type Service = { proto: 'tcp'; port: number }
export type HostConfig = { ip: HostIp; services: Service[] }

export type RouterInterface = {
  ip: string
  mask: string
  shutdown: boolean
  description: string
  aclIn?: string | null
  aclOut?: string | null
  vlan?: number | null
  helper?: string | null
  ospfCost?: number | null
}
export type StaticRoute = { network: string; mask: string; nextHop: string }
export type PortMatch = { op: 'eq' | 'neq' | 'gt' | 'lt' | 'range'; port: number; port2?: number | null }
export type AclEntry = {
  seq: number
  action: 'permit' | 'deny'
  proto: 'ip' | 'icmp' | 'tcp' | 'udp'
  src: string
  srcWildcard: string
  srcPort?: PortMatch | null
  dst: string
  dstWildcard: string
  dstPort?: PortMatch | null
  established?: boolean
  icmpType?: 'echo' | 'echo-reply' | null
}
export type Acl = { kind: 'standard' | 'extended'; entries: AclEntry[] }
export type DhcpPool = { network: string; mask: string; defaultRouter: string; dns: string }
export type Ospf = {
  processId: number
  routerId: string
  networks: { network: string; wildcard: string; area: number }[]
  passive: string[]
  defaultOriginate: boolean
}
export type RouterConfig = {
  interfaces: Record<string, RouterInterface>
  routes: StaticRoute[]
  acls: Record<string, Acl>
  dhcpPools: Record<string, DhcpPool>
  dhcpExcluded: { start: string; end: string }[]
  ospf?: Ospf | null
}

export type SwitchPort = {
  mode: 'access' | 'trunk'
  accessVlan: number
  nativeVlan: number
  allowedVlans: string
  shutdown: boolean
  description: string
}
export type SwitchConfig = { vlans: Record<string, string>; ports: Record<string, SwitchPort> }

export type Device = {
  type: DeviceType
  position?: Position
  host?: HostConfig
  router?: RouterConfig
  switch?: SwitchConfig
}
export type LinkEnd = { device: string; port: string }
export type Link = { a: LinkEnd; b: LinkEnd }
export type Topology = { name: string; devices: Record<string, Device>; links: Link[] }

export type Issue = { level: 'error' | 'warning'; code: string; message: string; path: string }

export type CheckType = 'ping' | 'tcp' | 'route' | 'interface' | 'path' | 'vlan' | 'acl'
export type CheckDef = {
  id: string
  type: CheckType
  title: string
  points: number
  hint?: string | null
  from?: string
  to?: string
  port?: string | number
  expect?: 'success' | 'fail'
  device?: string
  destination?: string
  via?: string | null
  through?: string[]
  ip?: string | null
  subnet?: string | null
  method?: 'static' | 'dhcp' | null
  protocol?: 'static' | 'ospf' | null
  vlan?: number | null
  mode?: 'access' | 'trunk' | null
  direction?: 'in' | 'out'
  kind?: 'standard' | 'extended' | null
}

export type Difficulty = 'easy' | 'medium' | 'hard'
export type LabSummary = { id: string; title: string; summary: string; difficulty: Difficulty; points: number; checkCount: number }
export type Lab = LabSummary & {
  description: string
  requirements: { devices: Record<string, DeviceType>; maxDevices?: number | null }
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

export type ConsoleState = Record<string, unknown>
export type ConsoleResponse = {
  output: string
  prompt: string
  state: ConsoleState
  topology: Topology | null
  renamed: string | null
}

export type SimEvent = {
  id: number
  time: number
  flow: number
  fromDevice: string
  fromPort: string
  toDevice: string
  toPort: string
  kind: 'ARP' | 'ICMP' | 'TCP' | 'UDP'
  summary: string
  layers: Record<string, Record<string, unknown> | undefined>
  result: string
  status: 'ok' | 'dropped'
}
export type PduResult = {
  ok: boolean
  status: string
  destination: string
  reason: string
  from: string | null
  path: string[]
  events: SimEvent[]
}

export type Health = { status: string; docker: boolean; dockerError: string | null; labs: number }
