// Pure helpers that edit a Topology immutably. The canvas, config panel and YAML view all go through these.
import YAML from 'yaml'
import type { Device, DeviceKind, Network, Position, Topology } from './types'

export const DEVICE_PREFIX = 'dev:'
export const NET_PREFIX = 'net:'
export const NAME_RE = /^[a-z][a-z0-9_-]{0,14}$/

export type CanvasKind = DeviceKind | 'switch'

export const emptyTopology = (): Topology => ({ name: 'topology', networks: {}, nodes: {} })

export function normalize(raw: unknown): Topology {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Partial<Topology>
  const nodes: Record<string, Device> = {}
  for (const [name, node] of Object.entries(data.nodes ?? {})) {
    const n = (node ?? {}) as Partial<Device>
    nodes[name] = {
      kind: n.kind ?? 'host',
      position: n.position,
      interfaces: n.interfaces ?? [],
      routes: n.routes ?? [],
      firewall: n.firewall ?? [],
      services: n.services ?? [],
    }
  }
  const networks: Record<string, Network> = {}
  for (const [name, net] of Object.entries(data.networks ?? {})) {
    const n = (net ?? {}) as Partial<Network>
    networks[name] = { ...n, kind: n.kind ?? 'switch' }
  }
  return { name: data.name ?? 'topology', networks, nodes }
}

export function fromYaml(text: string): Topology {
  return normalize(YAML.parse(text))
}

/** What the backend expects: no empty strings, no empty optional lists. */
export function toPayload(topo: Topology): Topology {
  const blank = (v?: string | null) => (v && v.trim() ? v.trim() : null)
  const nodes: Record<string, Device> = {}
  for (const [name, n] of Object.entries(topo.nodes)) {
    nodes[name] = {
      kind: n.kind,
      ...(n.position ? { position: roundPos(n.position) } : {}),
      interfaces: n.interfaces.map((i) => ({ network: i.network, ip: blank(i.ip) })),
      routes: n.routes.filter((r) => r.to.trim() && r.via.trim()).map((r) => ({ to: r.to.trim(), via: r.via.trim() })),
      firewall: n.firewall.map((r) => ({
        chain: r.chain,
        action: r.action,
        proto: r.proto,
        src: blank(r.src),
        dst: blank(r.dst),
        dport: r.dport && r.dport > 0 ? r.dport : null,
      })),
      services: n.services,
    }
  }
  const networks: Record<string, Network> = {}
  for (const [name, n] of Object.entries(topo.networks)) {
    networks[name] = {
      kind: n.kind,
      subnet: blank(n.subnet),
      ...(n.description ? { description: n.description } : {}),
      ...(n.position ? { position: roundPos(n.position) } : {}),
    }
  }
  return { name: topo.name, networks, nodes }
}

/** Compact YAML for the YAML tab: drops nulls and empty lists. */
export function toYaml(topo: Topology): string {
  const clean = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(clean)
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(value)) {
        if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) continue
        out[k] = clean(v)
      }
      return out
    }
    return value
  }
  const doc = new YAML.Document(clean(toPayload(topo)))
  const inline = new Set(['position', 'interfaces', 'routes', 'firewall', 'services'])
  YAML.visit(doc, {
    Pair(_, pair) {
      const key = YAML.isScalar(pair.key) ? String(pair.key.value) : ''
      if (!inline.has(key)) return
      if (YAML.isMap(pair.value)) pair.value.flow = true
      if (YAML.isSeq(pair.value)) for (const item of pair.value.items) if (YAML.isMap(item)) item.flow = true
    },
  })
  // a network with only kind/subnet/position also fits on one line
  YAML.visit(doc, {
    Pair(_, pair) {
      const key = YAML.isScalar(pair.key) ? String(pair.key.value) : ''
      if (key === 'networks' && YAML.isMap(pair.value)) for (const net of pair.value.items) if (YAML.isMap(net.value)) net.value.flow = true
    },
  })
  return doc.toString({ flowCollectionPadding: true, lineWidth: 0 })
}

const roundPos = (p: Position): Position => ({ x: Math.round(p.x), y: Math.round(p.y) })

export function nextName(topo: Topology, prefix: string): string {
  const taken = new Set([...Object.keys(topo.nodes), ...Object.keys(topo.networks)])
  for (let i = 1; ; i++) if (!taken.has(`${prefix}${i}`)) return `${prefix}${i}`
}

export function addItem(topo: Topology, kind: CanvasKind, position: Position): [Topology, string] {
  if (kind === 'switch') {
    const name = nextName(topo, 'lan')
    return [{ ...topo, networks: { ...topo.networks, [name]: { kind: 'switch', subnet: null, position } } }, NET_PREFIX + name]
  }
  const name = nextName(topo, kind === 'router' ? 'r' : 'h')
  const device: Device = { kind, position, interfaces: [], routes: [], firewall: [], services: [] }
  return [{ ...topo, nodes: { ...topo.nodes, [name]: device } }, DEVICE_PREFIX + name]
}

export const parseId = (id: string): { type: 'device' | 'network'; name: string } =>
  id.startsWith(NET_PREFIX) ? { type: 'network', name: id.slice(NET_PREFIX.length) } : { type: 'device', name: id.slice(DEVICE_PREFIX.length) }

