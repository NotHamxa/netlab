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
import { CableIcon, MailIcon, MousePointer2Icon, TagIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as RMouseEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  PORTS,
  TYPE_LABEL,
  addDevice,
  adminUp,
  connect,
  deviceAddresses,
  linkId,
  removeDevice,
  removeLink,
  shortPort,
  usedPorts,
} from '@/lib/topology'
import type { DeviceType, Issue, SimEvent, Topology } from '@/lib/types'
import { cn } from '@/lib/utils'
import { edgeTypes, nodeTypes, type CableEdgeType, type ItemStatus } from './canvas-items'
import { DeviceIcon } from './DeviceIcon'

export type Highlight = { edges: string[]; nodes: string[]; failNode?: string | null; ok: boolean }

type Props = {
  topology: Topology
  onChange?: (topology: Topology) => void // omit for read-only
  onOpenDevice?: (name: string) => void
  onPacket?: (from: string, to: string) => void
  highlight?: Highlight | null
  activeEvent?: SimEvent | null
  issues?: Issue[]
  className?: string
}

type Tool = 'select' | 'cable' | 'packet'
type PortMenu = { device: string; x: number; y: number }

const PALETTE: DeviceType[] = ['router', 'switch', 'pc', 'server']
const FIT_EDIT = { padding: { top: '80px', bottom: '40px', x: '60px' }, maxZoom: 1.1 } as const
const FIT_VIEW = { padding: { top: '24px', bottom: '24px', x: '24px' }, maxZoom: 1.1 } as const

function issueMap(issues: Issue[] = []): Map<string, 'error' | 'warning'> {
  const map = new Map<string, 'error' | 'warning'>()
  for (const issue of issues) {
    const [section, name] = issue.path.split('.')
    if (section === 'devices' && name && map.get(name) !== 'error') map.set(name, issue.level)
  }
  return map
}

