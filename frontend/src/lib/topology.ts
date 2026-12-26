// Topology helpers (immutable). Port lists mirror backend/app/net/model.py PORTS.
import YAML from 'yaml'
import type { Device, DeviceType, HostIp, Link, Position, RouterInterface, Topology } from './types'

export const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,19}$/

export const PORTS: Record<DeviceType, string[]> = {
  pc: ['FastEthernet0'],
  server: ['FastEthernet0'],
  router: ['GigabitEthernet0/0', 'GigabitEthernet0/1', 'GigabitEthernet0/2'],
  switch: [...Array.from({ length: 24 }, (_, i) => `FastEthernet0/${i + 1}`), 'GigabitEthernet0/1', 'GigabitEthernet0/2'],
}

export const TYPE_LABEL: Record<DeviceType, string> = { pc: 'PC', server: 'Server', router: 'Router (2911)', switch: 'Switch (2960)' }
const NAME_PREFIX: Record<DeviceType, string> = { pc: 'PC', server: 'Server', router: 'Router', switch: 'Switch' }

export const shortPort = (p: string) => p.replace('GigabitEthernet', 'Gi').replace('FastEthernet', 'Fa')

export const emptyTopology = (): Topology => ({ name: 'topology', devices: {}, links: [] })

export function newDevice(type: DeviceType, position?: Position): Device {
  const d: Device = { type, position }
  if (type === 'pc' || type === 'server') {
    d.host = { ip: { address: '', mask: '', gateway: '', dns: '', dhcp: false }, services: type === 'server' ? [{ proto: 'tcp', port: 80 }] : [] }
  }
  if (type === 'router') {
    d.router = {
      interfaces: Object.fromEntries(PORTS.router.map((p) => [p, { ip: '', mask: '', shutdown: true, description: '' }])),
      routes: [],
      acls: {},
      dhcpPools: {},
      dhcpExcluded: [],
    }
  }
  if (type === 'switch') {
    d.switch = { ports: Object.fromEntries(PORTS.switch.map((p) => [p, { shutdown: false, description: '' }])) }
  }
  return d
}

/** Fill defaults so the UI can rely on every field existing. */
export function normalize(raw: unknown): Topology {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Partial<Topology>
  const devices: Record<string, Device> = {}
  for (const [name, dev] of Object.entries(data.devices ?? {})) {
    const base = newDevice(dev.type, dev.position)
    if (base.host && dev.host) base.host = { ip: { ...base.host.ip, ...dev.host.ip }, services: dev.host.services ?? base.host.services }
    if (base.router && dev.router) {
      base.router = {
        interfaces: {
          ...base.router.interfaces,
          ...Object.fromEntries(
            Object.entries(dev.router.interfaces ?? {})
              .filter(([k]) => PORTS.router.includes(k))
              .map(([k, v]) => {
                const i = v as Partial<RouterInterface>
                return [k, { ip: i.ip ?? '', mask: i.mask ?? '', shutdown: i.shutdown ?? true, description: i.description ?? '', aclIn: i.aclIn ?? null, aclOut: i.aclOut ?? null, helper: i.helper ?? null }]
              }),
          ),
        },
        routes: dev.router.routes ?? [],
        acls: dev.router.acls ?? {},
        dhcpPools: dev.router.dhcpPools ?? {},
        dhcpExcluded: dev.router.dhcpExcluded ?? [],
      }
    }
    if (base.switch && dev.switch) {
      const saved = Object.entries(dev.switch.ports ?? {}).filter(([k]) => PORTS.switch.includes(k))
      base.switch = {
        ports: { ...base.switch.ports, ...Object.fromEntries(saved.map(([k, v]) => [k, { shutdown: v.shutdown ?? false, description: v.description ?? '' }])) },
      }
    }
    devices[name] = base
  }
  return { name: data.name ?? 'topology', devices, links: data.links ?? [] }
}

export const fromYaml = (text: string): Topology => normalize(YAML.parse(text))