/** Cable two canvas items together. Returns the new topology or throws a readable error. */
export function connect(topo: Topology, a: string, b: string): Topology {
  const A = parseId(a)
  const B = parseId(b)
  if (a === b) throw new Error('Pick two different devices.')
  if (A.type === 'network' && B.type === 'network') {
    throw new Error('Switch-to-switch cables are not supported yet. Put a router between the LANs.')
  }
  if (A.type === 'device' && B.type === 'device') {
    const shared = topo.nodes[A.name].interfaces.find((i) =>
      topo.networks[i.network]?.kind === 'link' && topo.nodes[B.name].interfaces.some((j) => j.network === i.network),
    )
    if (shared) throw new Error(`${A.name} and ${B.name} are already cabled.`)
    const link = nextName(topo, 'link')
    return {
      ...topo,
      networks: { ...topo.networks, [link]: { kind: 'link', subnet: null } },
      nodes: {
        ...topo.nodes,
        [A.name]: withInterface(topo.nodes[A.name], link),
        [B.name]: withInterface(topo.nodes[B.name], link),
      },
    }
  }
  const device = A.type === 'device' ? A.name : B.name
  const network = A.type === 'network' ? A.name : B.name
  if (topo.nodes[device].interfaces.some((i) => i.network === network)) {
    throw new Error(`${device} is already connected to ${network}.`)
  }
  return { ...topo, nodes: { ...topo.nodes, [device]: withInterface(topo.nodes[device], network) } }
}

const withInterface = (d: Device, network: string): Device => ({ ...d, interfaces: [...d.interfaces, { network, ip: null }] })

export function disconnect(topo: Topology, device: string, network: string): Topology {
  if (topo.networks[network]?.kind === 'link') return removeNetwork(topo, network)
  const d = topo.nodes[device]
  return { ...topo, nodes: { ...topo.nodes, [device]: { ...d, interfaces: d.interfaces.filter((i) => i.network !== network) } } }
}

export function removeNetwork(topo: Topology, network: string): Topology {
  const networks = { ...topo.networks }
  delete networks[network]
  const nodes = Object.fromEntries(
    Object.entries(topo.nodes).map(([n, d]) => [n, { ...d, interfaces: d.interfaces.filter((i) => i.network !== network) }]),
  )
  return { ...topo, networks, nodes }
}

export function removeDevice(topo: Topology, device: string): Topology {
  let next = topo
  for (const iface of topo.nodes[device]?.interfaces ?? []) {
    if (topo.networks[iface.network]?.kind === 'link') next = removeNetwork(next, iface.network)
  }
  const nodes = { ...next.nodes }
  delete nodes[device]
  return { ...next, nodes }
}

export function renameDevice(topo: Topology, from: string, to: string): Topology {
  if (from === to) return topo
  if (!NAME_RE.test(to)) throw new Error('Names use lowercase letters, digits, - or _, start with a letter, max 15 chars.')
  if (topo.nodes[to] || topo.networks[to]) throw new Error(`'${to}' is already used.`)
  const nodes = Object.fromEntries(Object.entries(topo.nodes).map(([n, d]) => [n === from ? to : n, d]))
  return { ...topo, nodes }
}

export function renameNetwork(topo: Topology, from: string, to: string): Topology {
  if (from === to) return topo
  if (!NAME_RE.test(to)) throw new Error('Names use lowercase letters, digits, - or _, start with a letter, max 15 chars.')
  if (topo.nodes[to] || topo.networks[to]) throw new Error(`'${to}' is already used.`)
  const networks = Object.fromEntries(Object.entries(topo.networks).map(([n, d]) => [n === from ? to : n, d]))
  const nodes = Object.fromEntries(
    Object.entries(topo.nodes).map(([n, d]) => [
      n,
      { ...d, interfaces: d.interfaces.map((i) => (i.network === from ? { ...i, network: to } : i)) },
    ]),
  )
  return { ...topo, networks, nodes }
}

export function updateDevice(topo: Topology, name: string, patch: Partial<Device>): Topology {
  return { ...topo, nodes: { ...topo.nodes, [name]: { ...topo.nodes[name], ...patch } } }
}

export function updateNetwork(topo: Topology, name: string, patch: Partial<Network>): Topology {
  return { ...topo, networks: { ...topo.networks, [name]: { ...topo.networks[name], ...patch } } }
}

/** Devices attached to a network, with their IP on it. */
export function attached(topo: Topology, network: string): { device: string; ip?: string | null }[] {
  return Object.entries(topo.nodes).flatMap(([device, d]) =>
    d.interfaces.filter((i) => i.network === network).map((i) => ({ device, ip: i.ip })),
  )
}

/** Canvas edge ids that a packet path (list of device names) runs over. */
export function pathEdges(topo: Topology, hops: string[]): string[] {
  const ids: string[] = []
  for (let k = 0; k + 1 < hops.length; k++) {
    const a = topo.nodes[hops[k]]
    const b = topo.nodes[hops[k + 1]]
    if (!a || !b) continue
    const shared = a.interfaces.find((i) => b.interfaces.some((j) => j.network === i.network))
    if (!shared) continue
    if (topo.networks[shared.network]?.kind === 'link') ids.push(`link:${shared.network}`)
    else ids.push(`cable:${hops[k]}:${shared.network}`, `cable:${hops[k + 1]}:${shared.network}`)
  }
  return ids
}

/** Decoration for the canvas: which devices/cables a packet used, and where it died. */
export function buildHighlight(topo: Topology, forward: string[], ok: boolean, reply: string[] = []) {
  const last = reply.length ? reply[reply.length - 1] : forward[forward.length - 1]
  return {
    nodes: [...new Set([...forward, ...reply])],
    edges: [...new Set([...pathEdges(topo, forward), ...pathEdges(topo, reply)])],
    failNode: ok ? null : last ?? null,
    ok,
  }
}
