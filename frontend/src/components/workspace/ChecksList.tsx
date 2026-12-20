import { ChevronRightIcon, LightbulbIcon, SearchIcon } from 'lucide-react'
import { PassIcon } from '@/components/common'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { CheckDef, CheckResult } from '@/lib/types'
import { cn } from '@/lib/utils'

function describe(check: CheckDef): string {
  const must = check.expect === 'fail' ? ' (must fail)' : ''
  switch (check.type) {
    case 'ping':
      return `ping ${check.from} -> ${check.to}${must}`
    case 'tcp':
      return `tcp ${check.from} -> ${check.to}:${check.port}${must}`
    case 'route':
      return `${check.protocol ? `${check.protocol} ` : ''}route on ${check.device} to ${check.destination}${check.via ? ` via ${check.via}` : ''}`
    case 'interface':
      return `${check.device} ${check.port}${check.ip ? ` = ${check.ip}` : check.subnet ? ` in ${check.subnet}` : ''}`
    case 'path':
      return `path ${check.from} -> ${check.to} via ${check.through?.join(', ')}`
    case 'vlan':
      return `${check.device} ${check.port}${check.mode ? ` ${check.mode}` : ''}${check.vlan ? ` VLAN ${check.vlan}` : ''}`
    case 'acl':
      return [check.kind, 'ACL', check.direction, 'on', check.device, check.port].filter(Boolean).join(' ')
  }
}

/** Shows the lab's checks; with results, shows pass/fail and feedback. */
export function ChecksList({
  checks,
  results,
  onShowPath,
}: {
  checks: CheckDef[]
  results?: CheckResult[]
  onShowPath?: (result: CheckResult) => void
}) {
  const byId = new Map(results?.map((r) => [r.id, r]))
  return (
    <div className="space-y-2">
      {checks.map((check) => {
        const r = byId.get(check.id)
        return (
          <Collapsible key={check.id} className={cn('rounded-md border', r && !r.passed && 'border-red-200 bg-red-50/40')}>
            <CollapsibleTrigger className="group flex w-full items-start gap-2 p-2.5 text-left">
              <PassIcon passed={r?.passed} pending={!r} className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium leading-snug">{check.title}</div>
              </div>
              <Badge variant="secondary" className="shrink-0 tabular-nums">
                {r ? `${r.earned}/${r.points}` : `${check.points} pts`}
              </Badge>
              <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-2 border-t px-3 py-2.5 text-xs">
              <p className="font-mono text-[11px] text-muted-foreground">{describe(check)}</p>
              {!r && <p className="text-muted-foreground">Not checked yet. Click Check Results below.</p>}
              {r && <p>{r.message}</p>}
              {r?.diagnosis && (
                <div className="flex gap-2 rounded-md bg-background p-2">
                  <SearchIcon className="mt-0.5 size-3.5 shrink-0 text-sky-600" />
                  <div>
                    <div className="font-medium">Diagnosis</div>
                    <div className="text-muted-foreground">{r.diagnosis}</div>
                  </div>
                </div>
              )}
              {r?.hint && (
                <div className="flex gap-2 rounded-md bg-amber-50 p-2 text-amber-900">
                  <LightbulbIcon className="mt-0.5 size-3.5 shrink-0" />
                  <div>{r.hint}</div>
                </div>
              )}
              {r?.output && r.output !== r.diagnosis && (
                <pre className="max-h-40 overflow-auto rounded-md bg-zinc-950 p-2 font-mono text-[11px] whitespace-pre-wrap text-zinc-200">{r.output}</pre>
              )}
              {r && r.path.length > 1 && onShowPath && (
                <button className="text-xs font-medium text-primary hover:underline" onClick={() => onShowPath(r)}>
                  Show path on the diagram
                </button>
              )}
            </CollapsibleContent>
          </Collapsible>
        )
      })}
    </div>
  )
}