function Canvas({ topology, onChange, onOpenDevice, onPacket, highlight, activeEvent, issues, className }: Props) {
  const readOnly = !onChange
  const flow = useReactFlow()
  const wrapper = useRef<HTMLDivElement>(null)
  const [nodes, setNodes] = useState<Node[]>([])
  const [tool, setTool] = useState<Tool>('select')
  const [first, setFirst] = useState<{ device: string; port?: string } | null>(null)
  const [menu, setMenu] = useState<PortMenu | null>(null)
  const [labels, setLabels] = useState(true)
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const [selectedNode, setSelectedNode] = useState<string | null>(null)
  const issueByDevice = useMemo(() => issueMap(issues), [issues])

  const initialized = useNodesInitialized()
  const fitted = useRef(false)
  useEffect(() => {
    if (initialized && !fitted.current && nodes.length) {
      fitted.current = true
      setTimeout(() => flow.fitView(readOnly ? FIT_VIEW : FIT_EDIT), 30)
    }
  }, [initialized, nodes.length, flow, readOnly])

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
      return Object.entries(topology.devices).map(([name, d], i) => ({
        ...prevById.get(name),
        id: name,
        type: 'device',
        position: d.position ?? prevById.get(name)?.position ?? { x: 80 + (i % 5) * 200, y: 60 + Math.floor(i / 5) * 180 },
        selected: selectedNode === name,
        data: { name, type: d.type, addresses: deviceAddresses(d), status: status(name), issue: issueByDevice.get(name) ?? null },
      }))
    })
  }, [topology, highlight, issueByDevice, first, activeEvent, selectedNode])

  const edges = useMemo<CableEdgeType[]>(() => {
    const ev = activeEvent && activeEvent.fromDevice !== activeEvent.toDevice ? activeEvent : null
    return topology.links.map((l) => {
      const id = linkId(l)
      const onPath = highlight?.edges.includes(id)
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
          state: onPath ? (highlight?.ok ? 'ok' : 'ok') : null,
          packet,
        },
      }
    })
  }, [topology, highlight, activeEvent, labels, selectedEdge])

  const onNodesChange = useCallback((changes: NodeChangeset<Node>) => {
    for (const change of changes.toArray()) if (change.type === 'select' || change.type === 'remove') changes.remove(change)
    setNodes((ns) => changes.applyTo(ns))
  }, [])

  const resetTool = () => {
    setFirst(null)
    setMenu(null)
  }

  const chooseTool = (t: Tool) => {
    setTool((cur) => (cur === t ? 'select' : t))
    resetTool()
  }

  const onNodeClick = (event: RMouseEvent, node: Node) => {
    if (tool === 'cable' && !readOnly) {
      const box = wrapper.current?.getBoundingClientRect()
      setMenu({ device: node.id, x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) })
      return
    }
    if (tool === 'packet') {
      const d = topology.devices[node.id]
      if (d.type === 'switch') return void toast.info('Pick a PC, server or router: a layer-2 switch has no IP address.')
      if (!first) setFirst({ device: node.id })
      else {
        onPacket?.(first.device, node.id)
        setFirst(null)
      }
      return
    }
    setSelectedEdge(null)
    setSelectedNode(node.id)
    onOpenDevice?.(node.id)
  }

  const pickPort = (device: string, port: string) => {
    setMenu(null)
    if (!first) {
      setFirst({ device, port })
      return
    }
    if (!onChange || !first.port) return
    try {
      onChange(connect(topology, { device: first.device, port: first.port }, { device, port }))
      toast.success(`Cabled ${first.device} ${shortPort(first.port)} to ${device} ${shortPort(port)}`)
    } catch (e) {
      toast.error((e as Error).message)
    }
    setFirst(null)
  }

  const onNodeDragStop = (_: unknown, __: Node, dragged: Node[]) => {
    if (!onChange) return
    let next = topology
    for (const n of dragged) {
      const d = next.devices[n.id]
      if (d) next = { ...next, devices: { ...next.devices, [n.id]: { ...d, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } } } }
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

  const add = (type: DeviceType, position: { x: number; y: number }) => {
    if (!onChange) return
    const [next, name] = addDevice(topology, type, position)
    onChange(next)
    toast.success(`Added ${name}`)
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    const type = event.dataTransfer.getData('application/netlab') as DeviceType
    if (!type) return
    const p = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    add(type, { x: Math.round(p.x - 48), y: Math.round(p.y - 26) })
  }

  const addAtCenter = (type: DeviceType) => {
    const box = wrapper.current?.getBoundingClientRect()
    const p = box ? flow.screenToFlowPosition({ x: box.x + box.width / 2, y: box.y + box.height / 2 }) : { x: 0, y: 0 }
    add(type, { x: Math.round(p.x - 48 + Math.random() * 60), y: Math.round(p.y - 26 + Math.random() * 60) })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        resetTool()
        setTool('select')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const hint =
    tool === 'cable'
      ? first?.port ? `Cable from ${first.device} ${shortPort(first.port)}: click the other device` : 'Cable: click a device and pick a port'
      : tool === 'packet'
        ? first ? `Packet from ${first.device}: click the destination` : 'Packet: click the source device'
        : null

  return (
    <div
      ref={wrapper}
      className={cn('relative h-full w-full', tool !== 'select' && '[&_.react-flow__pane]:cursor-crosshair [&_.react-flow__node]:cursor-crosshair', className)}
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
        onEdgeClick={(_, e) => {
          setSelectedNode(null)
          setSelectedEdge(e.id)
        }}
        onPaneClick={() => {
          setMenu(null)
          setSelectedEdge(null)
          setSelectedNode(null)
          if (tool === 'packet') setFirst(null)
        }}
        onNodeDragStop={onNodeDragStop}
        onDelete={onDelete}
        connectionMode={ConnectionMode.Loose}
        nodesDraggable={!readOnly && tool === 'select'}
        nodesConnectable={false}
        deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
        minZoom={0.2}
        proOptions={{ hideAttribution: true }}
        forceColorMode="light"
      >
        <Background gap={22} size={1.2} color="#cbd5e1" />
        <Controls showInteractive={false} />
        {!readOnly && (
          <Panel position="top-left">
            <div className="flex items-center gap-1 rounded-lg border bg-background/95 p-1 shadow-sm">
              {PALETTE.map((type) => (
                <Tooltip key={type}>
                  <TooltipTrigger asChild>
                    <button
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/netlab', type)
                        e.dataTransfer.effectAllowed = 'move'
                      }}
                      onClick={() => addAtCenter(type)}
                      className="flex cursor-grab flex-col items-center rounded-md px-1.5 py-0.5 hover:bg-muted"
                      aria-label={`Add ${TYPE_LABEL[type]}`}
                    >
                      <DeviceIcon type={type} className="h-6 w-9" />
                      <span className="text-[10px] font-medium text-muted-foreground">{TYPE_LABEL[type].split(' ')[0]}</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Drag onto the canvas (or click) to add a {TYPE_LABEL[type]}</TooltipContent>
                </Tooltip>
              ))}
              <Separator orientation="vertical" className="mx-1 h-9!" />
              <ToolButton active={tool === 'select'} onClick={() => chooseTool('select')} icon={MousePointer2Icon} label="Select" tip="Select / move devices; click a device to open it" />
              <ToolButton active={tool === 'cable'} onClick={() => chooseTool('cable')} icon={CableIcon} label="Cable" tip="Cable: click a device, pick a port, then the other device" />
              {onPacket && (
                <ToolButton active={tool === 'packet'} onClick={() => chooseTool('packet')} icon={MailIcon} label="Packet" tip="Simple PDU: click the source, then the destination, to send a ping" />
              )}
              <ToolButton active={labels} toggle onClick={() => setLabels((v) => !v)} icon={TagIcon} label="Ports" tip="Show or hide port labels on cables" />
            </div>
          </Panel>
        )}
        {hint && (
          <Panel position="bottom-center">
            <div className={cn('rounded-md px-3 py-1.5 text-xs font-medium text-white shadow', tool === 'cable' ? 'bg-sky-600' : 'bg-violet-600')}>
              {hint}. Press Esc to stop.
            </div>
          </Panel>
        )}
      </ReactFlow>

      {menu && (
        <PortPicker
          topology={topology}
          device={menu.device}
          x={menu.x}
          y={menu.y}
          onPick={(p) => pickPort(menu.device, p)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}

function PortPicker({ topology, device, x, y, onPick, onClose }: {
  topology: Topology
  device: string
  x: number
  y: number
  onPick: (port: string) => void
  onClose: () => void
}) {
  const d = topology.devices[device]
  const used = usedPorts(topology, device)
  const ports = PORTS[d.type]
  return (
    <div
      className="absolute z-30 max-h-72 w-52 overflow-auto rounded-lg border bg-popover p-1 text-sm shadow-lg"
      style={{ left: Math.max(8, x + 8), top: Math.max(8, y - 12) }}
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

function ToolButton({ active, toggle, onClick, icon: Icon, label, tip }: {
  active: boolean
  toggle?: boolean
  onClick: () => void
  icon: typeof CableIcon
  label: string
  tip: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={active ? (toggle ? 'secondary' : 'default') : 'ghost'}
          size="sm"
          className="h-9 flex-col gap-0 px-2 text-[10px]"
          onClick={onClick}
          aria-pressed={active}
        >
          <Icon className="size-4" />
          {label}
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