/** Compact YAML for the export view: only non-default settings. */
export function toYaml(topo: Topology): string {
  const devices: Record<string, unknown> = {}
  for (const [name, d] of Object.entries(topo.devices)) {
    const out: Record<string, unknown> = { type: d.type }
    if (d.position) out.position = { x: Math.round(d.position.x), y: Math.round(d.position.y) }
    if (d.host) {
      const ip = Object.fromEntries(Object.entries(d.host.ip).filter(([, v]) => v))
      const host: Record<string, unknown> = {}
      if (Object.keys(ip).length) host.ip = ip
      if (d.host.services.length) host.services = d.host.services
      if (Object.keys(host).length) out.host = host
    }
    if (d.router) {
      const ifs = Object.fromEntries(
        Object.entries(d.router.interfaces)
          .filter(([, v]) => v.ip || !v.shutdown || v.aclIn || v.aclOut || v.helper || v.description)
          .map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '' && x !== null && x !== undefined))]),
      )
      const r: Record<string, unknown> = {}
      if (Object.keys(ifs).length) r.interfaces = ifs
      if (d.router.routes.length) r.routes = d.router.routes
      if (Object.keys(d.router.acls).length) r.acls = d.router.acls
      if (Object.keys(d.router.dhcpPools).length) r.dhcpPools = d.router.dhcpPools
      if (d.router.dhcpExcluded.length) r.dhcpExcluded = d.router.dhcpExcluded
      if (Object.keys(r).length) out.router = r
    }
    if (d.switch) {
      const def = newDevice('switch').switch!.ports['FastEthernet0/1']
      const ports = Object.fromEntries(
        Object.entries(d.switch.ports)
          .map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([f, x]) => x !== (def as Record<string, unknown>)[f]))])
          .filter(([, v]) => Object.keys(v as object).length),
      )
      const s: Record<string, unknown> = {}
      if (Object.keys(ports).length) s.ports = ports
      if (Object.keys(s).length) out.switch = s
    }
    devices[name] = out
  }
  const doc = new YAML.Document({ name: topo.name, devices, links: topo.links })
  YAML.visit(doc, {
    Pair(_, pair) {
      const key = YAML.isScalar(pair.key) ? String(pair.key.value) : ''
      if (['position', 'ip', 'a', 'b'].includes(key) && YAML.isMap(pair.value)) pair.value.flow = true
      if (['services', 'routes', 'links'].includes(key) && YAML.isSeq(pair.value))
        for (const item of pair.value.items) if (YAML.isMap(item)) item.flow = true
    },
  })
  return doc.toString({ flowCollectionPadding: true, lineWidth: 0 })
}

export function nextName(topo: Topology, type: DeviceType): string {
  const prefix = NAME_PREFIX[type]
  for (let i = 0; ; i++) if (!topo.devices[`${prefix}${i}`]) return `${prefix}${i}`
}

export function addDevice(topo: Topology, type: DeviceType, position: Position): [Topology, string] {
  const name = nextName(topo, type)
  return [{ ...topo, devices: { ...topo.devices, [name]: newDevice(type, position) } }, name]
}

export function removeDevice(topo: Topology, name: string): Topology {
  const devices = { ...topo.devices }
  delete devices[name]
  return { ...topo, devices, links: topo.links.filter((l) => l.a.device !== name && l.b.device !== name) }
}

export function renameDevice(topo: Topology, from: string, to: string): Topology {
  if (from === to) return topo
  if (!NAME_RE.test(to)) throw new Error('Names use letters, digits, - or _, start with a letter, max 20 chars.')
  if (topo.devices[to]) throw new Error(`'${to}' is already used.`)
  const devices = Object.fromEntries(Object.entries(topo.devices).map(([k, v]) => [k === from ? to : k, v]))
  const fix = (e: Link['a']) => (e.device === from ? { ...e, device: to } : e)
  return { ...topo, devices, links: topo.links.map((l) => ({ a: fix(l.a), b: fix(l.b) })) }
}

export function updateDevice(topo: Topology, name: string, patch: Partial<Device>): Topology {
  return { ...topo, devices: { ...topo.devices, [name]: { ...topo.devices[name], ...patch } } }
}

export const usedPorts = (topo: Topology, device: string): Set<string> =>
  new Set(topo.links.flatMap((l) => [l.a, l.b]).filter((e) => e.device === device).map((e) => e.port))

export const freePorts = (topo: Topology, device: string): string[] => {
  const used = usedPorts(topo, device)
  return PORTS[topo.devices[device].type].filter((p) => !used.has(p))
}

