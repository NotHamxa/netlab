import { PlusIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PORTS, adminUp, peerOf, shortPort } from '@/lib/topology'
import { useDevices } from './DeviceContext'
import { CommitInput, ConfigPages, Row, Toggle, nativeSelect, useRun, type Page } from './fields'

export function SwitchConfig({ device }: { device: string }) {
  const ctx = useDevices()
  const topo = ctx.topology
  const sw = topo.devices[device]?.switch
  const run = useRun(device)
  const [vlan, setVlan] = useState({ id: '', name: '' })
  const [all, setAll] = useState(false)
  if (!sw) return null

  const vlans = Object.entries(sw.vlans).sort((a, b) => Number(a[0]) - Number(b[0]))
  const ports = PORTS.switch.filter((p) => all || peerOf(topo, device, p))

  const portPage = (p: string): Page => {
    const sp = sw.ports[p]
    const peer = peerOf(topo, device, p)
    const set = (line: string) => run([`interface ${p}`, line, 'exit'])
    return {
      id: p,
      label: shortPort(p),
      note: sp.mode === 'trunk' ? 'trunk' : `VLAN ${sp.accessVlan}`,
      on: !!peer && adminUp(topo, device, p) && adminUp(topo, peer.device, peer.port),
      render: () => (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">{peer ? `Connected to ${peer.device} ${shortPort(peer.port)}.` : 'No cable connected.'}</p>
          <Row label="Port status">
            <Toggle on={!sp.shutdown} label={`${p} on`} onChange={(on) => set(on ? 'no shutdown' : 'shutdown')} />
            <span className="text-sm">{sp.shutdown ? 'Off' : 'On'}</span>
          </Row>
          <Row label="Mode">
            <select className={nativeSelect} value={sp.mode} aria-label="Mode" onChange={(e) => set(`switchport mode ${e.target.value}`)}>
              <option value="access">Access (one VLAN, for PCs)</option>
              <option value="trunk">Trunk (many VLANs, for switches and routers)</option>
            </select>
          </Row>
          {sp.mode === 'access' ? (
            <Row label="VLAN">
              <select className={nativeSelect} value={String(sp.accessVlan)} aria-label="VLAN" onChange={(e) => set(`switchport access vlan ${e.target.value}`)}>
                {!sw.vlans[String(sp.accessVlan)] && <option value={String(sp.accessVlan)}>{sp.accessVlan} (deleted)</option>}
                {vlans.map(([id, name]) => (
                  <option key={id} value={id}>
                    {id} ({name})
                  </option>
                ))}
              </select>
            </Row>
          ) : (
            <>
              <Row label="Allowed VLANs">
                <CommitInput value={sp.allowedVlans} ariaLabel="Allowed VLANs" className="max-w-44 font-mono" onCommit={(v) => set(`switchport trunk allowed vlan ${v || 'all'}`)} />
              </Row>
              <Row label="Native VLAN">
                <CommitInput value={String(sp.nativeVlan)} ariaLabel="Native VLAN" className="max-w-20 font-mono" onCommit={(v) => v && set(`switchport trunk native vlan ${v}`)} />
              </Row>
            </>
          )}
        </div>
      ),
    }
  }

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
            {
              id: 'vlans',
              label: 'VLANs',
              note: String(vlans.length),
              render: () => (
                <>
                  <p className="text-xs text-slate-500">Create a VLAN here, then open a port in the list on the left to put it in that VLAN.</p>
                  <div>
                    {vlans.map(([id, name]) => (
                      <div key={id} className="flex h-8 items-center gap-3 border-b border-slate-100 text-sm last:border-0">
                        <span className="w-12 font-mono">{id}</span>
                        <span className="flex-1">{name}</span>
                        {id !== '1' && (
                          <Button variant="ghost" size="icon-xs" aria-label={`Delete VLAN ${id}`} title="Delete" onClick={() => run([`no vlan ${id}`])}>
                            <Trash2Icon />
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (!/^\d+$/.test(vlan.id)) return
                      run([`vlan ${vlan.id}`, ...(vlan.name.trim() ? [`name ${vlan.name.trim().replace(/\s+/g, '_')}`] : []), 'exit'])
                      setVlan({ id: '', name: '' })
                    }}
                  >
                    <Input className="h-8 w-24" placeholder="Number" aria-label="VLAN number" value={vlan.id} onChange={(e) => setVlan({ ...vlan, id: e.target.value })} />
                    <Input className="h-8 w-40" placeholder="Name" aria-label="VLAN name" value={vlan.name} onChange={(e) => setVlan({ ...vlan, name: e.target.value })} />
                    <Button type="submit" size="sm" variant="outline" disabled={!/^\d+$/.test(vlan.id)}>
                      <PlusIcon /> Add VLAN
                    </Button>
                  </form>
                </>
              ),
            },
          ],
        },
        { title: all ? 'All ports' : 'Connected ports', pages: ports.map(portPage) },
      ]}
      footer={
        <button onClick={() => setAll(!all)} className="px-3 py-1 text-xs text-slate-500 underline hover:text-slate-900">
          {all ? 'Show connected ports only' : 'Show all 26 ports'}
        </button>
      }
    />
  )
}
