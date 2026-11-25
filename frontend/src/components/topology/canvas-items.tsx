import {
  BaseEdge,
  Handle,
  Position,
  getStraightPath,
  useInternalNode,
  type Edge,
  type EdgeProps,
  type InternalNode,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import { MonitorIcon, NetworkIcon, RouterIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

export type ItemStatus = 'path' | 'fail' | 'cable' | null
export type DeviceData = {
  name: string
  kind: 'host' | 'router'
  ifaces: { network: string; ip: string | null }[]
  status: ItemStatus
  issue: 'error' | 'warning' | null
}
export type SwitchData = { name: string; subnet: string | null; ports: number; status: ItemStatus; issue: 'error' | 'warning' | null }
export type DeviceNodeType = Node<DeviceData, 'device'>
export type SwitchNodeType = Node<SwitchData, 'switch'>

export type CableData = { sourceIp?: string | null; targetIp?: string | null; state: 'ok' | 'fail' | null; link: boolean }
export type CableEdgeType = Edge<CableData, 'cable'>

const handleStyle = { width: 10, height: 10, top: -5 }

function IssueDot({ issue }: { issue: 'error' | 'warning' | null }) {
  if (!issue) return null
  return (
    <span
      className={cn(
        'absolute -top-1 -right-1 size-3 rounded-full ring-2 ring-background',
        issue === 'error' ? 'bg-red-500' : 'bg-amber-400',
      )}
    />
  )
}

const statusRing: Record<Exclude<ItemStatus, null>, string> = {
  path: 'ring-2 ring-emerald-500 ring-offset-2 ring-offset-background',
  fail: 'ring-2 ring-red-500 ring-offset-2 ring-offset-background',
  cable: 'ring-2 ring-sky-500 ring-offset-2 ring-offset-background animate-pulse',
}

export function DeviceNode({ data, selected }: NodeProps<DeviceNodeType>) {
  const Icon = data.kind === 'router' ? RouterIcon : MonitorIcon
  return (
    <div className="group flex min-w-28 flex-col items-center gap-1">
      <Handle type="source" position={Position.Top} style={handleStyle} className="opacity-0 group-hover:opacity-100" />
      <div
        className={cn(
          'relative flex size-14 items-center justify-center rounded-xl border-2 bg-card shadow-sm transition-colors',
          data.kind === 'router' ? 'border-amber-300 text-amber-700' : 'border-sky-300 text-sky-700',
          selected && 'border-primary',
          data.status && statusRing[data.status],
        )}
      >
        <Icon className="size-7" strokeWidth={1.75} />
        <IssueDot issue={data.issue} />
      </div>
      <div className="rounded bg-background/80 px-1 text-xs font-semibold leading-tight">{data.name}</div>
      {data.ifaces.length > 0 && (
        <div className="flex flex-col items-center gap-px rounded-md border bg-background/95 px-1.5 py-0.5 shadow-xs">
          {data.ifaces.map((i) => (
            <div key={i.network} className="flex items-baseline gap-1 whitespace-nowrap text-[10px] leading-tight">
              <span className="text-muted-foreground">{i.network}</span>
              <span className={cn('font-mono', i.ip ? 'text-foreground' : 'text-amber-600 italic')}>{i.ip ?? 'no IP'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function SwitchNode({ data, selected }: NodeProps<SwitchNodeType>) {
  return (
    <div className="group relative">
      <Handle type="source" position={Position.Top} style={handleStyle} className="opacity-0 group-hover:opacity-100" />
      <div
        className={cn(
          'relative flex items-center gap-2 rounded-lg border-2 border-emerald-300 bg-card px-3 py-2 shadow-sm',
          selected && 'border-primary',
          data.status && statusRing[data.status],
        )}
      >
        <NetworkIcon className="size-5 text-emerald-700" strokeWidth={1.75} />
        <div className="leading-tight">
          <div className="text-xs font-semibold">{data.name}</div>
          <div className="font-mono text-[10px] text-muted-foreground">{data.subnet ?? 'no subnet'}</div>
        </div>
        <IssueDot issue={data.issue} />
      </div>
    </div>
  )
}

// --- floating straight edges (connect node borders, not fixed handles) ------------
function center(node: InternalNode) {
  const { x, y } = node.internals.positionAbsolute
  return { x: x + (node.measured.width ?? 0) / 2, y: y + (node.measured.height ?? 0) / 2 }
}

function intersection(node: InternalNode, other: InternalNode) {
  const w = (node.measured.width ?? 0) / 2
  const h = (node.measured.height ?? 0) / 2
  const c = center(node)
  const o = center(other)
  if (!w || !h) return c
  const xx1 = (o.x - c.x) / (2 * w) - (o.y - c.y) / (2 * h)
  const yy1 = (o.x - c.x) / (2 * w) + (o.y - c.y) / (2 * h)
  const a = 1 / (Math.abs(xx1) + Math.abs(yy1) || 1)
  return { x: w * (a * xx1 + a * yy1) + c.x, y: h * (-a * xx1 + a * yy1) + c.y }
}

export function CableEdge({ id, source, target, data, selected }: EdgeProps<CableEdgeType>) {
  const s = useInternalNode(source)
  const t = useInternalNode(target)
  if (!s || !t) return null
  const a = intersection(s, t)
  const b = intersection(t, s)
  const [path] = getStraightPath({ sourceX: a.x, sourceY: a.y, targetX: b.x, targetY: b.y })
  const stroke =
    data?.state === 'ok' ? '#10b981' : data?.state === 'fail' ? '#ef4444' : selected ? '#0284c7' : data?.link ? '#d97706' : '#64748b'
  return (
    <BaseEdge
      id={id}
      path={path}
      style={{ stroke, strokeWidth: data?.state || selected ? 3.5 : 2.5, strokeLinecap: 'round' }}
      interactionWidth={18}
    />
  )
}

export const nodeTypes = { device: DeviceNode, switch: SwitchNode }
export const edgeTypes = { cable: CableEdge }
