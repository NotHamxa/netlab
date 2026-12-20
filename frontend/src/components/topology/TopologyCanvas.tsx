import {
  Background,
  ConnectionMode,
  Controls,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  type Edge,
  type Node,
  type NodeChangeset,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as RMouseEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  PORTS,
  TYPE_LABEL,
  addDevice,
  adminUp,
  autoPorts,
  connect,
  deviceAddresses,
  linkId,
  maskSuffix,
  peerOf,
  removeDevice,
  removeLink,
  shortPort,
  usedPorts,
} from '@/lib/topology'
import type { DeviceType, Issue, Leases, SimEvent, Topology } from '@/lib/types'
import { cn } from '@/lib/utils'
import { edgeTypes, nodeTypes, type CableEdgeType, type ItemStatus } from './canvas-items'

export type Highlight = { edges: string[]; nodes: string[]; failNode?: string | null; ok: boolean }

/** What a click on the workspace does. Chosen in the toolbar and the device bar. */
export type Tool =
  | { kind: 'select' }
  | { kind: 'delete' }
  | { kind: 'packet' }
  | { kind: 'cable'; auto: boolean }
  | { kind: 'place'; type: DeviceType }
export const SELECT: Tool = { kind: 'select' }

type Props = {
  topology: Topology
  onChange?: (topology: Topology) => void // omit for read-only
  tool?: Tool
  onTool?: (tool: Tool) => void
  labels?: boolean
  leases?: Leases
  onOpenDevice?: (name: string) => void
  onPacket?: (from: string, to: string) => void
  onBackgroundClick?: () => void
  highlight?: Highlight | null
  activeEvent?: SimEvent | null
  issues?: Issue[]
  className?: string
  children?: ReactNode
}

type Pick = { device: string; port?: string }
type PortMenu = { device: string; x: number; y: number }

const FIT_EDIT = { padding: { top: '40px', bottom: '40px', x: '60px' }, maxZoom: 1.1 } as const
const FIT_VIEW = { padding: { top: '24px', bottom: '24px', x: '24px' }, maxZoom: 1.1 } as const
// normal while a network is being built: no need to flag every new device for these
const QUIET = new Set(['not-connected', 'no-ip'])

// shared defaults: a new {} or [] on every render would restart the effects below forever
const NO_LEASES: Leases = {}
const NO_ISSUES: Issue[] = []

const issuesOf = (issues: Issue[], name: string) => issues.filter((i) => i.path === `devices.${name}` && !QUIET.has(i.code))

