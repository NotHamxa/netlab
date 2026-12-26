import { useState } from 'react'
import { PORTS, adminUp, peerOf, shortPort } from '@/lib/topology'
import { useDevices } from './DeviceContext'
import { CommitInput, ConfigPages, Row, Toggle, useRun, type Page } from './fields'

/** A switch needs no setup to work: every port is in the same network. Ports can be turned off or described. */
export function SwitchConfig({ device }: { device: string }) {
  const ctx = useDevices()
  const topo = ctx.topology
  const sw = topo.devices[device]?.switch
  const run = useRun(device)
  const [all, setAll] = useState(false)
  if (!sw) return null

  const ports = PORTS.switch.filter((p) => all || peerOf(topo, device, p))

  const portPage = (p: string): Page => {
    const sp = sw.ports[p]
    const peer = peerOf(topo, device, p)
    const set = (line: string) => run([`interface ${p}`, line, 'exit'])
    return {
      id: p,
      label: shortPort(p),
      on: !!peer && adminUp(topo, device, p) && adminUp(topo, peer.device, peer.port),
      render: () => (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">{peer ? `Connected to ${peer.device} ${shortPort(peer.port)}.` : 'No cable connected.'}</p>
          <Row label="Port status">
            <Toggle on={!sp.shutdown} label={`${p} on`} onChange={(on) => set(on ? 'no shutdown' : 'shutdown')} />
            <span className="text-sm">{sp.shutdown ? 'Off' : 'On'}</span>
          </Row>
          <Row label="Description">
            <CommitInput value={sp.description} ariaLabel="Description" className="max-w-60" onCommit={(v) => set(v ? `description ${v}` : 'no description')} />
          </Row>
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
                <>
                  <Row label="Hostname">
                    <CommitInput value={device} ariaLabel="Hostname" className="max-w-52" onCommit={(v) => v && run([`hostname ${v}`])} />
                  </Row>
                  <p className="text-xs text-slate-500">A switch works without any setup: everything cabled to it is in the same network, and it learns where each device is from the frames it sees.</p>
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
