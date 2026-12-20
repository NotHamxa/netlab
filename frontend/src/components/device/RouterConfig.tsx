import { PlusIcon, Trash2Icon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { classfulMask, peerOf, shortPort } from '@/lib/topology'
import { useDevices } from './DeviceContext'
import { CommitInput, EquivalentCommands, Section, Toggle, nativeSelect } from './fields'

export function RouterConfig({ device }: { device: string }) {
  const ctx = useDevices()
  const topo = ctx.topology
  const dev = topo.devices[device]
  const r = dev?.router
  const [aclText, setAclText] = useState('')
  const [newAcl, setNewAcl] = useState('')
  const [route, setRoute] = useState({ network: '', mask: '', nextHop: '' })
  const [sub, setSub] = useState({ parent: 'GigabitEthernet0/0', vlan: '' })

  useEffect(() => {
    let alive = true
    api
      .console({ sessionId: ctx.sessionId, topology: topo, device, line: 'show access-lists', state: { mode: 'priv' } })
      .then((res) => alive && setAclText(res.output))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [topo, device, ctx.sessionId])

  if (!r) return null

  const run = async (cmds: string[]) => {
    try {
      const { outputs } = await ctx.runCommands(device, cmds)
      const errors = outputs.filter((o) => o.includes('%') && !o.includes('%LINK') && !o.includes('%LINEPROTO'))
      if (errors.length) toast.error(errors.join('\n'))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const names = Object.keys(r.interfaces).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const acls = Object.keys(r.acls)

  return (
    <div className="space-y-5 p-4">
      <Section title="Global settings">
        <div className="flex items-center gap-2">
          <span className="w-24 text-xs text-muted-foreground">Hostname</span>
          <CommitInput value={device} onCommit={(v) => v && run([`hostname ${v}`])} className="max-w-48" ariaLabel="Hostname" />
        </div>
      </Section>

      <Section title="Interfaces">
        <div className="space-y-1.5">
          {names.map((n) => {
            const i = r.interfaces[n]
            const isSub = n.includes('.')
            const peer = isSub ? null : peerOf(topo, device, n)
            return (
              <div key={n} className={'grid grid-cols-[120px_36px_1fr_1fr_auto] items-center gap-1.5 ' + (isSub ? 'pl-3' : '')}>
                <div className="min-w-0">
                  <div className="truncate font-mono text-xs font-medium">{shortPort(n)}</div>
                  <div className="truncate text-[10px] text-muted-foreground">
                    {isSub ? `dot1Q ${i.vlan ?? '?'}` : peer ? `to ${peer.device} ${shortPort(peer.port)}` : 'not cabled'}
                  </div>
                </div>
                <Toggle on={!i.shutdown} label={`${n} on`} onChange={(on) => run([`interface ${n}`, on ? 'no shutdown' : 'shutdown', 'exit'])} />
                <CommitInput
                  value={i.ip}
                  placeholder="IP address"
                  ariaLabel={`${n} IP`}
                  className="font-mono"
                  onCommit={(v) =>
                    v ? run([`interface ${n}`, `ip address ${v} ${i.mask || classfulMask(v)}`, 'exit']) : run([`interface ${n}`, 'no ip address', 'exit'])
                  }
                />
                <CommitInput
                  value={i.mask}
                  placeholder="Subnet mask"
                  ariaLabel={`${n} mask`}
                  className="font-mono"
                  onCommit={(v) => i.ip && v && run([`interface ${n}`, `ip address ${i.ip} ${v}`, 'exit'])}
                />
                {isSub ? (
                  <Button variant="ghost" size="icon-xs" aria-label={`Remove ${n}`} onClick={() => run([`no interface ${n}`])}>
                    <Trash2Icon />
                  </Button>
                ) : (
                  <span className="w-6" />
                )}
              </div>
            )
          })}
        </div>
        <div className="flex items-center gap-1.5 pt-1">
          <span className="text-xs text-muted-foreground">Sub-interface</span>
          <select className={nativeSelect} value={sub.parent} onChange={(e) => setSub({ ...sub, parent: e.target.value })} aria-label="Parent interface">
            {names.filter((n) => !n.includes('.')).map((n) => (
              <option key={n} value={n}>
                {shortPort(n)}
              </option>
            ))}
          </select>
          <Input className="h-7 w-20 text-xs" placeholder="VLAN" value={sub.vlan} onChange={(e) => setSub({ ...sub, vlan: e.target.value })} />
          <Button
            size="xs"
            variant="outline"
            disabled={!/^\d+$/.test(sub.vlan)}
            onClick={() => {
              run([`interface ${sub.parent}.${sub.vlan}`, `encapsulation dot1Q ${sub.vlan}`, 'exit'])
              setSub({ ...sub, vlan: '' })
            }}
          >
            <PlusIcon /> Add
          </Button>
        </div>
      </Section>

      <Section title="Static routes">
        {r.routes.length === 0 && <p className="text-xs text-muted-foreground">No static routes. The router only knows its connected networks.</p>}
        {r.routes.map((rt) => (
          <div key={`${rt.network}-${rt.mask}-${rt.nextHop}`} className="flex items-center gap-2 font-mono text-xs">
            <span className="flex-1">
              ip route {rt.network} {rt.mask} {rt.nextHop}
            </span>
            <Button variant="ghost" size="icon-xs" aria-label="Remove route" onClick={() => run([`no ip route ${rt.network} ${rt.mask} ${rt.nextHop}`])}>
              <Trash2Icon />
            </Button>
          </div>
        ))}
        <div className="grid grid-cols-[1fr_1fr_1fr_auto] gap-1.5">
          <Input className="h-7 font-mono text-xs" placeholder="Network" value={route.network} onChange={(e) => setRoute({ ...route, network: e.target.value })} />
          <Input className="h-7 font-mono text-xs" placeholder="Mask" value={route.mask} onChange={(e) => setRoute({ ...route, mask: e.target.value })} />
          <Input className="h-7 font-mono text-xs" placeholder="Next hop" value={route.nextHop} onChange={(e) => setRoute({ ...route, nextHop: e.target.value })} />
          <Button
            size="xs"
            variant="outline"
            className="h-7"
            disabled={!route.network || !route.mask || !route.nextHop}
            onClick={() => {
              run([`ip route ${route.network} ${route.mask} ${route.nextHop}`])
              setRoute({ network: '', mask: '', nextHop: '' })
            }}
          >
            <PlusIcon /> Add
          </Button>
        </div>
      </Section>

      <Section title="Access lists (ACLs)">
        <pre className="max-h-40 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-[11px] leading-snug">
          {aclText || 'No access lists. Every ACL ends with an implicit "deny any".'}
        </pre>
        <div className="flex gap-1.5">
          <Input
            className="h-7 font-mono text-xs"
            placeholder="access-list 110 deny tcp 10.0.1.0 0.0.0.255 host 10.0.3.10 eq 22"
            value={newAcl}
            onChange={(e) => setNewAcl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && newAcl.trim()) {
                run([newAcl.trim()])
                setNewAcl('')
              }
            }}
          />
          <Button
            size="xs"
            variant="outline"
            className="h-7"
            disabled={!newAcl.trim()}
            onClick={() => {
              run([newAcl.trim()])
              setNewAcl('')
            }}
          >
            <PlusIcon /> Add line
          </Button>
        </div>
        {acls.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap gap-1.5">
              {acls.map((a) => (
                <Button
                  key={a}
                  size="xs"
                  variant="outline"
                  onClick={() => run([/^\d+$/.test(a) ? `no access-list ${a}` : `no ip access-list ${r.acls[a].kind} ${a}`])}
                >
                  <Trash2Icon /> Delete ACL {a}
                </Button>
              ))}
            </div>
            <div className="text-[11px] font-medium text-muted-foreground">Apply to interfaces</div>
            {names
              .filter((n) => r.interfaces[n].ip)
              .map((n) => {
                const i = r.interfaces[n]
                return (
                  <div key={n} className="flex items-center gap-2 text-xs">
                    <span className="w-20 font-mono">{shortPort(n)}</span>
                    {(['in', 'out'] as const).map((dir) => {
                      const current = (dir === 'in' ? i.aclIn : i.aclOut) ?? ''
                      return (
                        <label key={dir} className="flex items-center gap-1">
                          {dir}
                          <select
                            className={nativeSelect}
                            value={current}
                            onChange={(e) =>
                              run([
                                `interface ${n}`,
                                e.target.value ? `ip access-group ${e.target.value} ${dir}` : `no ip access-group ${current} ${dir}`,
                                'exit',
                              ])
                            }
                          >
                            <option value="">none</option>
                            {acls.map((a) => (
                              <option key={a} value={a}>
                                {a}
                              </option>
                            ))}
                          </select>
                        </label>
                      )
                    })}
                  </div>
                )
              })}
          </div>
        )}
      </Section>

      <EquivalentCommands commands={ctx.equivalent(device)} />
    </div>
  )
}
