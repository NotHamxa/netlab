import { PauseIcon, PlayIcon, RotateCcwIcon, SendIcon, SkipBackIcon, SkipForwardIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { PACKET_COLORS } from '@/components/topology/canvas-items'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { nativeSelect } from '@/components/device/fields'
import { shortPort } from '@/lib/topology'
import type { PduResult, SimEvent, Topology } from '@/lib/types'
import { cn } from '@/lib/utils'

export type PduRecord = { id: number; from: string; to: string; proto: 'icmp' | 'tcp'; port?: number; result: PduResult }
export type SimMode = 'realtime' | 'simulation'

type Props = {
  topology: Topology
  mode: SimMode
  onMode: (m: SimMode) => void
  pdus: PduRecord[]
  selectedPdu: number | null
  onSelectPdu: (id: number | null) => void
  onClearPdus: () => void
  onSend: (from: string, to: string, proto: 'icmp' | 'tcp', port?: number) => void
  events: SimEvent[]
  index: number
  playing: boolean
  onIndex: (i: number) => void
  onPlay: (p: boolean) => void
}

function Square({ kind }: { kind: string }) {
  return <span className="inline-block size-2.5 rounded-sm border border-slate-700" style={{ background: PACKET_COLORS[kind] ?? '#c084fc' }} />
}

export function SimPanel(p: Props) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [proto, setProto] = useState<'icmp' | 'tcp'>('icmp')
  const [port, setPort] = useState('80')
  const sources = Object.entries(p.topology.devices).filter(([, d]) => d.type !== 'switch').map(([n]) => n)
  const current = p.events[p.index]

  return (
    <div className="flex h-full min-h-0 flex-col border-t bg-muted/20">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <div className="flex rounded-md border bg-background p-0.5">
          {(['realtime', 'simulation'] as const).map((m) => (
            <button
              key={m}
              onClick={() => p.onMode(m)}
              className={cn('rounded px-2.5 py-0.5 text-xs font-medium capitalize', p.mode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground')}
            >
              {m}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">Simple PDU</span>
        <select className={nativeSelect} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Source">
          <option value="">from...</option>
          {sources.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        <Input list="pdu-targets" value={to} onChange={(e) => setTo(e.target.value)} placeholder="to device or IP" className="h-7 w-36 text-xs" />
        <datalist id="pdu-targets">
          {sources.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        <select className={nativeSelect} value={proto} onChange={(e) => setProto(e.target.value as 'icmp' | 'tcp')} aria-label="Protocol">
          <option value="icmp">ICMP (ping)</option>
          <option value="tcp">TCP</option>
        </select>
        {proto === 'tcp' && <Input value={port} onChange={(e) => setPort(e.target.value)} className="h-7 w-16 font-mono text-xs" aria-label="Port" />}
        <Button size="xs" disabled={!from || !to} onClick={() => p.onSend(from, to, proto, proto === 'tcp' ? Number(port) : undefined)}>
          <SendIcon /> Send
        </Button>
        {p.mode === 'simulation' && p.events.length > 0 && (
          <div className="ml-auto flex items-center gap-1">
            <Button size="icon-xs" variant="outline" aria-label="Reset" onClick={() => p.onIndex(0)}>
              <RotateCcwIcon />
            </Button>
            <Button size="icon-xs" variant="outline" aria-label="Back" disabled={p.index <= 0} onClick={() => p.onIndex(p.index - 1)}>
              <SkipBackIcon />
            </Button>
            <Button size="xs" variant={p.playing ? 'secondary' : 'default'} onClick={() => p.onPlay(!p.playing)}>
              {p.playing ? <PauseIcon /> : <PlayIcon />} {p.playing ? 'Pause' : 'Play'}
            </Button>
            <Button size="icon-xs" variant="outline" aria-label="Capture / Forward" disabled={p.index >= p.events.length - 1} onClick={() => p.onIndex(p.index + 1)}>
              <SkipForwardIcon />
            </Button>
            <span className="ml-1 text-xs tabular-nums text-muted-foreground">
              {p.index + 1}/{p.events.length}
            </span>
          </div>
        )}
      </div>

      {p.mode === 'realtime' ? (
        <div className="min-h-0 flex-1 overflow-auto">
          {p.pdus.length === 0 ? (
            <p className="p-3 text-xs text-muted-foreground">
              Send a ping with the Packet tool on the canvas (click a source, then a destination) or the form above. Results appear here, like Packet Tracer's PDU list.
            </p>
          ) : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted/80 text-left text-muted-foreground">
                <tr>
                  <th className="px-3 py-1 font-medium">Last status</th>
                  <th className="px-2 py-1 font-medium">Source</th>
                  <th className="px-2 py-1 font-medium">Destination</th>
                  <th className="px-2 py-1 font-medium">Type</th>
                  <th className="px-2 py-1 font-medium">Detail</th>
                  <th className="px-2 py-1 text-right">
                    <button onClick={p.onClearPdus} className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
                      <Trash2Icon className="size-3" /> Delete all
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {[...p.pdus].reverse().map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => p.onSelectPdu(p.selectedPdu === r.id ? null : r.id)}
                    className={cn('cursor-pointer border-t hover:bg-muted/50', p.selectedPdu === r.id && 'bg-sky-50')}
                  >
                    <td className={cn('px-3 py-1 font-semibold', r.result.ok ? 'text-emerald-600' : 'text-red-600')}>{r.result.ok ? 'Successful' : 'Failed'}</td>
                    <td className="px-2 py-1">{r.from}</td>
                    <td className="px-2 py-1">
                      {r.to} <span className="font-mono text-muted-foreground">{r.result.destination}</span>
                    </td>
                    <td className="px-2 py-1">
                      <span className="inline-flex items-center gap-1">
                        <Square kind={r.proto.toUpperCase()} /> {r.proto === 'tcp' ? `TCP ${r.port}` : 'ICMP'}
                      </span>
                    </td>
                    <td className="max-w-md truncate px-2 py-1 text-muted-foreground" colSpan={2} title={r.result.reason || r.result.path.join(' -> ')}>
                      {r.result.ok ? r.result.path.join(' -> ') : r.result.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <div className="min-h-0 overflow-auto border-r">
            {p.events.length === 0 ? (
              <p className="p-3 text-xs text-muted-foreground">
                Simulation mode: send a PDU and step through every frame. Each envelope on the canvas is one frame on one cable.
              </p>
            ) : (
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-muted/80 text-left text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1 font-medium">#</th>
                    <th className="px-2 py-1 font-medium">Last device</th>
                    <th className="px-2 py-1 font-medium">At device</th>
                    <th className="px-2 py-1 font-medium">Type</th>
                    <th className="px-2 py-1 font-medium">Info</th>
                  </tr>
                </thead>
                <tbody>
                  {p.events.map((e, i) => (
                    <tr
                      key={e.id}
                      onClick={() => {
                        p.onPlay(false)
                        p.onIndex(i)
                      }}
                      className={cn('cursor-pointer border-t hover:bg-muted/50', i === p.index && 'bg-sky-100', i > p.index && 'opacity-40')}
                    >
                      <td className="px-2 py-0.5 tabular-nums">{i + 1}</td>
                      <td className="px-2 py-0.5">{e.fromDevice}</td>
                      <td className="px-2 py-0.5">{e.toDevice}</td>
                      <td className="px-2 py-0.5">
                        <span className="inline-flex items-center gap-1">
                          <Square kind={e.kind} /> {e.kind}
                        </span>
                      </td>
                      <td className={cn('max-w-xs truncate px-2 py-0.5', e.status === 'dropped' ? 'text-red-600' : 'text-muted-foreground')}>{e.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="min-h-0 overflow-auto p-3 text-xs">{current ? <PduDetails e={current} /> : null}</div>
        </div>
      )}
    </div>
  )
}

function PduDetails({ e }: { e: SimEvent }) {
  const layers: [string, Record<string, unknown> | undefined][] = [
    ['Layer 2: Ethernet II', e.layers.l2],
    ['Layer 2.5: ARP', e.layers.arp],
    ['Layer 3: IPv4', e.layers.l3],
    ['Layer 4: ICMP', e.layers.icmp],
    ['Layer 4: TCP', e.layers.tcp],
  ]
  return (
    <div className="space-y-2">
      <div className="font-semibold">
        {e.fromDevice !== e.toDevice ? (
          <>
            {e.fromDevice} <span className="font-mono text-muted-foreground">{shortPort(e.fromPort)}</span> to {e.toDevice}{' '}
            <span className="font-mono text-muted-foreground">{shortPort(e.toPort)}</span>
          </>
        ) : (
          <>At {e.toDevice}</>
        )}
      </div>
      <div className={cn('rounded-md border px-2 py-1.5', e.status === 'dropped' ? 'border-red-200 bg-red-50 text-red-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900')}>
        <div className="font-medium">{e.status === 'dropped' ? 'Dropped' : `What ${e.toDevice} did`}</div>
        <div>{e.result || 'processed the frame'}</div>
      </div>
      {layers
        .filter(([, v]) => v)
        .map(([title, v]) => (
          <div key={title} className="rounded-md border bg-background">
            <div className="border-b bg-muted/50 px-2 py-0.5 font-semibold">{title}</div>
            <div className="grid grid-cols-[auto_1fr] gap-x-3 px-2 py-1 font-mono text-[11px]">
              {Object.entries(v!)
                .filter(([, val]) => val !== null && val !== undefined && !(Array.isArray(val) && !val.length))
                .map(([k, val]) => (
                  <div key={k} className="contents">
                    <span className="text-muted-foreground">{k}</span>
                    <span>{Array.isArray(val) ? val.join(', ') : String(val)}</span>
                  </div>
                ))}
            </div>
          </div>
        ))}
    </div>
  )
}
