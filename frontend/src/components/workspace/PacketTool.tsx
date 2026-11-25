import { SendIcon, XIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api } from '@/lib/api'
import type { Topology, TraceResult } from '@/lib/types'
import { cn } from '@/lib/utils'

/** Packet Tracer style "simple PDU": send one packet with the simulator and show its path. */
export function PacketTool({
  topology,
  onResult,
  request,
}: {
  topology: Topology
  onResult: (r: TraceResult | null) => void
  /** set by the canvas Packet tool: fills the form and sends straight away */
  request?: { from: string; to: string; nonce: number } | null
}) {
  const devices = Object.keys(topology.nodes)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [proto, setProto] = useState<'icmp' | 'tcp'>('icmp')
  const [port, setPort] = useState('80')
  const [result, setResult] = useState<TraceResult | null>(null)
  const [busy, setBusy] = useState(false)

  const send = async (src = from, dst = to) => {
    if (!src || !dst) return toast.info('Pick a source and a destination')
    setBusy(true)
    try {
      const r = await api.trace(topology, src, dst, proto, proto === 'tcp' ? Number(port) : undefined)
      setResult(r)
      onResult(r)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!request) return
    setFrom(request.from)
    setTo(request.to)
    send(request.from, request.to)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.nonce])

  const clear = () => {
    setResult(null)
    onResult(null)
  }

  return (
    <div className="space-y-2 border-t bg-muted/30 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Send packet</span>
        <Select value={from} onValueChange={setFrom}>
          <SelectTrigger size="sm" className="w-28">
            <SelectValue placeholder="From" />
          </SelectTrigger>
          <SelectContent>
            {devices.map((d) => (
              <SelectItem key={d} value={d}>
                {d}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">to</span>
        <Input
          list="packet-targets"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder="device or IP"
          className="h-7 w-32 text-sm"
        />
        <datalist id="packet-targets">
          {devices.map((d) => (
            <option key={d} value={d} />
          ))}
        </datalist>
        <Select value={proto} onValueChange={(v) => setProto(v as 'icmp' | 'tcp')}>
          <SelectTrigger size="sm" className="w-24">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="icmp">ping</SelectItem>
            <SelectItem value="tcp">tcp</SelectItem>
          </SelectContent>
        </Select>
        {proto === 'tcp' && (
          <Input value={port} onChange={(e) => setPort(e.target.value)} className="h-7 w-20 font-mono text-sm" placeholder="port" />
        )}
        <Button size="sm" onClick={() => send()} disabled={busy}>
          <SendIcon /> Send
        </Button>
        {result && (
          <Button size="icon-sm" variant="ghost" onClick={clear} aria-label="Clear packet">
            <XIcon />
          </Button>
        )}
      </div>
      {result && (
        <div className={cn('rounded-md border px-3 py-2 text-xs', result.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-red-200 bg-red-50 text-red-900')}>
          <div className="font-medium">
            {result.ok ? 'Success' : 'Failed'}: {from} to {to} ({result.destination})
          </div>
          <div className="font-mono">
            request: {result.forward.join(' → ') || '-'}
            {result.reply.length > 0 && <> · reply: {result.reply.join(' → ')}</>}
          </div>
          {!result.ok && <div>{result.reason}</div>}
        </div>
      )}
    </div>
  )
}
