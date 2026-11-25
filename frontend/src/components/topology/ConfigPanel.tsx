import { ArrowDownIcon, ArrowUpIcon, MonitorIcon, NetworkIcon, PlusIcon, RouterIcon, Trash2Icon, UnplugIcon, XIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  DEVICE_PREFIX,
  NET_PREFIX,
  attached,
  disconnect,
  parseId,
  removeDevice,
  removeNetwork,
  renameDevice,
  renameNetwork,
  updateDevice,
  updateNetwork,
} from '@/lib/topology'
import type { Device, FirewallRule, Topology } from '@/lib/types'

type Props = {
  topology: Topology
  selected: string
  onChange: (t: Topology) => void
  onSelect: (id: string | null) => void
  readOnly?: boolean
}

/** Text input that commits on blur / Enter, so typing does not fight with validation. */
function CommitInput({
  value,
  onCommit,
  placeholder,
  className,
  disabled,
  type = 'text',
}: {
  value: string
  onCommit: (v: string) => void
  placeholder?: string
  className?: string
  disabled?: boolean
  type?: string
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <Input
      value={draft}
      type={type}
      disabled={disabled}
      placeholder={placeholder}
      className={className}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
        {action}
      </div>
      {children}
    </div>
  )
}

const Empty = ({ children }: { children: ReactNode }) => (
  <p className="rounded-md border border-dashed p-3 text-center text-xs text-muted-foreground">{children}</p>
)

export function ConfigPanel({ topology, selected, onChange, onSelect, readOnly }: Props) {
  if (selected.startsWith('cable:') || selected.startsWith('link:')) {
    const [kind, a, b] = selected.split(':')
    const network = kind === 'link' ? a : b
    const ends = attached(topology, network)
    return (
      <PanelShell icon={<UnplugIcon className="size-4" />} title={kind === 'link' ? `Cable ${a}` : `Cable ${a} - ${b}`} onClose={() => onSelect(null)}>
        <div className="space-y-4 p-4 text-sm">
          {kind === 'link' && (
            <Section title="Point-to-point cable">
              <Label className="text-xs">Subnet (optional, used for validation)</Label>
              <CommitInput
                disabled={readOnly}
                value={topology.networks[network]?.subnet ?? ''}
                placeholder="10.0.12.0/30"
                onCommit={(v) => onChange(updateNetwork(topology, network, { subnet: v || null }))}
              />
            </Section>
          )}
          <Section title={kind === 'link' ? 'Ends (IP on each side)' : 'Device end'}>
            {ends
              .filter((e) => kind === 'link' || e.device === a)
              .map((e) => (
                <div key={e.device} className="flex items-center gap-2">
                  <button className="w-16 shrink-0 truncate text-left font-medium hover:underline" onClick={() => onSelect(DEVICE_PREFIX + e.device)}>
                    {e.device}
                  </button>
                  <CommitInput
                    disabled={readOnly}
                    className="font-mono text-xs"
                    value={e.ip ?? ''}
                    placeholder={kind === 'link' ? '10.0.12.1/30' : '10.0.1.10/24'}
                    onCommit={(v) => {
                      const d = topology.nodes[e.device]
                      onChange(
                        updateDevice(topology, e.device, {
                          interfaces: d.interfaces.map((i) => (i.network === network ? { ...i, ip: v.trim() || null } : i)),
                        }),
                      )
                    }}
                  />
                </div>
              ))}
          </Section>
          {!readOnly && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                onChange(kind === 'link' ? removeNetwork(topology, a) : disconnect(topology, a, b))
                onSelect(null)
              }}
            >
              <UnplugIcon /> Remove cable
            </Button>
          )}
        </div>
      </PanelShell>
    )
  }

  const { type, name } = parseId(selected)
  if (type === 'network') {
    const net = topology.networks[name]
    if (!net) return null
    return (
      <PanelShell icon={<NetworkIcon className="size-4 text-emerald-700" />} title={name} subtitle="Switch / LAN" onClose={() => onSelect(null)}>
        <div className="space-y-5 p-4">
          <Section title="Name">
            <CommitInput
              disabled={readOnly}
              value={name}
              onCommit={(v) => {
                try {
                  onChange(renameNetwork(topology, name, v.trim()))
                  onSelect(NET_PREFIX + v.trim())
                } catch (e) {
                  toast.error((e as Error).message)
                }
              }}
            />
          </Section>
          <Section title="Subnet">
            <CommitInput
              disabled={readOnly}
              value={net.subnet ?? ''}
              placeholder="10.0.1.0/24"
              onCommit={(v) => onChange(updateNetwork(topology, name, { subnet: v.trim() || null }))}
            />
            <p className="text-xs text-muted-foreground">Every device on this LAN should have an address in this subnet.</p>
          </Section>
          <Section title={`Connected (${attached(topology, name).length})`}>
            {attached(topology, name).length === 0 && <Empty>Use the Cable tool to connect devices.</Empty>}
            {attached(topology, name).map((e) => (
              <button
                key={e.device}
                className="flex w-full justify-between rounded-md border px-3 py-2 text-sm hover:bg-muted"
                onClick={() => onSelect(DEVICE_PREFIX + e.device)}
              >
                <span className="font-medium">{e.device}</span>
                <span className="font-mono text-xs text-muted-foreground">{e.ip || 'no IP'}</span>
              </button>
            ))}
          </Section>
          {!readOnly && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                onChange(removeNetwork(topology, name))
                onSelect(null)
              }}
            >
              <Trash2Icon /> Delete switch
            </Button>
          )}
        </div>
      </PanelShell>
    )
  }

  const device = topology.nodes[name]
  if (!device) return null
  return <DevicePanel {...{ topology, name, device, onChange, onSelect, readOnly }} />
}

