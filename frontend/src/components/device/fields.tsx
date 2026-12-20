import { useEffect, useState, type ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** Input that commits on blur / Enter (so typing does not fire a command per keystroke). */
export function CommitInput({
  value,
  onCommit,
  placeholder,
  className,
  disabled,
  ariaLabel,
}: {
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
      className={cn('h-7 text-xs', className)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft.trim())}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between border-b pb-1">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</h4>
        {action}
      </div>
      {children}
    </section>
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
      className={cn(
        'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors disabled:opacity-50',
        on ? 'bg-emerald-500' : 'bg-slate-300',
      )}
    >
      <span className={cn('inline-block size-3.5 rounded-full bg-white shadow transition-transform', on ? 'translate-x-4' : 'translate-x-0.5')} />
    </button>
  )
}

export const nativeSelect =
  'h-7 rounded-md border border-input bg-transparent px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50'

export function EquivalentCommands({ commands }: { commands: string[] }) {
  return (
    <Section title="Equivalent IOS commands">
      <pre className="max-h-32 min-h-10 overflow-auto rounded-md bg-zinc-950 p-2 font-mono text-[11px] leading-snug text-zinc-300">
        {commands.length ? commands.join('\n') : '(changes you make here appear as the IOS commands they run)'}
      </pre>
    </Section>
  )
}
