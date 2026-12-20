import { ArrowLeftIcon, GlobeIcon, NetworkIcon, PlusIcon, TerminalSquareIcon, Trash2Icon, WifiIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { classfulMask, renameDevice, updateDevice } from '@/lib/topology'
import type { HostIp } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useDevices } from './DeviceContext'
import { CommitInput, Section, Toggle } from './fields'
import { Terminal } from './Terminal'

const COMMON_SERVICES = [
  { port: 80, label: 'HTTP' },
  { port: 443, label: 'HTTPS' },
  { port: 22, label: 'SSH' },
  { port: 21, label: 'FTP' },
  { port: 23, label: 'Telnet' },
  { port: 53, label: 'DNS' },
]

function useHost(device: string) {
  const ctx = useDevices()
  const dev = ctx.topology.devices[device]
  const setIp = (patch: Partial<HostIp>) => {
    const d = ctx.getTopology().devices[device]
    if (!d?.host) return
    ctx.setTopology(updateDevice(ctx.getTopology(), device, { host: { ...d.host, ip: { ...d.host.ip, ...patch } } }))
  }
  return { ctx, dev, setIp }
}

export function HostConfig({ device }: { device: string }) {
  const { ctx, dev, setIp } = useHost(device)
  const [custom, setCustom] = useState('')
  if (!dev?.host) return null
  const services = dev.host.services
  const setServices = (next: { proto: 'tcp'; port: number }[]) =>
    ctx.setTopology(updateDevice(ctx.getTopology(), device, { host: { ...dev.host!, services: next } }))

  return (
    <div className="space-y-5 p-4">
      <Section title="Global settings">
        <div className="grid grid-cols-[110px_1fr] items-center gap-2 text-xs">
          <span className="text-muted-foreground">Display name</span>
          <CommitInput
            value={device}
            ariaLabel="Display name"
            className="max-w-48"
            onCommit={(v) => {
              try {
                ctx.setTopology(renameDevice(ctx.getTopology(), device, v))
                ctx.renameTerminal(device, v)
                ctx.onRenamed(device, v)
              } catch (e) {
                toast.error((e as Error).message)
              }
            }}
          />
          <span className="text-muted-foreground">Default gateway</span>
          <CommitInput value={dev.host.ip.gateway} ariaLabel="Gateway" className="max-w-48 font-mono" onCommit={(v) => setIp({ gateway: v })} />
          <span className="text-muted-foreground">DNS server</span>
          <CommitInput value={dev.host.ip.dns} ariaLabel="DNS server" className="max-w-48 font-mono" onCommit={(v) => setIp({ dns: v })} />
        </div>
      </Section>
      <Section title={dev.type === 'server' ? 'Services (listening TCP ports)' : 'Listening TCP ports'}>
        <div className="grid grid-cols-3 gap-2">
          {COMMON_SERVICES.map((s) => {
            const on = services.some((x) => x.port === s.port)
            return (
              <label key={s.port} className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs">
                <Toggle
                  on={on}
                  label={`${s.label} on`}
                  onChange={(v) => setServices(v ? [...services, { proto: 'tcp', port: s.port }] : services.filter((x) => x.port !== s.port))}
                />
                <span className="font-medium">{s.label}</span>
                <span className="ml-auto font-mono text-muted-foreground">{s.port}</span>
              </label>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {services
            .filter((s) => !COMMON_SERVICES.some((c) => c.port === s.port))
            .map((s) => (
              <span key={s.port} className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-xs">
                tcp/{s.port}
                <button aria-label={`Remove port ${s.port}`} onClick={() => setServices(services.filter((x) => x.port !== s.port))}>
                  <Trash2Icon className="size-3" />
                </button>
              </span>
            ))}
          <Input className="h-7 w-28 text-xs" placeholder="Other port" value={custom} onChange={(e) => setCustom(e.target.value)} />
          <Button
            size="xs"
            variant="outline"
            disabled={!/^\d+$/.test(custom) || Number(custom) > 65535}
            onClick={() => {
              if (!services.some((s) => s.port === Number(custom))) setServices([...services, { proto: 'tcp', port: Number(custom) }])
              setCustom('')
            }}
          >
            <PlusIcon /> Add
          </Button>
        </div>
      </Section>
    </div>
  )
}

type DesktopApp = 'home' | 'ipconfig' | 'cmd'

export function HostDesktop({ device }: { device: string }) {
  const [app, setApp] = useState<DesktopApp>('home')
  if (app === 'cmd') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <AppBar title="Command Prompt" onBack={() => setApp('home')} />
        <div className="min-h-0 flex-1">
          <Terminal device={device} />
        </div>
      </div>
    )
  }
  if (app === 'ipconfig') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <AppBar title="IP Configuration" onBack={() => setApp('home')} />
        <IpConfiguration device={device} />
      </div>
    )
  }
  const tiles = [
    { id: 'ipconfig' as const, label: 'IP Configuration', icon: NetworkIcon, enabled: true },
    { id: 'cmd' as const, label: 'Command Prompt', icon: TerminalSquareIcon, enabled: true },
    { id: 'home' as const, label: 'Web Browser', icon: GlobeIcon, enabled: false },
    { id: 'home' as const, label: 'PC Wireless', icon: WifiIcon, enabled: false },
  ]
  return (
    <div className="grid grid-cols-4 gap-4 p-6">
      {tiles.map((t) => (
        <button
          key={t.label}
          disabled={!t.enabled}
          onClick={() => setApp(t.id)}
          className="flex flex-col items-center gap-2 rounded-lg p-3 text-center text-xs font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
          title={t.enabled ? t.label : 'Coming in a later version'}
        >
          <span className={cn('flex size-14 items-center justify-center rounded-xl text-white shadow', t.enabled ? 'bg-sky-600' : 'bg-slate-400')}>
            <t.icon className="size-7" />
          </span>
          {t.label}
        </button>
      ))}
    </div>
  )
}

