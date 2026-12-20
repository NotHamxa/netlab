import { ArrowLeftIcon, GlobeIcon, Loader2Icon, NetworkIcon, PlusIcon, TerminalSquareIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { renameDevice, updateDevice } from '@/lib/topology'
import type { HostIp } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useDevices } from './DeviceContext'
import { AddressPair, CommitInput, Row, Toggle } from './fields'
import { Terminal } from './Terminal'

const COMMON_SERVICES = [
  { port: 80, label: 'HTTP' },
  { port: 443, label: 'HTTPS' },
  { port: 22, label: 'SSH' },
  { port: 21, label: 'FTP' },
  { port: 23, label: 'Telnet' },
  { port: 53, label: 'DNS' },
]

export function HostConfig({ device }: { device: string }) {
  const ctx = useDevices()
  const host = ctx.topology.devices[device]?.host
  const [custom, setCustom] = useState('')
  if (!host) return null
  const services = host.services
  const setServices = (next: { proto: 'tcp'; port: number }[]) =>
    ctx.setTopology(updateDevice(ctx.getTopology(), device, { host: { ...host, services: next } }))
  const rename = (v: string) => {
    if (!v) return
    try {
      ctx.setTopology(renameDevice(ctx.getTopology(), device, v))
      ctx.renameTerminal(device, v)
      ctx.onRenamed(device, v)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return (
    <div className="space-y-6 p-5">
      <Row label="Name">
        <CommitInput value={device} ariaLabel="Name" className="max-w-52" onCommit={rename} />
      </Row>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Services</h3>
        <p className="text-xs text-slate-500">TCP ports other devices can connect to.</p>
        <div className="grid grid-cols-2 gap-x-8">
          {COMMON_SERVICES.map((s) => (
            <label key={s.port} className="flex items-center gap-3 border-b border-slate-100 py-1.5 text-sm">
              <Toggle
                on={services.some((x) => x.port === s.port)}
                label={`${s.label} on`}
                onChange={(v) => setServices(v ? [...services, { proto: 'tcp', port: s.port }] : services.filter((x) => x.port !== s.port))}
              />
              {s.label}
              <span className="ml-auto text-xs text-slate-500">port {s.port}</span>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {services
            .filter((s) => !COMMON_SERVICES.some((c) => c.port === s.port))
            .map((s) => (
              <span key={s.port} className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs">
                port {s.port}
                <button aria-label={`Remove port ${s.port}`} onClick={() => setServices(services.filter((x) => x.port !== s.port))}>
                  <Trash2Icon className="size-3" />
                </button>
              </span>
            ))}
          <Input className="h-8 w-28" placeholder="Other port" aria-label="Other port" value={custom} onChange={(e) => setCustom(e.target.value)} />
          <Button
            size="sm"
            variant="outline"
            disabled={!/^\d+$/.test(custom) || Number(custom) < 1 || Number(custom) > 65535}
            onClick={() => {
              if (!services.some((s) => s.port === Number(custom))) setServices([...services, { proto: 'tcp', port: Number(custom) }])
              setCustom('')
            }}
          >
            <PlusIcon /> Add
          </Button>
        </div>
      </div>
    </div>
  )
}

const APPS = [
  { id: 'ip', label: 'IP Configuration', icon: NetworkIcon },
  { id: 'cmd', label: 'Command Prompt', icon: TerminalSquareIcon },
  { id: 'web', label: 'Web Browser', icon: GlobeIcon },
] as const
type AppId = (typeof APPS)[number]['id']

export function HostDesktop({ device }: { device: string }) {
  const [open, setOpen] = useState<AppId | null>(null)
  const app = APPS.find((a) => a.id === open)
  if (!app)
    return (
      <div className="flex gap-3 p-6">
        {APPS.map((a) => (
          <button key={a.id} onClick={() => setOpen(a.id)} className="flex w-36 flex-col items-center gap-2.5 rounded-lg p-3 text-center text-sm font-medium hover:bg-slate-100">
            <span className="flex size-14 items-center justify-center rounded-lg bg-sky-700 text-white">
              <a.icon className="size-7" />
            </span>
            {a.label}
          </button>
        ))}
      </div>
    )
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b bg-slate-50 px-2 py-1.5">
        <Button variant="ghost" size="xs" onClick={() => setOpen(null)}>
          <ArrowLeftIcon /> Desktop
        </Button>
        <span className="text-sm font-semibold">{app.label}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {open === 'ip' && <IpConfiguration device={device} />}
        {open === 'cmd' && <Terminal device={device} />}
        {open === 'web' && <WebBrowser device={device} />}
      </div>
    </div>
  )
}

function IpConfiguration({ device }: { device: string }) {
  const ctx = useDevices()
  const host = ctx.topology.devices[device]?.host
  if (!host) return null
  const set = (patch: Partial<HostIp>) => {
    const now = ctx.getTopology().devices[device]?.host
    if (now) ctx.setTopology(updateDevice(ctx.getTopology(), device, { host: { ...now, ip: { ...now.ip, ...patch } } }))
  }
  const dhcp = host.ip.dhcp
  const lease = ctx.leases[device]
  const failed = ctx.issues.find((i) => i.code === 'dhcp-failed' && i.path === `devices.${device}`)
  const shown = dhcp ? lease : host.ip
  const row = (label: string, key: 'gateway' | 'dns') => (
    <Row label={label}>
      <CommitInput
        value={shown?.[key] ?? ''}
        ariaLabel={label}
        disabled={dhcp}
        className="max-w-52 font-mono"
        onCommit={(v) => set({ [key]: v })}
      />
    </Row>
  )
  return (
    <div className="space-y-3 p-5">
      <div className="flex items-center gap-6 pb-1 text-sm">
        {[true, false].map((v) => (
          <label key={String(v)} className="flex items-center gap-2">
            <input type="radio" name={`ip-mode-${device}`} checked={dhcp === v} onChange={() => set({ dhcp: v })} /> {v ? 'DHCP' : 'Static'}
          </label>
        ))}
        {dhcp && (
          <span className={cn('flex items-center gap-1.5 text-xs', lease ? 'text-emerald-700' : failed ? 'text-red-700' : 'text-slate-500')}>
            {lease ? 'DHCP request successful.' : failed ? failed.message.replace(`${device}: `, '') : <><Loader2Icon className="size-3 animate-spin" /> Requesting an address</>}
          </span>
        )}
      </div>
      <AddressPair
        name={device}
        ip={shown?.address ?? ''}
        mask={shown?.mask ?? ''}
        ipLabel="IPv4 address"
        maskLabel="Subnet mask"
        disabled={dhcp}
        onCommit={(address, mask) => set({ address, mask: address ? mask : '' })}
      />
      {row('Default gateway', 'gateway')}
      {row('DNS server', 'dns')}
    </div>
  )
}

type Page = { url: string; ok: boolean; title: string; text: string }

function WebBrowser({ device }: { device: string }) {
  const ctx = useDevices()
  const [url, setUrl] = useState('http://')
  const [page, setPage] = useState<Page | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    const m = url.trim().match(/^(?:(https?):\/\/)?([^/:\s]+)(?::(\d+))?/i)
    if (!m) return setPage({ url, ok: false, title: 'Invalid address', text: 'Type an address such as http://10.0.3.10' })
    const port = m[3] ? Number(m[3]) : m[1]?.toLowerCase() === 'https' ? 443 : 80
    setBusy(true)
    try {
      const r = await api.pdu({ sessionId: ctx.sessionId, topology: ctx.getTopology(), from: device, to: m[2], proto: 'tcp', port })
      const server = Object.keys(ctx.getTopology().devices).find((d) => r.path[r.path.length - 1] === d) ?? m[2]
      setPage(
        r.ok
          ? { url, ok: true, title: `Welcome to ${server}`, text: `This page was served by ${r.destination} on port ${port}.` }
          : r.status === 'refused'
            ? { url, ok: false, title: 'Connection refused', text: `${r.destination} can be reached, but nothing is listening on port ${port}.` }
            : { url, ok: false, title: 'Request timed out', text: `No answer from ${r.destination} on port ${port}.` },
      )
    } catch (e) {
      setPage({ url, ok: false, title: 'Host not found', text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex h-full flex-col">
      <form
        className="flex gap-2 border-b p-2"
        onSubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <Input className="h-8 flex-1 font-mono text-sm" aria-label="URL" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />
        <Button type="submit" size="sm" disabled={busy}>
          Go
        </Button>
      </form>
      {page && (
        <div className="p-8">
          <h3 className={cn('text-xl font-semibold', !page.ok && 'text-slate-500')}>{page.title}</h3>
          <p className="mt-1 text-sm text-slate-600">{page.text}</p>
        </div>
      )}
    </div>
  )
}
