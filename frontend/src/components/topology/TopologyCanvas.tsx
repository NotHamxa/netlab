import {
  Background,
  ConnectionMode,
  Controls,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  type Node,
  type NodeChangeset,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { CableIcon, MailIcon, MonitorIcon, NetworkIcon, RouterIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DEVICE_PREFIX,
  NET_PREFIX,
  addItem,
  connect,
  disconnect,
  parseId,
  removeDevice,
  removeNetwork,
  type CanvasKind,
} from '@/lib/topology'
import type { Issue, Topology } from '@/lib/types'
import { cn } from '@/lib/utils'
import { edgeTypes, nodeTypes, type CableEdgeType, type ItemStatus } from './canvas-items'

const FIT_EDIT = { padding: { top: '80px', bottom: '50px', x: '70px' }, maxZoom: 1.1 } as const
const FIT_VIEW = { padding: { top: '24px', bottom: '24px', x: '24px' }, maxZoom: 1.1 } as const

export type Highlight = { edges: string[]; nodes: string[]; failNode?: string | null; ok: boolean }

type Props = {
  topology: Topology
  onChange?: (topology: Topology) => void // omit for read-only
  selected?: string | null
  onSelect?: (id: string | null) => void
  highlight?: Highlight | null
  issues?: Issue[]
  className?: string
  /** Packet tool: called with (source device, destination device) after two clicks on the canvas */
  onPacket?: (from: string, to: string) => void
}

type Tool = 'select' | 'cable' | 'packet'

const PALETTE: { kind: CanvasKind; label: string; icon: typeof MonitorIcon }[] = [
  { kind: 'host', label: 'PC / Host', icon: MonitorIcon },
  { kind: 'router', label: 'Router', icon: RouterIcon },
  { kind: 'switch', label: 'Switch (LAN)', icon: NetworkIcon },
]

function issueMap(issues: Issue[] = []): Map<string, 'error' | 'warning'> {
  const map = new Map<string, 'error' | 'warning'>()
  for (const issue of issues) {
    const [section, name] = issue.path.split('.')
    const id = section === 'nodes' && name ? DEVICE_PREFIX + name : section === 'networks' && name ? NET_PREFIX + name : null
    if (id && map.get(id) !== 'error') map.set(id, issue.level)
  }
  return map
}

function Canvas({ topology, onChange, selected = null, onSelect, highlight, issues, className, onPacket }: Props) {
  const readOnly = !onChange
  const flow = useReactFlow()
  const [nodes, setNodes] = useState<Node[]>([])
  const [tool, setTool] = useState<Tool>('select')
  const [cableFrom, setCableFrom] = useState<string | null>(null) // first click of the cable or packet tool
  const picking = tool !== 'select'
  const issueById = useMemo(() => issueMap(issues), [issues])

  // nodes are added after the first render, so fit the view ourselves once they have been measured
  const initialized = useNodesInitialized()
  const fitted = useRef(false)
  useEffect(() => {
    if (initialized && !fitted.current && nodes.length) {
      fitted.current = true
      // let React Flow store the measured sizes first (setTimeout, not rAF: rAF is paused in background tabs)
      setTimeout(() => flow.fitView(readOnly ? FIT_VIEW : FIT_EDIT), 30)
    }
  }, [initialized, nodes.length, flow, readOnly])

  // Rebuild canvas nodes whenever the topology (or decorations) change, keeping measured sizes.
  useEffect(() => {
    const status = (id: string, name: string): ItemStatus =>
      cableFrom === id ? 'cable' : highlight?.failNode === name ? 'fail' : highlight?.nodes.includes(name) ? 'path' : null
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]))
      const auto = (i: number) => ({ x: 80 + (i % 5) * 190, y: 60 + Math.floor(i / 5) * 170 })
      const devices: Node[] = Object.entries(topology.nodes).map(([name, d], i) => {
        const id = DEVICE_PREFIX + name
        return {
          ...prevById.get(id),
          id,
          type: 'device',
          position: d.position ?? prevById.get(id)?.position ?? auto(i),
          selected: selected === id,
          data: {
            name,
            kind: d.kind,
            ifaces: d.interfaces.map((x) => ({ network: x.network, ip: x.ip || null })),
            status: status(id, name),
            issue: issueById.get(id) ?? null,
          },
        }
      })
      const switches: Node[] = Object.entries(topology.networks)
        .filter(([, n]) => n.kind === 'switch')
        .map(([name, n], i) => {
          const id = NET_PREFIX + name
          return {
            ...prevById.get(id),
            id,
            type: 'switch',
            position: n.position ?? prevById.get(id)?.position ?? auto(i + devices.length),
            selected: selected === id,
            data: {
              name,
              subnet: n.subnet ?? null,
              ports: 0,
              status: status(id, ''),
              issue: issueById.get(id) ?? null,
            },
          }
        })
      return [...devices, ...switches]
    })
  }, [topology, selected, highlight, issueById, cableFrom])

  const edges = useMemo<CableEdgeType[]>(() => {
    const list: CableEdgeType[] = []
    // cables the packet actually crossed are green; where it died is shown by the red ring on that device
    const state = (id: string) => (highlight?.edges.includes(id) ? ('ok' as const) : null)
    const linkEnds = new Map<string, { device: string; ip?: string | null }[]>()
    for (const [device, d] of Object.entries(topology.nodes)) {
      for (const iface of d.interfaces) {
        const net = topology.networks[iface.network]
        if (!net) continue
        if (net.kind === 'link') {
          linkEnds.set(iface.network, [...(linkEnds.get(iface.network) ?? []), { device, ip: iface.ip }])
          continue
        }
        const id = `cable:${device}:${iface.network}`
        list.push({
          id,
          type: 'cable',
          source: DEVICE_PREFIX + device,
          target: NET_PREFIX + iface.network,
          selected: selected === id,
          animated: !!state(id),
          data: { sourceIp: iface.ip, state: state(id), link: false },
        })
      }
    }
    for (const [network, ends] of linkEnds) {
      if (ends.length !== 2) continue
      const id = `link:${network}`
      list.push({
        id,
        type: 'cable',
        source: DEVICE_PREFIX + ends[0].device,
        target: DEVICE_PREFIX + ends[1].device,
        selected: selected === id,
        animated: !!state(id),
        data: { sourceIp: ends[0].ip, targetIp: ends[1].ip, state: state(id), link: true },
      })
    }
    return list
  }, [topology, selected, highlight])

  // selection and deletion are owned by the topology state, so only apply position/size changes here
  const onNodesChange = useCallback((changes: NodeChangeset<Node>) => {
    for (const change of changes.toArray()) if (change.type === 'select' || change.type === 'remove') changes.remove(change)
    setNodes((ns) => changes.applyTo(ns))
  }, [])

  const tryConnect = useCallback(
    (a: string, b: string) => {
      if (!onChange) return
      try {
        onChange(connect(topology, a, b))
      } catch (e) {
        toast.error((e as Error).message)
      }
    },
    [onChange, topology],
  )

  const onNodeClick = (_: unknown, node: Node) => {
    if (tool === 'cable' && !readOnly) {
      if (!cableFrom) setCableFrom(node.id)
      else {
        tryConnect(cableFrom, node.id)
        setCableFrom(null)
      }
      return
    }
    if (tool === 'packet') {
      const { type, name } = parseId(node.id)
      if (type !== 'device') {
        toast.info('Packets go between devices: pick a PC or a router.')
        return
      }
      if (!cableFrom) setCableFrom(node.id)
      else {
        onPacket?.(parseId(cableFrom).name, name)
        setCableFrom(null)
      }
      return
    }
    onSelect?.(node.id)
  }

  const toggleTool = (t: Tool) => {
    setTool((cur) => (cur === t ? 'select' : t))
    setCableFrom(null)
  }

  const onNodeDragStop = (_: unknown, __: Node, dragged: Node[]) => {
    if (!onChange) return
    let next = topology
    for (const n of dragged) {
      const { type, name } = parseId(n.id)
      const position = { x: Math.round(n.position.x), y: Math.round(n.position.y) }
      if (type === 'device' && next.nodes[name]) next = { ...next, nodes: { ...next.nodes, [name]: { ...next.nodes[name], position } } }
      if (type === 'network' && next.networks[name])
        next = { ...next, networks: { ...next.networks, [name]: { ...next.networks[name], position } } }
    }
    onChange(next)
  }

  const onDelete = ({ nodes: gone, edges: cut }: { nodes: Node[]; edges: CableEdgeType[] }) => {
    if (!onChange) return
    let next = topology
    for (const n of gone) {
      const { type, name } = parseId(n.id)
      next = type === 'device' ? removeDevice(next, name) : removeNetwork(next, name)
    }
    for (const e of cut) {
      const [kind, a, b] = e.id.split(':')
      if (kind === 'link' && next.networks[a]) next = removeNetwork(next, a)
      if (kind === 'cable' && next.nodes[a]) next = disconnect(next, a, b)
    }
    onSelect?.(null)
    onChange(next)
  }

  const add = (kind: CanvasKind, position: { x: number; y: number }) => {
    if (!onChange) return
    const [next, id] = addItem(topology, kind, position)
    onChange(next)
    onSelect?.(id)
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    const kind = event.dataTransfer.getData('application/netlab') as CanvasKind
    if (!kind) return
    const p = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    add(kind, { x: Math.round(p.x - 50), y: Math.round(p.y - 30) })
  }

  const addAtCenter = (kind: CanvasKind) => {
    const box = document.querySelector('.react-flow')?.getBoundingClientRect()
    const p = box ? flow.screenToFlowPosition({ x: box.x + box.width / 2, y: box.y + box.height / 2 }) : { x: 0, y: 0 }
    add(kind, { x: Math.round(p.x - 50 + Math.random() * 40), y: Math.round(p.y - 30 + Math.random() * 40) })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCableFrom(null)
        setTool('select')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className={cn('relative h-full w-full', picking && '[&_.react-flow__pane]:cursor-crosshair [&_.react-flow__node]:cursor-crosshair', className)}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }}
      onDrop={onDrop}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={onNodeClick}
        onEdgeClick={(_, edge) => onSelect?.(edge.id)}
        onPaneClick={() => {
          setCableFrom(null)
          onSelect?.(null)
        }}
        onNodeDragStop={onNodeDragStop}
        onConnect={(c) => tryConnect(c.source, c.target)}
        onDelete={onDelete}
        connectionMode={ConnectionMode.Loose}
        nodesDraggable={!readOnly && !picking}
        nodesConnectable={!readOnly}
        deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
        minZoom={0.2}
        proOptions={{ hideAttribution: true }}
        forceColorMode="light"
      >
        <Background gap={20} size={1.2} />
        <Controls showInteractive={false} />
        {!readOnly && (
          <Panel position="top-left">
            <div className="flex items-center gap-1 rounded-lg border bg-background/95 p-1 shadow-sm">
              {PALETTE.map(({ kind, label, icon: Icon }) => (
                <Tooltip key={kind}>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/netlab', kind)
                        e.dataTransfer.effectAllowed = 'move'
                      }}
                      onClick={() => addAtCenter(kind)}
                      className="cursor-grab gap-1.5"
                    >
                      <Icon className="size-4" />
                      <span className="hidden lg:inline">{label}</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Drag onto the canvas (or click) to add a {label.toLowerCase()}</TooltipContent>
                </Tooltip>
              ))}
              <Separator orientation="vertical" className="mx-1 h-6!" />
              <ToolButton active={tool === 'cable'} onClick={() => toggleTool('cable')} icon={CableIcon} label="Cable"
                tip="Cable tool: click a device, then another device or switch" />
              {onPacket && (
                <ToolButton active={tool === 'packet'} onClick={() => toggleTool('packet')} icon={MailIcon} label="Packet"
                  tip="Packet tool: click the source device, then the destination, to send a ping" />
              )}
            </div>
          </Panel>
        )}
        {picking && (
          <Panel position="bottom-center">
            <div className={cn('rounded-md px-3 py-1.5 text-xs font-medium text-white shadow', tool === 'cable' ? 'bg-sky-600' : 'bg-violet-600')}>
              {tool === 'cable'
                ? cableFrom ? `Now click what to connect ${parseId(cableFrom).name} to.` : 'Cable: click the first device.'
                : cableFrom ? `Ping from ${parseId(cableFrom).name}: now click the destination.` : 'Packet: click the source device.'}{' '}
              Press Esc to stop.
            </div>
          </Panel>
        )}
      </ReactFlow>
    </div>
  )
}

function ToolButton({ active, onClick, icon: Icon, label, tip }: {
  active: boolean
  onClick: () => void
  icon: typeof MonitorIcon
  label: string
  tip: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant={active ? 'default' : 'ghost'} size="sm" className="gap-1.5" onClick={onClick} aria-pressed={active}>
          <Icon className="size-4" />
          <span className="hidden lg:inline">{label}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  )
}

export function TopologyCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  )
}
