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
import { shortPort } from '@/lib/topology'
import type { DeviceType } from '@/lib/types'
import { cn } from '@/lib/utils'
import { DeviceIcon } from './DeviceIcon'

export type ItemStatus = 'path' | 'fail' | 'pick' | 'packet' | null
export type DeviceData = {
  name: string
  type: DeviceType
  addresses: string[]
  status: ItemStatus
  issue: 'error' | 'warning' | null
}
export type DeviceNodeType = Node<DeviceData, 'device'>

export type PacketAnim = { key: string; kind: string; reverse: boolean; dropped: boolean }
export type CableData = {
  aPort: string
  bPort: string
  aUp: boolean
  bUp: boolean
  labels: boolean
  state: 'ok' | 'fail' | null
  packet: PacketAnim | null
}
export type CableEdgeType = Edge<CableData, 'cable'>

export const PACKET_COLORS: Record<string, string> = { ARP: '#facc15', ICMP: '#c084fc', TCP: '#38bdf8', UDP: '#4ade80' }

const hidden = { opacity: 0, width: 1, height: 1, minWidth: 1, minHeight: 1, border: 0, top: '50%', left: '50%' }

const ring: Record<Exclude<ItemStatus, null>, string> = {
  path: 'ring-2 ring-emerald-500',
  fail: 'ring-2 ring-red-500',
  pick: 'ring-2 ring-sky-500 animate-pulse',
  packet: 'ring-2 ring-violet-500',
}