function PanelShell({
  icon,
  title,
  subtitle,
  onClose,
  children,
}: {
  icon: ReactNode
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-4 py-3">
        {icon}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{title}</div>
          {subtitle && <div className="text-xs text-muted-foreground">{subtitle}</div>}
        </div>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close">
          <XIcon />
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">{children}</ScrollArea>
    </div>
  )
}

function DevicePanel({
  topology,
  name,
  device,
  onChange,
  onSelect,
  readOnly,
}: {
  topology: Topology
  name: string
  device: Device
  onChange: (t: Topology) => void
  onSelect: (id: string | null) => void
  readOnly?: boolean
}) {
  const patch = (p: Partial<Device>) => onChange(updateDevice(topology, name, p))
  const isRouter = device.kind === 'router'

  return (
    <PanelShell
      icon={isRouter ? <RouterIcon className="size-4 text-amber-700" /> : <MonitorIcon className="size-4 text-sky-700" />}
      title={name}
      subtitle={isRouter ? 'Router (forwards packets)' : 'Host (does not forward)'}
      onClose={() => onSelect(null)}
    >
      <div className="space-y-4 p-4">
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label className="text-xs">Name</Label>
            <CommitInput
              disabled={readOnly}
              value={name}
              onCommit={(v) => {
                try {
                  onChange(renameDevice(topology, name, v.trim()))
                  onSelect(DEVICE_PREFIX + v.trim())
                } catch (e) {
                  toast.error((e as Error).message)
                }
              }}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Type</Label>
            <Select disabled={readOnly} value={device.kind} onValueChange={(v) => patch({ kind: v as Device['kind'] })}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="host">Host</SelectItem>
                <SelectItem value="router">Router</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <Tabs defaultValue="interfaces">
          <TabsList className="w-full">
            <TabsTrigger value="interfaces">IP</TabsTrigger>
            <TabsTrigger value="routes">Routes</TabsTrigger>
            <TabsTrigger value="firewall">Firewall</TabsTrigger>
            <TabsTrigger value="services">Services</TabsTrigger>
          </TabsList>

          <TabsContent value="interfaces" className="space-y-3 pt-2">
            {device.interfaces.length === 0 && <Empty>Not connected. Use the Cable tool to plug this device in.</Empty>}
            {device.interfaces.map((iface, i) => {
              const net = topology.networks[iface.network]
              return (
                <div key={iface.network} className="space-y-1.5 rounded-md border p-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      {iface.network}
                      <Badge variant="secondary" className="text-[10px]">
                        {net?.kind === 'link' ? 'cable' : 'switch'}
                      </Badge>
                    </div>
                    {!readOnly && (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Disconnect"
                        onClick={() => onChange(disconnect(topology, name, iface.network))}
                      >
                        <UnplugIcon />
                      </Button>
                    )}
                  </div>
                  <CommitInput
                    disabled={readOnly}
                    className="font-mono"
                    value={iface.ip ?? ''}
                    placeholder="10.0.1.10/24"
                    onCommit={(v) =>
                      patch({ interfaces: device.interfaces.map((x, j) => (j === i ? { ...x, ip: v.trim() || null } : x)) })
                    }
                  />
                  {net?.subnet && <p className="text-[11px] text-muted-foreground">Network subnet: {net.subnet}</p>}
                </div>
              )
            })}
            <p className="text-[11px] text-muted-foreground">Format: address/prefix, e.g. 192.168.1.10/24</p>
          </TabsContent>

          <TabsContent value="routes" className="space-y-2 pt-2">
            <Section
              title="Static routes"
              action={
                !readOnly && (
                  <Button size="xs" variant="outline" onClick={() => patch({ routes: [...device.routes, { to: '', via: '' }] })}>
                    <PlusIcon /> Add
                  </Button>
                )
              }
            >
              {device.routes.length === 0 && (
                <Empty>{isRouter ? 'Add routes for networks this router is not connected to.' : 'Hosts usually need one default route to their gateway.'}</Empty>
              )}
              {device.routes.map((route, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <CommitInput
                    disabled={readOnly}
                    className="font-mono text-xs"
                    value={route.to}
                    placeholder="default or 10.0.2.0/24"
                    onCommit={(v) => patch({ routes: device.routes.map((r, j) => (j === i ? { ...r, to: v.trim() } : r)) })}
                  />
                  <span className="text-xs text-muted-foreground">via</span>
                  <CommitInput
                    disabled={readOnly}
                    className="font-mono text-xs"
                    value={route.via}
                    placeholder="10.0.1.1"
                    onCommit={(v) => patch({ routes: device.routes.map((r, j) => (j === i ? { ...r, via: v.trim() } : r)) })}
                  />
                  {!readOnly && (
                    <Button variant="ghost" size="icon-xs" aria-label="Remove route" onClick={() => patch({ routes: device.routes.filter((_, j) => j !== i) })}>
                      <Trash2Icon />
                    </Button>
                  )}
                </div>
              ))}
            </Section>
          </TabsContent>

          <TabsContent value="firewall" className="space-y-2 pt-2">
            <FirewallEditor rules={device.firewall} readOnly={readOnly} onChange={(firewall) => patch({ firewall })} />
          </TabsContent>

          <TabsContent value="services" className="space-y-2 pt-2">
            <Section title="Listening TCP ports">
              <div className="flex flex-wrap gap-1.5">
                {device.services.length === 0 && <Empty>No services. Add a port to make this device a server.</Empty>}
                {device.services.map((s, i) => (
                  <Badge key={s.port} variant="outline" className="gap-1 font-mono">
                    tcp/{s.port}
                    {!readOnly && (
                      <button aria-label={`Remove port ${s.port}`} onClick={() => patch({ services: device.services.filter((_, j) => j !== i) })}>
                        <XIcon className="size-3" />
                      </button>
                    )}
                  </Badge>
                ))}
              </div>
              {!readOnly && (
                <CommitInput
                  type="number"
                  value=""
                  placeholder="Add port, e.g. 80, then Enter"
                  onCommit={(v) => {
                    const port = Number(v)
                    if (!port || port > 65535 || device.services.some((s) => s.port === port)) return
                    patch({ services: [...device.services, { proto: 'tcp', port }] })
                  }}
                />
              )}
            </Section>
          </TabsContent>
        </Tabs>

        {!readOnly && (
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              onChange(removeDevice(topology, name))
              onSelect(null)
            }}
          >
            <Trash2Icon /> Delete {name}
          </Button>
        )}
      </div>
    </PanelShell>
  )
}