function Canvas({
  topology, onChange, tool = SELECT, onTool, labels = true, leases = NO_LEASES, onOpenDevice, onPacket, onBackgroundClick, highlight, activeEvent,
  issues = NO_ISSUES, className, children,
}: Props) {
  const readOnly = !onChange
  const flow = useReactFlow()
  const wrapper = useRef<HTMLDivElement>(null)
  const [nodes, setNodes] = useState<Node[]>([])
  const [first, setFirst] = useState<Pick | null>(null)
  const [menu, setMenu] = useState<PortMenu | null>(null)
  const [mouse, setMouse] = useState<{ x: number; y: number } | null>(null)
  const [hover, setHover] = useState<{ device: string; x: number; y: number } | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const [selectedNode, setSelectedNode] = useState<string | null>(null)

  const initialized = useNodesInitialized()
  const fitted = useRef(false)
  useEffect(() => {
    if (initialized && !fitted.current && nodes.length) {
      fitted.current = true
      setTimeout(() => flow.fitView(readOnly ? FIT_VIEW : FIT_EDIT), 30)
    }
  }, [initialized, nodes.length, flow, readOnly])

  // switching tools drops a half finished cable or packet
  useEffect(() => {
    setFirst(null)
    setMenu(null)
    setHover(null)
  }, [tool])

  // nodes follow the topology; keep measured sizes from the previous render
  useEffect(() => {
    const localDrop = activeEvent && activeEvent.fromDevice === activeEvent.toDevice ? activeEvent.toDevice : null
    const status = (name: string): ItemStatus =>
      first?.device === name ? 'pick'
        : localDrop === name || highlight?.failNode === name ? 'fail'
          : activeEvent && activeEvent.toDevice === name ? 'packet'
            : highlight?.nodes.includes(name) ? 'path' : null
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]))
      return Object.entries(topology.devices).map(([name, d], i) => {
        const found = issuesOf(issues, name)
        const issue = found.some((x) => x.level === 'error') ? 'error' : found.length ? 'warning' : null
        return {
          ...prevById.get(name),
          id: name,
          type: 'device',
          position: d.position ?? prevById.get(name)?.position ?? { x: 80 + (i % 5) * 200, y: 60 + Math.floor(i / 5) * 180 },
          selected: selectedNode === name,
          data: { name, type: d.type, addresses: labels ? deviceAddresses(d, leases[name]) : [], status: status(name), issue },
        }
      })
    })
  }, [topology, highlight, issues, first, activeEvent, selectedNode, labels, leases])

  const edges = useMemo<CableEdgeType[]>(() => {
    const ev = activeEvent && activeEvent.fromDevice !== activeEvent.toDevice ? activeEvent : null
    return topology.links.map((l) => {
      const id = linkId(l)
      let packet = null
      if (ev) {
        const forward = l.a.device === ev.fromDevice && l.a.port === ev.fromPort && l.b.device === ev.toDevice && l.b.port === ev.toPort
        const reverse = l.b.device === ev.fromDevice && l.b.port === ev.fromPort && l.a.device === ev.toDevice && l.a.port === ev.toPort
        if (forward || reverse) packet = { key: `${ev.id}`, kind: ev.kind, reverse, dropped: ev.status === 'dropped' }
      }
      return {
        id,
        type: 'cable',
        source: l.a.device,
        target: l.b.device,
        selected: selectedEdge === id,
        data: {
          aPort: l.a.port,
          bPort: l.b.port,
          aUp: adminUp(topology, l.a.device, l.a.port),
          bUp: adminUp(topology, l.b.device, l.b.port),
          labels,
          state: highlight?.edges.includes(id) ? 'ok' : null,
          packet,
        },
      }
    })
  }, [topology, highlight, activeEvent, labels, selectedEdge])

  const onNodesChange = useCallback((changes: NodeChangeset<Node>) => {
    for (const change of changes.toArray()) if (change.type === 'select' || change.type === 'remove') changes.remove(change)
    setNodes((ns) => changes.applyTo(ns))
  }, [])

  const local = (event: { clientX: number; clientY: number }) => {
    const box = wrapper.current?.getBoundingClientRect()
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) }
  }

  const cable = (a: { device: string; port: string }, b: { device: string; port: string }) => {
    try {
      onChange?.(connect(topology, a, b))
    } catch (e) {
      toast.error((e as Error).message)
    }
    setFirst(null)
  }

  const onNodeClick = (event: RMouseEvent, node: Node) => {
    clearTimeout(hoverTimer.current)
    setHover(null)
    if (!readOnly && tool.kind === 'delete') return onChange(removeDevice(topology, node.id))
    if (!readOnly && tool.kind === 'cable') {
      if (!tool.auto) return setMenu({ device: node.id, ...local(event) })
      if (!first) return setFirst({ device: node.id })
      if (first.device === node.id) return setFirst(null)
      try {
        const [a, b] = autoPorts(topology, first.device, node.id)
        cable({ device: first.device, port: a }, { device: node.id, port: b })
      } catch (e) {
        toast.error((e as Error).message)
        setFirst(null)
      }
      return
    }
    if (tool.kind === 'packet') {
      if (topology.devices[node.id].type === 'switch') return void toast.info('Pick a PC, server or router. A switch has no IP address.')
      if (!first) return setFirst({ device: node.id })
      if (first.device !== node.id) onPacket?.(first.device, node.id)
      return setFirst(null)
    }
    setSelectedEdge(null)
    setSelectedNode(node.id)
    onOpenDevice?.(node.id)
  }

  const pickPort = (device: string, port: string) => {
    setMenu(null)
    if (first?.port && first.device !== device) cable({ device: first.device, port: first.port }, { device, port })
    else setFirst({ device, port })
  }

  const add = (type: DeviceType, at: { clientX: number; clientY: number }) => {
    if (!onChange) return
    const p = flow.screenToFlowPosition({ x: at.clientX, y: at.clientY })
    onChange(addDevice(topology, type, { x: Math.round(p.x - 48), y: Math.round(p.y - 26) })[0])
    fitted.current = true // keep the view where the student put the first device
  }

  const onPaneClick = (event: RMouseEvent) => {
    setMenu(null)
    setSelectedEdge(null)
    setSelectedNode(null)
    if (tool.kind === 'place') {
      add(tool.type, event)
      if (!event.ctrlKey && !event.metaKey) onTool?.(SELECT)
      return
    }
    setFirst(null)
    onBackgroundClick?.()
  }

  const onNodeDragStop = (_: unknown, __: Node, dragged: Node[]) => {
    if (!onChange) return
    let next = topology
    for (const n of dragged) {
      const d = next.devices[n.id]
      const position = { x: Math.round(n.position.x), y: Math.round(n.position.y) }
      if (d && (d.position?.x !== position.x || d.position?.y !== position.y))
        next = { ...next, devices: { ...next.devices, [n.id]: { ...d, position } } }
    }
    onChange(next)
  }

  const onDelete = ({ nodes: gone, edges: cut }: { nodes: Node[]; edges: Edge[] }) => {
    if (!onChange) return
    let next = topology
    for (const n of gone) next = removeDevice(next, n.id)
    for (const e of cut) next = removeLink(next, e.id)
    setSelectedEdge(null)
    setSelectedNode(null)
    onChange(next)
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    const type = event.dataTransfer.getData('application/netlab') as DeviceType
    if (!type) return
    add(type, event)
    onTool?.(SELECT)
  }

  const hint = readOnly ? null
    : tool.kind === 'cable'
      ? first ? `Now click the device to connect ${first.device}${first.port ? ` ${shortPort(first.port)}` : ''} to` : 'Click the first device'
      : tool.kind === 'packet'
        ? first ? `Now click the destination of the packet from ${first.device}` : 'Click the device that sends the packet'
        : tool.kind === 'delete' ? 'Click a device or cable to delete it'
          : tool.kind === 'place' ? `Click in the workspace to place the ${TYPE_LABEL[tool.type].split(' ')[0]}` : null

  // dashed line from the first device to the mouse while cabling or choosing a packet's destination
  const from = first && mouse ? nodes.find((n) => n.id === first.device) : null
  const start = from ? flow.flowToScreenPosition({ x: from.position.x + (from.measured?.width ?? 96) / 2, y: from.position.y + 26 }) : null
  const origin = start ? local({ clientX: start.x, clientY: start.y }) : null

  return (
    <div
      ref={wrapper}
      className={cn(
        'relative h-full w-full',
        ['cable', 'packet', 'place'].includes(tool.kind) && '[&_.react-flow__pane]:cursor-crosshair! [&_.react-flow__node]:cursor-crosshair!',
        tool.kind === 'delete' && '[&_.react-flow__pane]:cursor-not-allowed! [&_.react-flow__node]:cursor-pointer! [&_.react-flow__node:hover]:opacity-50',
        className,
      )}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }}
      onDrop={onDrop}
      onMouseMove={(e) => first && setMouse(local(e))}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={onNodeClick}
        onNodeMouseEnter={(event, node) => {
          const at = local(event)
          clearTimeout(hoverTimer.current)
          if (tool.kind === 'select') hoverTimer.current = setTimeout(() => setHover({ device: node.id, ...at }), 450)
        }}
        onNodeMouseLeave={() => {
          clearTimeout(hoverTimer.current)
          setHover(null)
        }}
        onNodeDragStart={() => {
          clearTimeout(hoverTimer.current)
          setHover(null)
        }}
        onEdgeClick={(_, e) => {
          if (!readOnly && tool.kind === 'delete') return onChange(removeLink(topology, e.id))
          setSelectedNode(null)
          setSelectedEdge(e.id)
        }}
        onPaneClick={onPaneClick}
        onNodeDragStop={onNodeDragStop}
        onDelete={onDelete}
        connectionMode={ConnectionMode.Loose}
        nodesDraggable={!readOnly && tool.kind === 'select'}
        nodesConnectable={false}
        deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
        minZoom={0.2}
        proOptions={{ hideAttribution: true }}
        forceColorMode="light"
      >
        <Background gap={24} size={1} color="#d5dde7" />
        <Controls showInteractive={false} fitViewOptions={readOnly ? FIT_VIEW : FIT_EDIT} />
        {hint && (
          <Panel position="top-center">
            <div className="flex items-center gap-2 rounded-md bg-slate-800 py-1 pr-1 pl-3 text-xs font-medium text-white shadow-md">
              {hint}
              <button onClick={() => onTool?.(SELECT)} className="rounded bg-white/15 px-2 py-0.5 hover:bg-white/25">
                Done (Esc)
              </button>
            </div>
          </Panel>
        )}
      </ReactFlow>

      {origin && mouse && (
        <svg className="pointer-events-none absolute inset-0 size-full">
          <line x1={origin.x} y1={origin.y} x2={mouse.x} y2={mouse.y} stroke={tool.kind === 'packet' ? '#7c3aed' : '#0f172a'} strokeWidth={1.8} strokeDasharray="6 5" />
        </svg>
      )}
      {hover && topology.devices[hover.device] && !menu && (
        <DeviceCard topology={topology} leases={leases} issues={issues} device={hover.device} x={hover.x} y={hover.y} box={wrapper.current} />
      )}
      {menu && (
        <PortPicker topology={topology} device={menu.device} x={menu.x} y={menu.y} box={wrapper.current} onPick={(p) => pickPort(menu.device, p)} onClose={() => setMenu(null)} />
      )}
      {children}
    </div>
  )
}

