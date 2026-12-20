import { PlusIcon, Trash2Icon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { adminUp, peerOf, shortPort } from '@/lib/topology'
import { useDevices } from './DeviceContext'
import { AddressPair, CommitInput, ConfigPages, Row, Toggle, nativeSelect, useRun, type Page } from './fields'

const Note = ({ children }: { children: ReactNode }) => <p className="text-xs text-slate-500">{children}</p>

const invertMask = (mask: string) => mask.split('.').map((p) => 255 - Number(p)).join('.')
const networkOf = (ip: string, mask: string) => {
  const m = mask.split('.').map(Number)
  return ip.split('.').map((p, i) => Number(p) & m[i]).join('.')
}

/** A removable line of configuration. */
function Line({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <div className="flex items-center gap-2 border-b border-slate-100 py-1 font-mono text-xs last:border-0">
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <Button variant="ghost" size="icon-xs" aria-label={`Remove ${text}`} title="Remove" onClick={onRemove}>
        <Trash2Icon />
      </Button>
    </div>
  )
}

/** Small "fill in and add" form. */
function AddForm({ fields, label, onAdd }: { fields: { key: string; placeholder: string; optional?: boolean }[]; label: string; onAdd: (v: Record<string, string>) => void }) {
  const [v, setV] = useState<Record<string, string>>({})
  const ready = fields.every((f) => f.optional || v[f.key]?.trim())
  return (
    <form
      className="flex flex-wrap gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (!ready) return
        onAdd(Object.fromEntries(fields.map((f) => [f.key, (v[f.key] ?? '').trim()])))
        setV({})
      }}
    >
      {fields.map((f) => (
        <Input key={f.key} aria-label={f.placeholder} placeholder={f.placeholder} value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} className="h-8 w-36 flex-1 font-mono text-xs" />
      ))}
      <Button type="submit" size="sm" variant="outline" disabled={!ready}>
        <PlusIcon /> {label}
      </Button>
    </form>
  )
}

