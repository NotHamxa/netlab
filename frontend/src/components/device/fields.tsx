import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useDevices } from './DeviceContext'

/** Input that commits on blur / Enter (so typing does not fire a command per keystroke). */
export function CommitInput({ value, onCommit, placeholder, className, disabled, ariaLabel }: {
  value: string
  onCommit: (v: string) => void
  placeholder?: string
  className?: string
  disabled?: boolean
  ariaLabel?: string
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <Input
      value={draft}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={cn('h-8 text-sm', className)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft.trim() !== value && onCommit(draft.trim())}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

/** Address and mask belong together: they are applied as one change when you leave the pair (or press Enter). */
export function AddressPair({ ip, mask, ipLabel, maskLabel, name, disabled, onCommit }: {
  ip: string
  mask: string
  ipLabel: string
  maskLabel: string
  name: string
  disabled?: boolean
  onCommit: (ip: string, mask: string) => void
}) {
  const [draft, setDraft] = useState({ ip, mask })
  useEffect(() => setDraft({ ip, mask }), [ip, mask])
  const commit = () => {
    const next = { ip: draft.ip.trim(), mask: draft.mask.trim() || '255.255.255.0' }
    if (next.ip !== ip || (next.ip && next.mask !== mask)) onCommit(next.ip, next.mask)
  }
  const input = (key: 'ip' | 'mask', label: string) => (
    <Row label={label}>
      <Input
        value={draft[key]}
        disabled={disabled}
        aria-label={`${name} ${label}`}
        className="h-8 max-w-52 font-mono text-sm"
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        onBlur={() => key === 'ip' && draft.ip.trim() && !draft.mask && setDraft({ ...draft, mask: '255.255.255.0' })}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </Row>
  )
  return (
    <div className="space-y-3" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && commit()}>
      {input('ip', ipLabel)}
      {input('mask', maskLabel)}
    </div>
  )
}

/** One labelled line of a settings form. */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[130px_1fr] items-center gap-3">
      <span className="text-sm text-slate-600">{label}</span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  )
}

export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn('relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50', on ? 'bg-emerald-500' : 'bg-slate-300')}
    >
      <span className={cn('inline-block size-4 rounded-full bg-white shadow transition-transform', on ? 'translate-x-4.5' : 'translate-x-0.5')} />
    </button>
  )
}

export const nativeSelect =
  'h-8 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50'

/** Run IOS commands for a Config page and show what the device complained about. */
export function useRun(device: string) {
  const ctx = useDevices()
  return async (commands: string[]) => {
    try {
      const { outputs } = await ctx.runCommands(device, commands)
      const errors = outputs.filter((o) => o.trim().startsWith('%') || o.includes('Invalid input') || o.startsWith('Bad mask')).filter((o) => !/%(LINK|LINEPROTO|OSPF)-|Creating vlan/.test(o))
      if (errors.length) toast.error(errors.map((e) => e.replace(/^\s*\^\n/, '')).join('\n'))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
}

export type Page = { id: string; label: string; note?: string; on?: boolean; render: () => ReactNode }

/** Packet Tracer's Config tab: a list of pages on the left, one small form on the right, and the IOS commands it runs. */
export function ConfigPages({ device, groups, footer }: { device: string; groups: { title: string; pages: Page[] }[]; footer?: ReactNode }) {
  const ctx = useDevices()
  const pages = groups.flatMap((g) => g.pages)
  const [current, setCurrent] = useState(pages[0].id)
  const page = pages.find((p) => p.id === current) ?? pages[0]
  const commands = ctx.equivalent(device)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1">
        <nav className="w-44 shrink-0 overflow-auto border-r bg-slate-50 py-2">
          {groups.map((g) => (
            <div key={g.title} className="mb-2">
              <div className="px-3 pb-0.5 text-[11px] font-semibold text-slate-500">{g.title}</div>
              {g.pages.map((p) => (
                <button
                  key={p.id}
                  onClick={() => setCurrent(p.id)}
                  aria-current={p.id === page.id}
                  className={cn('flex w-full items-center gap-2 px-3 py-1 text-left text-[13px]', p.id === page.id ? 'bg-sky-100 font-medium text-sky-950' : 'hover:bg-slate-200/60')}
                >
                  {p.on !== undefined && <span className={cn('size-2 shrink-0 rounded-full', p.on ? 'bg-emerald-500' : 'bg-red-500')} title={p.on ? 'Up' : 'Down'} />}
                  <span className="truncate">{p.label}</span>
                  {p.note && <span className="ml-auto truncate text-[11px] font-normal text-slate-500">{p.note}</span>}
                </button>
              ))}
            </div>
          ))}
          {footer}
        </nav>
        <div className="min-w-0 flex-1 space-y-4 overflow-auto p-4">
          <h3 className="text-sm font-semibold">{page.label}</h3>
          {page.render()}
        </div>
      </div>
      <div className="shrink-0 border-t bg-slate-50 px-3 py-2">
        <div className="pb-1 text-[11px] font-semibold text-slate-500">Equivalent IOS commands</div>
        <pre className="h-14 overflow-auto rounded border bg-white px-2 py-1 font-mono text-[11px] leading-snug text-slate-700" ref={(el) => void el?.scrollTo(0, el.scrollHeight)}>
          {commands.length ? commands.join('\n') : 'What you change here shows up as the commands you could type in the CLI.'}
        </pre>
      </div>
    </div>
  )
}