function AppBar({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="flex items-center gap-2 border-b bg-muted/40 px-2 py-1.5">
      <Button variant="ghost" size="icon-xs" onClick={onBack} aria-label="Back to desktop">
        <ArrowLeftIcon />
      </Button>
      <span className="text-sm font-semibold">{title}</span>
    </div>
  )
}

function IpConfiguration({ device }: { device: string }) {
  const { dev, setIp } = useHost(device)
  if (!dev?.host) return null
  const ip = dev.host.ip
  const row = (label: string, key: keyof HostIp, placeholder: string) => (
    <div className="grid grid-cols-[140px_1fr] items-center gap-3">
      <Label className="text-xs">{label}</Label>
      <CommitInput
        value={ip[key]}
        placeholder={placeholder}
        ariaLabel={label}
        className="h-8 max-w-60 font-mono text-sm"
        onCommit={(v) => setIp(key === 'address' && v && !ip.mask ? { address: v, mask: classfulMask(v) } : { [key]: v })}
      />
    </div>
  )
  return (
    <div className="space-y-4 p-5">
      <div className="flex items-center gap-6 text-sm">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">IP configuration</span>
        <label className="flex items-center gap-1.5 text-muted-foreground" title="DHCP is coming in a later version">
          <input type="radio" disabled /> DHCP
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" checked readOnly /> Static
        </label>
      </div>
      {row('IPv4 Address', 'address', '10.0.1.10')}
      {row('Subnet Mask', 'mask', '255.255.255.0')}
      {row('Default Gateway', 'gateway', '10.0.1.1')}
      {row('DNS Server', 'dns', '0.0.0.0')}
      <p className="text-xs text-muted-foreground">
        Tip: like Packet Tracer, leaving the address field fills in the default (classful) mask; change it if your subnet is different.
      </p>
    </div>
  )
}