/** Hover card: the device's ports at a glance, and what looks wrong. */
function DeviceCard({ topology, leases, issues, device, x, y, box }: {
  topology: Topology
  leases: Leases
  issues: Issue[]
  device: string
  x: number
  y: number
  box: HTMLElement | null
}) {
  const d = topology.devices[device]
  const names = d.router ? Object.keys(d.router.interfaces).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : PORTS[d.type]
  const rows = names.flatMap((port) => {
    const phys = port.split('.')[0]
    const peer = peerOf(topology, device, phys)
    if (d.switch && !peer) return []
    const up = !!peer && adminUp(topology, device, phys) && adminUp(topology, peer.device, peer.port) && !(d.router?.interfaces[port]?.shutdown ?? false)
    const ip = d.router ? d.router.interfaces[port] : d.host?.ip.dhcp ? leases[device] : d.host?.ip
    const sp = d.switch?.ports[port]
    const detail = sp ? (sp.mode === 'trunk' ? 'trunk' : `VLAN ${sp.accessVlan}`) : null
    const address = ip && ('address' in ip ? ip.address : ip.ip)
    return [{ port, up, text: detail ?? (address ? `${address}${maskSuffix(ip!.mask)}` : 'no IP'), peer: peer?.device ?? '' }]
  })
  const found = issuesOf(issues, device)
  const flip = box && x > box.clientWidth - 300
  return (
    <div
      className="pointer-events-none absolute z-30 w-72 rounded-md border border-slate-300 bg-white p-2.5 text-xs shadow-lg"
      style={{ left: flip ? x - 300 : x + 16, top: Math.max(8, Math.min(y + 12, (box?.clientHeight ?? 400) - 60 - rows.length * 18 - found.length * 34)) }}
    >
      <div className="mb-1 font-semibold">
        {device} <span className="font-normal text-muted-foreground">{TYPE_LABEL[d.type]}</span>
      </div>
      {rows.length === 0 && <div className="text-muted-foreground">No cables connected.</div>}
      <table className="w-full">
        <tbody>
          {rows.map((r) => (
            <tr key={r.port}>
              <td className="pr-2 font-mono">{shortPort(r.port)}</td>
              <td className={cn('pr-2 font-medium', r.up ? 'text-emerald-600' : 'text-red-600')}>{r.up ? 'Up' : 'Down'}</td>
              <td className="pr-2 font-mono">{r.text}</td>
              <td className="text-right text-muted-foreground">{r.peer && `to ${r.peer}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {found.map((i) => (
        <div key={i.code + i.message} className={cn('mt-1.5 rounded px-1.5 py-1', i.level === 'error' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900')}>
          {i.message}
        </div>
      ))}
    </div>
  )
}

function PortPicker({ topology, device, x, y, box, onPick, onClose }: {
  topology: Topology
  device: string
  x: number
  y: number
  box: HTMLElement | null
  onPick: (port: string) => void
  onClose: () => void
}) {
  const used = usedPorts(topology, device)
  const ports = PORTS[topology.devices[device].type]
  const height = Math.min(288, ports.length * 28 + 34)
  return (
    <div
      className="absolute z-30 max-h-72 w-52 overflow-auto rounded-md border border-slate-300 bg-white p-1 text-sm shadow-lg"
      style={{ left: Math.min(x + 8, (box?.clientWidth ?? 800) - 216), top: Math.max(8, Math.min(y - 12, (box?.clientHeight ?? 600) - height - 8)) }}
      onMouseLeave={onClose}
    >
      <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">{device}: choose a port</div>
      {ports.map((p) => (
        <button
          key={p}
          disabled={used.has(p)}
          onClick={() => onPick(p)}
          className="flex w-full items-center justify-between rounded px-2 py-1 text-left hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
        >
          <span className="font-mono text-xs">{p}</span>
          {used.has(p) && <span className="text-[10px]">in use</span>}
        </button>
      ))}
    </div>
  )
}

export function TopologyCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  )
}