/** Ports for an automatic cable: switches use Gigabit ports towards routers and switches, Fast Ethernet towards PCs. */
export function autoPorts(topo: Topology, a: string, b: string): [string, string] {
  const pick = (device: string, other: string) => {
    const free = freePorts(topo, device)
    if (!free.length) throw new Error(`${device} has no free port left.`)
    const uplink = ['router', 'switch'].includes(topo.devices[other].type)
    if (topo.devices[device].type !== 'switch') return free[0]
    return free.find((p) => p.startsWith(uplink ? 'Gigabit' : 'Fast')) ?? free[0]
  }
  return [pick(a, b), pick(b, a)]
}

export function connect(topo: Topology, a: { device: string; port: string }, b: { device: string; port: string }): Topology {
  if (a.device === b.device) throw new Error('A device cannot be cabled to itself.')
  if (usedPorts(topo, a.device).has(a.port)) throw new Error(`${a.device} ${shortPort(a.port)} is already in use.`)
  if (usedPorts(topo, b.device).has(b.port)) throw new Error(`${b.device} ${shortPort(b.port)} is already in use.`)
  return { ...topo, links: [...topo.links, { a, b }] }
}

export const linkId = (l: Link) => `${l.a.device}|${l.a.port}|${l.b.device}|${l.b.port}`

export function removeLink(topo: Topology, id: string): Topology {
  return { ...topo, links: topo.links.filter((l) => linkId(l) !== id) }
}

export function peerOf(topo: Topology, device: string, port: string) {
  for (const l of topo.links) {
    if (l.a.device === device && l.a.port === port) return l.b
    if (l.b.device === device && l.b.port === port) return l.a
  }
  return null
}

/** Port enabled? (router interfaces start shut down; switch ports and NICs start up) */
export function adminUp(topo: Topology, device: string, port: string): boolean {
  const d = topo.devices[device]
  if (!d) return false
  if (d.type === 'router') return !(d.router?.interfaces[port]?.shutdown ?? true)
  if (d.type === 'switch') return !(d.switch?.ports[port]?.shutdown ?? false)
  return true
}

export const linkUp = (topo: Topology, l: Link) => adminUp(topo, l.a.device, l.a.port) && adminUp(topo, l.b.device, l.b.port)

/** Addresses shown under a device on the canvas. */
export function deviceAddresses(d: Device, lease?: HostIp): string[] {
  if (d.host) {
    const ip = d.host.ip.dhcp ? lease : d.host.ip
    return ip?.address ? [`${ip.address}${maskSuffix(ip.mask)}`] : []
  }
  if (d.router)
    return Object.entries(d.router.interfaces)
      .filter(([, i]) => i.ip)
      .map(([k, i]) => `${shortPort(k)} ${i.ip}${maskSuffix(i.mask)}`)
  return []
}

export function maskSuffix(mask: string): string {
  const parts = mask.split('.').map(Number)
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return ''
  const bits = parts.map((p) => p.toString(2).padStart(8, '0')).join('')
  return /^1*0*$/.test(bits) ? `/${bits.indexOf('0') === -1 ? 32 : bits.indexOf('0')}` : ''
}

/** Canvas highlight for a list of devices a packet visited (switches included). */
export function buildHighlight(topo: Topology, path: string[], ok: boolean) {
  const edges: string[] = []
  for (let i = 0; i + 1 < path.length; i++) {
    const link = topo.links.find(
      (l) => (l.a.device === path[i] && l.b.device === path[i + 1]) || (l.b.device === path[i] && l.a.device === path[i + 1]),
    )
    if (link) edges.push(linkId(link))
  }
  return { nodes: [...new Set(path)], edges, failNode: ok ? null : (path[path.length - 1] ?? null), ok }
}

export function bootBanner(_name: string, type: DeviceType): string {
  if (type === 'router')
    return `System Bootstrap, Version 15.1(4)M4, RELEASE SOFTWARE (fc1)
Cisco CISCO2911/K9 (revision 1.0) with 491520K/32768K bytes of memory.
3 Gigabit Ethernet interfaces
NETLAB simulated IOS: type ? for help, 'enable' to start.

Press RETURN to get started!
`
  if (type === 'switch')
    return `Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.0(2)SE4
24 FastEthernet interfaces, 2 Gigabit Ethernet interfaces
NETLAB simulated IOS: type ? for help, 'enable' to start.

Press RETURN to get started!
`
  return `Packet Tracer PC Command Line 1.0 (NETLAB)
Type 'help' for the list of commands.
`
}

export const initialPrompt = (name: string, type: DeviceType) => (type === 'pc' || type === 'server' ? 'C:\\>' : `${name}>`)