export function RouterConfig({ device }: { device: string }) {
  const ctx = useDevices()
  const topo = ctx.topology
  const r = topo.devices[device]?.router
  const run = useRun(device)
  if (!r) return null

  const names = Object.keys(r.interfaces).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const physical = names.filter((n) => !n.includes('.'))
  const acls = Object.keys(r.acls)
  const isUp = (n: string) => {
    const phys = n.split('.')[0]
    const peer = peerOf(topo, device, phys)
    return !r.interfaces[n].shutdown && !!peer && adminUp(topo, device, phys) && adminUp(topo, peer.device, peer.port)
  }

  const interfacePage = (n: string): Page => {
    const i = r.interfaces[n]
    const sub = n.includes('.')
    const peer = peerOf(topo, device, n.split('.')[0])
    const setIp = (ip: string, mask: string) => run([`interface ${n}`, ip ? `ip address ${ip} ${mask}` : 'no ip address', 'exit'])
    return {
      id: n,
      label: shortPort(n),
      on: isUp(n),
      render: () => (
        <div className="space-y-3">
          <Note>{sub ? `Sub-interface for VLAN ${i.vlan ?? '?'} on ${shortPort(n.split('.')[0])}.` : peer ? `Connected to ${peer.device} ${shortPort(peer.port)}.` : 'No cable connected.'}</Note>
          <Row label="Port status">
            <Toggle on={!i.shutdown} label={`${n} on`} onChange={(on) => run([`interface ${n}`, on ? 'no shutdown' : 'shutdown', 'exit'])} />
            <span className="text-sm">{i.shutdown ? 'Off' : 'On'}</span>
          </Row>
          <AddressPair key={n} name={n} ip={i.ip} mask={i.mask} ipLabel="IPv4 address" maskLabel="Subnet mask" onCommit={setIp} />
          <Row label="DHCP relay to">
            <CommitInput value={i.helper ?? ''} placeholder="only if the server is elsewhere" ariaLabel="DHCP relay to" className="max-w-52 font-mono" onCommit={(v) => run([`interface ${n}`, v ? `ip helper-address ${v}` : 'no ip helper-address', 'exit'])} />
          </Row>
          {sub && (
            <Button size="sm" variant="outline" onClick={() => run([`no interface ${n}`])}>
              <Trash2Icon /> Delete sub-interface
            </Button>
          )}
        </div>
      ),
    }
  }

  const ospf = r.ospf
  const inOspf = (line: string) => run([`router ospf ${ospf?.processId ?? 1}`, line, 'exit'])

  return (
    <ConfigPages
      device={device}
      groups={[
        {
          title: 'Global',
          pages: [
            {
              id: 'settings',
              label: 'Settings',
              render: () => (
                <Row label="Hostname">
                  <CommitInput value={device} ariaLabel="Hostname" className="max-w-52" onCommit={(v) => v && run([`hostname ${v}`])} />
                </Row>
              ),
            },
          ],
        },
        {
          title: 'Interfaces',
          pages: [
            ...names.map(interfacePage),
            {
              id: 'add-sub',
              label: 'Add sub-interface',
              render: () => (
                <>
                  <Note>One sub-interface per VLAN lets a single cable route between VLANs.</Note>
                  <AddSub ports={physical} onAdd={(port, vlan) => run([`interface ${port}.${vlan}`, `encapsulation dot1Q ${vlan}`, 'exit'])} />
                </>
              ),
            },
          ],
        },
        {
          title: 'Routing',
          pages: [
            {
              id: 'static',
              label: 'Static routes',
              note: String(r.routes.length || ''),
              render: () => (
                <>
                  <Note>Tell the router where to send packets for networks it is not connected to.</Note>
                  <div>
                    {r.routes.map((rt) => (
                      <Line key={`${rt.network}${rt.mask}${rt.nextHop}`} text={`${rt.network} ${rt.mask} via ${rt.nextHop}`} onRemove={() => run([`no ip route ${rt.network} ${rt.mask} ${rt.nextHop}`])} />
                    ))}
                  </div>
                  <AddForm
                    label="Add route"
                    fields={[{ key: 'net', placeholder: 'Network' }, { key: 'mask', placeholder: 'Mask' }, { key: 'hop', placeholder: 'Next hop' }]}
                    onAdd={(v) => run([`ip route ${v.net} ${v.mask} ${v.hop}`])}
                  />
                </>
              ),
            },
            {
              id: 'ospf',
              label: 'OSPF',
              note: ospf ? 'on' : '',
              render: () => (
                <>
                  <Note>Routers that run OSPF tell each other which networks they have. A network is advertised only if it is listed here.</Note>
                  <Row label="OSPF process 1">
                    <Toggle on={!!ospf} label="OSPF on" onChange={(on) => run(on ? ['router ospf 1', 'exit'] : [`no router ospf ${ospf?.processId}`])} />
                  </Row>
                  {ospf && (
                    <>
                      <div>
                        {ospf.networks.map((n) => (
                          <Line key={`${n.network}${n.wildcard}`} text={`network ${n.network} ${n.wildcard} area ${n.area}`} onRemove={() => inOspf(`no network ${n.network} ${n.wildcard} area ${n.area}`)} />
                        ))}
                      </div>
                      <AddForm
                        label="Add network"
                        fields={[{ key: 'net', placeholder: 'Network' }, { key: 'wild', placeholder: 'Wildcard mask' }, { key: 'area', placeholder: 'Area (0)', optional: true }]}
                        onAdd={(v) => inOspf(`network ${v.net} ${v.wild} area ${v.area || '0'}`)}
                      />
                      <Row label="Router ID">
                        <CommitInput value={ospf.routerId} placeholder="automatic" ariaLabel="Router ID" className="max-w-52 font-mono" onCommit={(v) => inOspf(v ? `router-id ${v}` : 'no router-id')} />
                      </Row>
                    </>
                  )}
                </>
              ),
            },
          ],
        },
        {
          title: 'Services',
          pages: [
            {
              id: 'dhcp',
              label: 'DHCP server',
              note: String(Object.keys(r.dhcpPools).length || ''),
              render: () => (
                <>
                  <Note>Hands out addresses to PCs that are set to DHCP. Make one pool per subnet.</Note>
                  {Object.entries(r.dhcpPools).map(([name, p]) => {
                    const set = (line: string) => run([`ip dhcp pool ${name}`, line, 'exit'])
                    return (
                      <div key={name} className="space-y-2 rounded-md border p-3">
                        <div className="flex items-center justify-between text-sm font-medium">
                          {name}
                          <Button variant="ghost" size="icon-xs" aria-label={`Delete pool ${name}`} title="Delete pool" onClick={() => run([`no ip dhcp pool ${name}`])}>
                            <Trash2Icon />
                          </Button>
                        </div>
                        <AddressPair name={name} ip={p.network} mask={p.mask} ipLabel="Network" maskLabel="Subnet mask" onCommit={(net, mask) => set(net ? `network ${net} ${mask}` : 'no network')} />
                        <Row label="Default gateway">
                          <CommitInput value={p.defaultRouter} ariaLabel={`${name} gateway`} className="font-mono" onCommit={(v) => set(v ? `default-router ${v}` : 'no default-router')} />
                        </Row>
                        <Row label="DNS server">
                          <CommitInput value={p.dns} placeholder="optional" ariaLabel={`${name} DNS`} className="font-mono" onCommit={(v) => set(v ? `dns-server ${v}` : 'no dns-server')} />
                        </Row>
                      </div>
                    )
                  })}
                  <AddForm label="Add pool" fields={[{ key: 'name', placeholder: 'Pool name' }]} onAdd={(v) => run([`ip dhcp pool ${v.name.replace(/\s+/g, '_')}`, 'exit'])} />
                  <h4 className="pt-1 text-sm font-medium">Addresses to keep free</h4>
                  <div>
                    {r.dhcpExcluded.map((x) => (
                      <Line key={x.start + x.end} text={x.start === x.end ? x.start : `${x.start} to ${x.end}`} onRemove={() => run([`no ip dhcp excluded-address ${x.start} ${x.end}`])} />
                    ))}
                  </div>
                  <AddForm label="Exclude" fields={[{ key: 'start', placeholder: 'First address' }, { key: 'end', placeholder: 'Last (optional)', optional: true }]} onAdd={(v) => run([`ip dhcp excluded-address ${v.start} ${v.end}`.trim()])} />
                </>
              ),
            },
            {
              id: 'acl',
              label: 'Access lists',
              note: String(acls.length || ''),
              render: () => <AclPage device={device} run={run} names={names} acls={acls} />,
            },
          ],
        },
      ]}
    />
  )
}

