import { PlusIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PORTS, peerOf, shortPort } from '@/lib/topology'
import { cn } from '@/lib/utils'
import { useDevices } from './DeviceContext'
import { CommitInput, EquivalentCommands, Section, Toggle, nativeSelect } from './fields'

export function SwitchConfig({ device }: { device: string }) {
  const ctx = useDevices()
  const topo = ctx.topology
  const sw = topo.devices[device]?.switch
  const [vlan, setVlan] = useState({ id: '', name: '' })
  const [onlyCabled, setOnlyCabled] = useState(true)
  if (!sw) return null

  const run = async (cmds: string[]) => {
    try {
      const { outputs } = await ctx.runCommands(device, cmds)
      const errors = outputs.filter((o) => o.startsWith('%') && !o.includes('Creating vlan') && !o.includes('%LINK'))
      if (errors.length) toast.error(errors.join('\n'))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const vlans = Object.entries(sw.vlans).sort((a, b) => Number(a[0]) - Number(b[0]))
  const ports = PORTS.switch.filter((p) => !onlyCabled || peerOf(topo, device, p))

  return (
    <div className="space-y-5 p-4">
      <Section title="Global settings">
        <div className="flex items-center gap-2">
          <span className="w-24 text-xs text-muted-foreground">Hostname</span>
          <CommitInput value={device} onCommit={(v) => v && run([`hostname ${v}`])} className="max-w-48" ariaLabel="Hostname" />
        </div>
      </Section>

      <Section title="VLAN database">
        <div className="flex flex-wrap gap-1.5">
          {vlans.map(([id, name]) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs">
              <span className="font-mono font-semibold">{id}</span> {name}
              {id !== '1' && (
                <button aria-label={`Delete VLAN ${id}`} onClick={() => run([`no vlan ${id}`])} className="text-muted-foreground hover:text-red-600">
                  <Trash2Icon className="size-3" />
                </button>
              )}
            </span>
          ))}
        </div>
        <div className="flex gap-1.5">
          <Input className="h-7 w-20 text-xs" placeholder="VLAN #" value={vlan.id} onChange={(e) => setVlan({ ...vlan, id: e.target.value })} />
          <Input className="h-7 w-40 text-xs" placeholder="Name" value={vlan.name} onChange={(e) => setVlan({ ...vlan, name: e.target.value })} />
          <Button
            size="xs"
            variant="outline"
            className="h-7"
            disabled={!/^\d+$/.test(vlan.id)}
            onClick={() => {
              run([`vlan ${vlan.id}`, ...(vlan.name ? [`name ${vlan.name.replace(/\s+/g, '_')}`] : []), 'exit'])
              setVlan({ id: '', name: '' })
            }}
          >
            <PlusIcon /> Add VLAN
          </Button>
        </div>
      </Section>

      <Section
        title="Interfaces"
        action={
          <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <input type="checkbox" checked={onlyCabled} onChange={(e) => setOnlyCabled(e.target.checked)} /> cabled only
          </label>
        }
      >
        {ports.length === 0 && <p className="text-xs text-muted-foreground">No cabled ports yet.</p>}
        <div className="space-y-1">
          {ports.map((p) => {
            const sp = sw.ports[p]
            const peer = peerOf(topo, device, p)
            return (
              <div key={p} className="grid grid-cols-[110px_36px_84px_1fr] items-center gap-1.5">
                <div className="min-w-0">
                  <div className="font-mono text-xs font-medium">{shortPort(p)}</div>
                  <div className={cn('truncate text-[10px]', peer ? 'text-muted-foreground' : 'text-muted-foreground/60')}>
                    {peer ? `to ${peer.device} ${shortPort(peer.port)}` : 'not cabled'}
                  </div>
                </div>
                <Toggle on={!sp.shutdown} label={`${p} on`} onChange={(on) => run([`interface ${p}`, on ? 'no shutdown' : 'shutdown', 'exit'])} />
                <select
                  className={nativeSelect}
                  value={sp.mode}
                  aria-label={`${p} mode`}
                  onChange={(e) => run([`interface ${p}`, `switchport mode ${e.target.value}`, 'exit'])}
                >
                  <option value="access">Access</option>
                  <option value="trunk">Trunk</option>
                </select>
                {sp.mode === 'access' ? (
                  <select
                    className={nativeSelect}
                    value={String(sp.accessVlan)}
                    aria-label={`${p} VLAN`}
                    onChange={(e) => run([`interface ${p}`, `switchport access vlan ${e.target.value}`, 'exit'])}
                  >
                    {vlans.map(([id, name]) => (
                      <option key={id} value={id}>
                        VLAN {id} ({name})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="flex items-center gap-1">
                    <CommitInput
                      value={sp.allowedVlans}
                      ariaLabel={`${p} allowed VLANs`}
                      className="font-mono"
                      onCommit={(v) => run([`interface ${p}`, `switchport trunk allowed vlan ${v || 'all'}`, 'exit'])}
                    />
                    <span className="text-[10px] text-muted-foreground">native</span>
                    <CommitInput
                      value={String(sp.nativeVlan)}
                      ariaLabel={`${p} native VLAN`}
                      className="w-12 font-mono"
                      onCommit={(v) => v && run([`interface ${p}`, `switchport trunk native vlan ${v}`, 'exit'])}
                    />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </Section>

      <EquivalentCommands commands={ctx.equivalent(device)} />
    </div>
  )
}