function FirewallEditor({ rules, onChange, readOnly }: { rules: FirewallRule[]; onChange: (r: FirewallRule[]) => void; readOnly?: boolean }) {
  const set = (i: number, p: Partial<FirewallRule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...p } : r)))
  const move = (i: number, d: number) => {
    const next = [...rules]
    ;[next[i], next[i + d]] = [next[i + d], next[i]]
    onChange(next)
  }
  const pick = <T extends string>(value: T, options: T[], onPick: (v: T) => void) => (
    <Select disabled={readOnly} value={value} onValueChange={(v) => onPick(v as T)}>
      <SelectTrigger size="sm" className="w-full text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {o}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
  return (
    <Section
      title="Rules (first match wins)"
      action={
        !readOnly && (
          <Button size="xs" variant="outline" onClick={() => onChange([...rules, { chain: 'FORWARD', action: 'DROP', proto: 'tcp', src: '', dst: '', dport: null }])}>
            <PlusIcon /> Add
          </Button>
        )
      }
    >
      {rules.length === 0 && <Empty>No rules: everything is allowed.</Empty>}
      {rules.map((rule, i) => (
        <div key={i} className="space-y-1.5 rounded-md border p-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Rule {i + 1}</span>
            {!readOnly && (
              <div className="flex">
                <Button variant="ghost" size="icon-xs" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                  <ArrowUpIcon />
                </Button>
                <Button variant="ghost" size="icon-xs" disabled={i === rules.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
                  <ArrowDownIcon />
                </Button>
                <Button variant="ghost" size="icon-xs" onClick={() => onChange(rules.filter((_, j) => j !== i))} aria-label="Remove rule">
                  <Trash2Icon />
                </Button>
              </div>
            )}
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {pick(rule.chain, ['FORWARD', 'INPUT', 'OUTPUT'], (chain) => set(i, { chain }))}
            {pick(rule.action, ['DROP', 'REJECT', 'ACCEPT'], (action) => set(i, { action }))}
            {pick(rule.proto, ['all', 'tcp', 'udp', 'icmp'], (proto) => set(i, { proto }))}
          </div>
          <div className="grid grid-cols-[1fr_1fr_70px] gap-1.5">
            <CommitInput disabled={readOnly} className="font-mono text-xs" value={rule.src ?? ''} placeholder="src any" onCommit={(v) => set(i, { src: v.trim() || null })} />
            <CommitInput disabled={readOnly} className="font-mono text-xs" value={rule.dst ?? ''} placeholder="dst any" onCommit={(v) => set(i, { dst: v.trim() || null })} />
            <CommitInput
              disabled={readOnly || !(rule.proto === 'tcp' || rule.proto === 'udp')}
              className="font-mono text-xs"
              value={rule.dport ? String(rule.dport) : ''}
              placeholder="port"
              onCommit={(v) => set(i, { dport: Number(v) || null })}
            />
          </div>
        </div>
      ))}
    </Section>
  )
}
