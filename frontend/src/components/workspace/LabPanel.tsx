import { CircleAlertIcon, ClipboardCheckIcon, Loader2Icon, RotateCcwIcon, SendHorizontalIcon, XIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Markdown, StatusBadge, formatDate } from '@/components/common'
import { CheatSheetView } from '@/components/workspace/CheatSheet'
import { ChecksList } from '@/components/workspace/ChecksList'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { api } from '@/lib/api'
import type { CheckResult, Issue, Lab, Report, SubmissionSummary } from '@/lib/types'
import { cn } from '@/lib/utils'

const TABS = { instructions: 'Instructions', results: 'Results', cheat: 'Cheat sheet' } as const

/** The lab window: instructions, results, the cheat sheet, and the two grading buttons. */
export function LabPanel({ lab, issues, report, running, submissions, onCheck, onSubmit, onReset, onClose, onShowPath }: {
  lab: Lab
  issues: Issue[]
  report: Report | null
  running: boolean
  submissions: SubmissionSummary[]
  onCheck: () => void
  onSubmit: () => void
  onReset: () => void
  onClose: () => void
  onShowPath: (r: CheckResult) => void
}) {
  const [tab, setTab] = useState<keyof typeof TABS>('instructions')
  const latest = submissions[0]
  useEffect(() => {
    if (report) setTab('results')
  }, [report])
  useEffect(() => {
    if (latest?.status === 'queued' || latest?.status === 'running') setTab('results')
  }, [latest?.id, latest?.status])

  const pct = report ? Math.round((report.score / Math.max(1, report.maxScore)) * 100) : 0
  const errors = issues.filter((i) => i.level === 'error')

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-start gap-2 px-4 pt-3">
        <h1 className="min-w-0 flex-1 text-sm leading-snug font-semibold">{lab.title}</h1>
        <Button variant="ghost" size="icon-xs" onClick={onClose} aria-label="Hide the lab window" title="Hide (open it again from the View menu)">
          <XIcon />
        </Button>
      </div>
      <div className="mt-2 flex gap-4 border-b px-4 text-sm" role="tablist">
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn('-mb-px border-b-2 pb-1.5 font-medium', tab === t ? 'border-sky-600 text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-900')}
          >
            {TABS[t]}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-4">
        {tab === 'cheat' ? (
          <CheatSheetView sheet={lab.cheatSheet} />
        ) : tab === 'instructions' ? (
          <>
            <Markdown>{lab.description}</Markdown>
            <button onClick={onReset} className="mt-5 flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-900">
              <RotateCcwIcon className="size-3" /> Start this lab over
            </button>
          </>
        ) : (
          <div className="space-y-4">
            {submissions.length > 0 && (
              <div className="space-y-1.5">
                <h2 className="text-xs font-semibold text-slate-500">Submitted</h2>
                {submissions.slice(0, 5).map((s) => (
                  <Link key={s.id} to={`/submissions/${s.id}`} className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm hover:bg-slate-50">
                    <span className="font-semibold tabular-nums">{s.status === 'queued' || s.status === 'running' ? '...' : `${s.score}/${s.maxScore}`}</span>
                    <span className="text-xs text-slate-500">
                      {formatDate(s.createdAt)}, {s.mode === 'docker' ? 'Docker' : 'simulator'}
                    </span>
                    <span className="ml-auto">
                      <StatusBadge status={s.status} />
                    </span>
                  </Link>
                ))}
              </div>
            )}
            <div className="space-y-2">
              <h2 className="text-xs font-semibold text-slate-500">{report ? 'Last check' : 'What will be checked'}</h2>
              {report?.status === 'invalid' && (
                <div className="space-y-1 rounded-md bg-amber-50 p-2.5 text-xs text-amber-900">
                  <p className="font-medium">Nothing could be checked yet. Fix this first:</p>
                  {report.issues.filter((i) => i.level === 'error').map((i) => <p key={i.message}>{i.message}</p>)}
                </div>
              )}
              <ChecksList checks={lab.checks} results={report?.status === 'invalid' ? undefined : report?.checks} onShowPath={onShowPath} />
            </div>
          </div>
        )}
      </div>

      <div className="space-y-2.5 border-t bg-slate-50 p-3">
        {errors.length > 0 && (
          <div className="flex gap-1.5 text-xs text-red-700">
            <CircleAlertIcon className="mt-px size-3.5 shrink-0" />
            <span>{errors[0].message}</span>
          </div>
        )}
        {report && report.status !== 'invalid' && (
          <div className="flex items-center gap-3 text-xs">
            <Progress value={pct} className={cn('h-2 flex-1', pct === 100 ? '[&>*]:bg-emerald-500' : '[&>*]:bg-amber-500')} />
            <span className="font-semibold tabular-nums">
              {report.score}/{report.maxScore} points
            </span>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" onClick={onCheck} disabled={running} title="Instant, as often as you like. Nothing is saved.">
            {running ? <Loader2Icon className="animate-spin" /> : <ClipboardCheckIcon />} Check Results
          </Button>
          <Button onClick={onSubmit} title="Hand in your network for the official grade">
            <SendHorizontalIcon /> Submit
          </Button>
        </div>
      </div>
    </div>
  )
}

/** My submissions for a lab, refreshed every second while one is being graded. */
export function useSubmissions(labId: string | undefined, student: string): [SubmissionSummary[], () => void] {
  const [list, setList] = useState<SubmissionSummary[]>([])
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!labId || !student) return setList([])
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const found = await api.submissions({ labId, student })
        if (!alive) return
        setList(found)
        if (found.some((s) => s.status === 'queued' || s.status === 'running')) timer = setTimeout(load, 1000)
      } catch {
        /* the status light already shows that the backend is away */
      }
    }
    load()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [labId, student, tick])
  return [list, () => setTick((t) => t + 1)]
}