export function DeviceNode({ data, selected }: NodeProps<DeviceNodeType>) {
  return (
    <div className="flex min-w-24 flex-col items-center">
      <Handle type="source" position={Position.Top} isConnectable={false} style={hidden} />
      <Handle type="target" position={Position.Top} isConnectable={false} style={hidden} />
      <div
        className={cn(
          'relative rounded-lg p-1 transition-shadow',
          selected && 'bg-sky-100/70 ring-1 ring-sky-400',
          data.status && ring[data.status],
        )}
      >
        <DeviceIcon type={data.type} className="h-11 w-16 drop-shadow-sm" />
        {data.issue && (
          <span
            className={cn(
              'absolute -top-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-white',
              data.issue === 'error' ? 'bg-red-500' : 'bg-amber-400',
            )}
          />
        )}
      </div>
      <div className="mt-0.5 rounded px-1 bg-white/90 text-[11px] font-semibold leading-tight text-slate-800">{data.name}</div>
      {data.addresses.length > 0 && (
        <div className="mt-0.5 flex flex-col items-center rounded border border-slate-200 bg-white px-1 py-px font-mono text-[9px] leading-tight text-slate-600">
          {data.addresses.map((a) => (
            <span key={a} className="whitespace-nowrap">
              {a}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

// --- floating straight cables --------------------------------------------------------
function iconBox(node: InternalNode) {
  // the cable attaches to the icon (top ~52px of the node); 'below' is the height of the name/address labels
  const { x, y } = node.internals.positionAbsolute
  const w = node.measured.width ?? 0
  const h = node.measured.height ?? 52
  return { cx: x + w / 2, cy: y + 26, w: 34, h: 24, below: Math.max(0, h - 52) }
}

function border(from: ReturnType<typeof iconBox>, to: ReturnType<typeof iconBox>) {
  const dx = to.cx - from.cx
  const dy = to.cy - from.cy
  if (!dx && !dy) return { x: from.cx, y: from.cy }
  const scale = 1 / Math.max(Math.abs(dx) / from.w, Math.abs(dy) / from.h)
  const p = { x: from.cx + dx * scale, y: from.cy + dy * scale }
  return p
}

/** Where the cable becomes visible: one that leaves through the bottom runs behind the name and address labels first. */
function visible(from: ReturnType<typeof iconBox>, to: ReturnType<typeof iconBox>, p: { x: number; y: number }) {
  const dx = to.cx - from.cx
  const dy = to.cy - from.cy
  if (dy <= 0 || Math.abs(dy) / from.h < Math.abs(dx) / from.w || !from.below) return p
  return { x: p.x + (dx / dy) * from.below, y: p.y + from.below }
}

const along = (a: { x: number; y: number }, b: { x: number; y: number }, dist: number) => {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1
  return { x: a.x + ((b.x - a.x) * dist) / len, y: a.y + ((b.y - a.y) * dist) / len }
}

export function CableEdge({ id, source, target, data, selected }: EdgeProps<CableEdgeType>) {
  const s = useInternalNode(source)
  const t = useInternalNode(target)
  if (!s || !t || !data) return null
  const sb = iconBox(s)
  const tb = iconBox(t)
  const a = border(sb, tb)
  const b = border(tb, sb)
  const [path] = getStraightPath({ sourceX: a.x, sourceY: a.y, targetX: b.x, targetY: b.y })
  const stroke = data.state === 'ok' ? '#10b981' : data.state === 'fail' ? '#ef4444' : selected ? '#0284c7' : '#1f2937'
  const va = visible(sb, tb, a)
  const vb = visible(tb, sb, b)
  const la = along(va, vb, 14)
  const lb = along(vb, va, 14)
  const len = Math.hypot(vb.x - va.x, vb.y - va.y)
  const ta = along(va, vb, Math.min(42, len * 0.3))
  const tbp = along(vb, va, Math.min(42, len * 0.3))
  const full = Math.hypot(b.x - a.x, b.y - a.y) || 1
  // port names sit beside the cable: further away when it is steep, because the text is wider than it is tall
  const gap = 9 + (Math.abs(b.y - a.y) / full) * 8
  const nx = (-(b.y - a.y) / full) * gap
  const ny = ((b.x - a.x) / full) * gap
  const light = (up: boolean) => (up ? '#22c55e' : '#ef4444')
  const pk = data.packet
  return (
    <>
      <BaseEdge id={id} path={path} style={{ stroke, strokeWidth: data.state || selected ? 3 : 1.6 }} interactionWidth={16} />
      <circle cx={la.x} cy={la.y} r={4.2} fill={light(data.aUp && data.bUp)} stroke="white" strokeWidth={1.2} />
      <circle cx={lb.x} cy={lb.y} r={4.2} fill={light(data.aUp && data.bUp)} stroke="white" strokeWidth={1.2} />
      {data.labels && len > 90 && (
        <>
          <text x={ta.x + nx} y={ta.y + ny} fontSize={9} textAnchor="middle" dominantBaseline="middle" className="fill-slate-500 font-mono">
            {shortPort(data.aPort)}
          </text>
          <text x={tbp.x + nx} y={tbp.y + ny} fontSize={9} textAnchor="middle" dominantBaseline="middle" className="fill-slate-500 font-mono">
            {shortPort(data.bPort)}
          </text>
        </>
      )}
      {pk && (
        <g key={pk.key}>
          <g>
            <g transform="translate(-10,-7)">
              <rect width={20} height={14} rx={2} fill={PACKET_COLORS[pk.kind] ?? '#c084fc'} stroke="#1f2937" strokeWidth={1.2} />
              <path d="M1 1 L10 8 L19 1" fill="none" stroke="#1f2937" strokeWidth={1.1} />
            </g>
            <animateMotion dur="0.75s" fill="freeze" path={path} keyPoints={pk.reverse ? '1;0' : '0;1'} keyTimes="0;1" calcMode="linear" />
          </g>
          {pk.dropped && (
            <g opacity={0} transform={`translate(${(pk.reverse ? a : b).x},${(pk.reverse ? a : b).y})`}>
              <circle r={9} fill="white" stroke="#ef4444" strokeWidth={2} />
              <path d="M-4 -4 L4 4 M4 -4 L-4 4" stroke="#ef4444" strokeWidth={2.4} strokeLinecap="round" />
              <animate attributeName="opacity" from="0" to="1" begin="0.75s" dur="0.15s" fill="freeze" />
            </g>
          )}
        </g>
      )}
    </>
  )
}

export const nodeTypes = { device: DeviceNode }
export const edgeTypes = { cable: CableEdge }