function AddSub({ ports, onAdd }: { ports: string[]; onAdd: (port: string, vlan: string) => void }) {
  const [port, setPort] = useState(ports[0])
  const [vlan, setVlan] = useState('')
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (!/^\d+$/.test(vlan)) return
        onAdd(port, vlan)
        setVlan('')
      }}
    >
      <select className={nativeSelect} value={port} onChange={(e) => setPort(e.target.value)} aria-label="Interface">
        {ports.map((p) => (
          <option key={p} value={p}>
            {shortPort(p)}
          </option>
        ))}
      </select>
      <Input className="h-8 w-28" placeholder="VLAN number" aria-label="VLAN number" value={vlan} onChange={(e) => setVlan(e.target.value)} />
      <Button type="submit" size="sm" variant="outline" disabled={!/^\d+$/.test(vlan)}>
        <PlusIcon /> Add
      </Button>
    </form>
  )
}

const EMPTY_RULE = { acl: '', action: 'deny', proto: 'ip', src: 'any', dst: 'any', port: '' }

function AclPage({ device, run, names, acls }: { device: string; run: (c: string[]) => void; names: string[]; acls: string[] }) {
  const ctx = useDevices()
  const topo = ctx.topology
  const r = topo.devices[device].router!
  const [text, setText] = useState('')
  const [rule, setRule] = useState(EMPTY_RULE)
  useEffect(() => {
    let alive = true
    api
      .console({ sessionId: ctx.sessionId, topology: topo, device, line: 'show access-lists', state: { mode: 'priv' } })
      .then((res) => alive && setText(res.output))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [topo, device, ctx.sessionId])

  // places to choose from: every subnet and host of this network
  const places = [{ value: 'any', label: 'anywhere' }]
  const seen = new Set<string>()
  for (const d of Object.values(topo.devices))
    for (const i of Object.values(d.router?.interfaces ?? {})) {
      if (!i.ip || !i.mask) continue
      const value = `${networkOf(i.ip, i.mask)} ${invertMask(i.mask)}`
      if (!seen.has(value)) places.push({ value, label: `network ${networkOf(i.ip, i.mask)}` })
      seen.add(value)
    }
  for (const [name, d] of Object.entries(topo.devices)) {
    const ip = d.host?.ip.dhcp ? ctx.leases[name]?.address : d.host?.ip.address
    if (ip) places.push({ value: `host ${ip}`, label: `${name} (${ip})` })
  }
  const select = (key: 'action' | 'proto' | 'src' | 'dst', label: string, options: { value: string; label: string }[]) => (
    <label className="flex flex-col gap-0.5 text-xs text-slate-500">
      {label}
      <select className={`${nativeSelect} text-slate-900`} value={rule[key]} onChange={(e) => setRule({ ...rule, [key]: e.target.value })}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
  const plain = (...values: string[]) => values.map((value) => ({ value, label: value }))
  const number = rule.acl.trim() || acls.find((a) => /^1\d\d$/.test(a)) || '110'
  const hasPort = rule.proto === 'tcp' || rule.proto === 'udp'

  return (
    <div className="space-y-4">
      <Note>Rules are checked from top to bottom and the first match decides. Anything no rule matches is denied.</Note>
      <pre className="max-h-40 min-h-10 overflow-auto rounded-md border bg-slate-50 p-2 font-mono text-[11px] leading-snug">{text || 'No access lists yet.'}</pre>
      {acls.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {acls.map((a) => (
            <Button key={a} size="xs" variant="outline" onClick={() => run([/^\d+$/.test(a) ? `no access-list ${a}` : `no ip access-list ${r.acls[a].kind} ${a}`])}>
              <Trash2Icon /> Delete list {a}
            </Button>
          ))}
        </div>
      )}
      <form
        className="space-y-2 rounded-md border p-3"
        onSubmit={(e) => {
          e.preventDefault()
          run([`access-list ${number} ${rule.action} ${rule.proto} ${rule.src} ${rule.dst}${hasPort && rule.port ? ` eq ${rule.port}` : ''}`])
          setRule({ ...EMPTY_RULE, acl: rule.acl })
        }}
      >
        <div className="text-sm font-medium">Add a rule at the end of list</div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-0.5 text-xs text-slate-500">
            List number
            <Input className="h-8 w-20 text-slate-900" placeholder={number} value={rule.acl} onChange={(e) => setRule({ ...rule, acl: e.target.value })} title="100 to 199 for extended lists" />
          </label>
          {select('action', 'Action', plain('permit', 'deny'))}
          {select('proto', 'Protocol', plain('ip', 'tcp', 'udp', 'icmp'))}
          {select('src', 'From', places)}
          {select('dst', 'To', places)}
          {hasPort && (
            <label className="flex flex-col gap-0.5 text-xs text-slate-500">
              To port
              <Input className="h-8 w-20 text-slate-900" placeholder="any" value={rule.port} onChange={(e) => setRule({ ...rule, port: e.target.value })} />
            </label>
          )}
          <Button type="submit" size="sm" variant="outline">
            <PlusIcon /> Add rule
          </Button>
        </div>
      </form>
      {acls.length > 0 && (
        <div className="space-y-2">
          <div className="text-sm font-medium">Use the list on an interface</div>
          <Note>In filters packets arriving at the router on that interface, out filters packets leaving it.</Note>
          {names
            .filter((n) => r.interfaces[n].ip)
            .map((n) => (
              <Row key={n} label={shortPort(n)}>
                {(['in', 'out'] as const).map((dir) => {
                  const current = (dir === 'in' ? r.interfaces[n].aclIn : r.interfaces[n].aclOut) ?? ''
                  return (
                    <label key={dir} className="flex items-center gap-1.5 text-sm">
                      {dir}
                      <select
                        className={nativeSelect}
                        value={current}
                        onChange={(e) => run([`interface ${n}`, e.target.value ? `ip access-group ${e.target.value} ${dir}` : `no ip access-group ${current} ${dir}`, 'exit'])}
                      >
                        <option value="">none</option>
                        {[...new Set([...acls, ...(current ? [current] : [])])].map((a) => (
                          <option key={a}>{a}</option>
                        ))}
                      </select>
                    </label>
                  )
                })}
              </Row>
            ))}
        </div>
      )}
    </div>
  )
}
