import { CheckIcon, CopyIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { shortPort } from '@/lib/topology'
import type { CheatSheet } from '@/lib/types'

/** Copy text, also on plain http (the network address), where the Clipboard API is not available. */
async function copy(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall back below */
  }
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  const ok = document.execCommand('copy')
  area.remove()
  return ok
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] text-white">{n}</span>
        {title}
      </h3>
      <div className="space-y-2 pl-7">{children}</div>
    </section>
  )
}

function Commands({ device, commands }: { device: string; commands: string[] }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="overflow-hidden rounded-md border border-slate-800 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800 px-2.5 py-1">
        <span className="text-[11px] text-slate-400">{device} CLI tab</span>
        <Button
          size="xs"
          variant="ghost"
          className="h-6 text-slate-300 hover:bg-slate-800 hover:text-white"
          onClick={async () => {
            if (await copy(commands.join('\n'))) {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
              toast.success(`Copied. Paste it into ${device}'s CLI tab: every line runs in order.`)
            } else toast.error('Copying is blocked in this browser. Select the commands and copy them by hand.')
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />} {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre className="px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-slate-100">{commands.join('\n')}</pre>
    </div>
  )
}

/** The lab's answer, step by step, in the order to do it. */
export function CheatSheetView({ sheet }: { sheet: CheatSheet | null | undefined }) {
  if (!sheet) return <p className="text-sm text-slate-500">This lab has no cheat sheet yet.</p>
  let n = 0
  const staticHosts = sheet.hosts.filter((h) => !h.dhcp)
  const dhcpHosts = sheet.hosts.filter((h) => h.dhcp).map((h) => h.device)
  return (
    <div className="space-y-5">
      <p className="rounded-md bg-amber-50 p-2.5 text-xs text-amber-900">
        This is the full answer. Do the steps in order. To use a device's commands, copy them and paste them into its CLI tab, where each line
        runs one after another.
      </p>
      {sheet.cables.length > 0 && (
        <Step n={++n} title="Connect the cables">
          <ul className="space-y-1 text-sm">
            {sheet.cables.map((c) => (
              <li key={`${c.a}${c.aPort}`} className="font-mono text-[12px]">
                {c.a} {shortPort(c.aPort)} <span className="text-slate-400">to</span> {c.b} {shortPort(c.bPort)}
              </li>
            ))}
          </ul>
        </Step>
      )}
      {sheet.devices.map((d) => (
        <Step key={d.device} n={++n} title={`Configure ${d.device}`}>
          {d.note && <p className="text-xs text-slate-600">{d.note}</p>}
          <Commands device={d.device} commands={d.commands} />
        </Step>
      ))}
      {staticHosts.length > 0 && (
        <Step n={++n} title="Set the PC addresses">
          <p className="text-xs text-slate-600">Click each PC, open IP Configuration and choose Static.</p>
          <table className="w-full font-mono text-[12px]">
            <thead>
              <tr className="text-left font-sans text-[11px] text-slate-500">
                <th className="pb-1 font-medium">PC</th>
                <th className="pb-1 font-medium">Address</th>
                <th className="pb-1 font-medium">Mask</th>
                <th className="pb-1 font-medium">Gateway</th>
              </tr>
            </thead>
            <tbody>
              {staticHosts.map((h) => (
                <tr key={h.device} className="border-t border-slate-100">
                  <td className="py-1 pr-2 font-sans font-medium">{h.device}</td>
                  <td className="py-1 pr-2">{h.address}</td>
                  <td className="py-1 pr-2">{h.mask}</td>
                  <td className="py-1">{h.gateway}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Step>
      )}
      {dhcpHosts.length > 0 && (
        <Step n={++n} title="Switch the PCs to DHCP">
          <p className="text-xs text-slate-600">
            On {dhcpHosts.join(', ')}: click the PC, open IP Configuration and choose DHCP. Each one gets an address from the router.
          </p>
        </Step>
      )}
      <Step n={++n} title="Check your work">
        <p className="text-xs text-slate-600">Press Check Results below, and ping between PCs with the Packet tool or a PC's Command Prompt.</p>
      </Step>
    </div>
  )
}
