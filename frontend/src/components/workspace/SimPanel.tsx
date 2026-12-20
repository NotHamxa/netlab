import { PauseIcon, PlayIcon, RotateCcwIcon, SkipBackIcon, SkipForwardIcon } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { PACKET_COLORS } from '@/components/topology/canvas-items'
import { Button } from '@/components/ui/button'
import { shortPort } from '@/lib/topology'
import type { SimEvent } from '@/lib/types'
import { cn } from '@/lib/utils'

function Square({ kind }: { kind: string }) {
  return <span className="inline-block size-2.5 shrink-0 rounded-sm border border-slate-700" style={{ background: PACKET_COLORS[kind] ?? '#c084fc' }} />
}

/** Simulation mode: step through every frame of the last packet. */
export function SimPanel({ events, index, playing, onIndex, onPlay }: {
  events: SimEvent[]
  index: number
  playing: boolean
  onIndex: (i: number) => void
  onPlay: (p: boolean) => void
}) {
  const current = events[index]
  const row = useRef<HTMLTableRowElement>(null)
  useEffect(() => {
    row.current?.scrollIntoView({ block: 'nearest' })
  }, [index])

  if (!events.length) {
    return (
      <div className="space-y-2 p-4 text-sm text-slate-600">
        <p className="font-medium text-slate-900">Watch a packet travel</p>
        <p>Click Packet in the toolbar, then the sender, then the receiver. The packet moves one cable at a time and each step is explained here.</p>
      </div>
    )
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b p-2">
        <Button size="icon-xs" variant="outline" aria-label="Back to the start" onClick={() => onIndex(0)}>
          <RotateCcwIcon />
        </Button>
        <Button size="icon-xs" variant="outline" aria-label="Step back" disabled={index <= 0} onClick={() => onIndex(index - 1)}>
          <SkipBackIcon />
        </Button>
        <Button size="xs" onClick={() => (index >= events.length - 1 ? (onIndex(0), onPlay(true)) : onPlay(!playing))}>
          {playing ? <PauseIcon /> : <PlayIcon />} {playing ? 'Pause' : 'Play'}
        </Button>
        <Button size="icon-xs" variant="outline" aria-label="Step forward" disabled={index >= events.length - 1} onClick={() => onIndex(index + 1)}>
          <SkipForwardIcon />
        </Button>
        <span className="ml-auto text-xs text-slate-500 tabular-nums">
          Step {index + 1} of {events.length}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-b">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-slate-100 text-left text-slate-500">
            <tr>
              <th className="py-1 pl-3 font-medium">Last device</th>
              <th className="py-1 font-medium">At device</th>
              <th className="py-1 font-medium">Type</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e, i) => (
              <tr
                key={e.id}
                ref={i === index ? row : undefined}
                title={e.summary}
                onClick={() => {
                  onPlay(false)
                  onIndex(i)
                }}
                className={cn('cursor-pointer border-b border-slate-100 hover:bg-slate-50', i === index && 'bg-sky-100 hover:bg-sky-100', i > index && 'text-slate-400')}
              >
                <td className="py-1 pl-3">{e.fromDevice === e.toDevice ? '-' : e.fromDevice}</td>
                <td className="py-1">{e.toDevice}</td>
                <td className="py-1">
                  <span className={cn('inline-flex items-center gap-1.5', e.status === 'dropped' && i <= index && 'font-medium text-red-600')}>
                    <Square kind={e.kind} /> {e.kind}
                    {e.status === 'dropped' && ' dropped'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="h-[46%] shrink-0 overflow-auto p-3 text-xs">{current && <PduDetails e={current} />}</div>
    </div>
  )
}

function PduDetails({ e }: { e: SimEvent }) {
  const layers: [string, Record<string, unknown> | undefined][] = [
    ['Layer 2: Ethernet', e.layers.l2],
    ['ARP', e.layers.arp],
    ['Layer 3: IPv4', e.layers.l3],
    ['ICMP', e.layers.icmp],
    ['Layer 4: TCP', e.layers.tcp],
  ]
  return (
    <div className="space-y-2">
      <div className="font-semibold">
        {e.fromDevice !== e.toDevice ? (
          <>
            {e.fromDevice} <span className="font-mono font-normal text-slate-500">{shortPort(e.fromPort)}</span> to {e.toDevice}{' '}
            <span className="font-mono font-normal text-slate-500">{shortPort(e.toPort)}</span>
          </>
        ) : (
          <>At {e.toDevice}</>
        )}
      </div>
      <div className="text-slate-600">{e.summary}</div>
      <div className={cn('rounded px-2 py-1.5', e.status === 'dropped' ? 'bg-red-50 text-red-900' : 'bg-emerald-50 text-emerald-900')}>
        <span className="font-medium">{e.status === 'dropped' ? 'Dropped: ' : `${e.toDevice}: `}</span>
        {e.result || 'processed the frame'}
      </div>
      {layers
        .filter(([, v]) => v)
        .map(([title, v]) => (
          <div key={title}>
            <div className="border-b pb-0.5 font-semibold text-slate-700">{title}</div>
            <div className="grid grid-cols-[auto_1fr] gap-x-3 pt-1 font-mono text-[11px]">
              {Object.entries(v!)
                .filter(([, val]) => val !== null && val !== undefined && !(Array.isArray(val) && !val.length))
                .map(([k, val]) => (
                  <div key={k} className="contents">
                    <span className="text-slate-500">{k}</span>
                    <span>{Array.isArray(val) ? val.join(', ') : String(val)}</span>
                  </div>
                ))}
            </div>
          </div>
        ))}
    </div>
  )
}
