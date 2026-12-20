import { ArrowLeftIcon, CircleAlertIcon, ContainerIcon, CpuIcon, Loader2Icon, TimerIcon, AlertTriangleIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AppShell } from '@/components/AppShell'
import { StatusBadge, formatDate } from '@/components/common'
import { TopologyCanvas, type Highlight } from '@/components/topology/TopologyCanvas'
import { ChecksList } from '@/components/workspace/ChecksList'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { api } from '@/lib/api'
import { useLoad } from '@/lib/hooks'
import { buildHighlight, normalize } from '@/lib/topology'
import type { Submission } from '@/lib/types'

export function SubmissionPage() {
  const { id = '' } = useParams()
  const [sub, setSub] = useState<Submission | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const lab = useLoad(() => (sub ? api.lab(sub.labId) : Promise.resolve(null)), [sub?.labId])
  const topology = useMemo(() => normalize(sub?.topology), [sub?.topology])
  const network = useLoad(() => (sub ? api.validate(topology) : Promise.resolve(null)), [sub?.id])

  // poll while grading
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const s = await api.submission(id)
        if (!alive) return
        setSub(s)
        if (s.status === 'queued' || s.status === 'running') timer = setTimeout(load, 1000)
      } catch (e) {
        if (alive) setError((e as Error).message)
      }
    }
    load()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [id])

  if (error) return <AppShell><div className="p-8 text-sm text-red-600">{error}</div></AppShell>
  if (!sub) return <AppShell><div className="flex justify-center p-16"><Loader2Icon className="animate-spin text-muted-foreground" /></div></AppShell>

  const report = sub.report
  const grading = sub.status === 'queued' || sub.status === 'running'
  const pct = sub.maxScore ? Math.round((sub.score / sub.maxScore) * 100) : 0
  const issues = report.issues ?? []

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 md:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild variant="ghost" size="sm">
            <Link to={`/labs/${sub.labId}`}>
              <ArrowLeftIcon /> Back to workspace
            </Link>
          </Button>
        </div>

        <Card>
          <CardContent className="flex flex-wrap items-center gap-6">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-semibold">{lab.data?.title ?? sub.labId}</h1>
                <StatusBadge status={sub.status} />
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                <span>
                  #{sub.id} · {sub.studentName}
                  {sub.rollNumber && ` (${sub.rollNumber})`}
                </span>
                <span>{formatDate(sub.createdAt)}</span>
                <span className="flex items-center gap-1">
                  {sub.mode === 'docker' ? <ContainerIcon className="size-3.5" /> : <CpuIcon className="size-3.5" />}
                  {sub.mode === 'docker' ? 'Docker' : 'Simulator'}
                </span>
                {report.durationMs !== undefined && !grading && (
                  <span className="flex items-center gap-1">
                    <TimerIcon className="size-3.5" /> {(report.durationMs / 1000).toFixed(1)} s
                  </span>
                )}
              </div>
            </div>
            <div className="w-full space-y-1.5 sm:w-56">
              <div className="flex items-baseline justify-between">
                <span className="text-sm text-muted-foreground">Score</span>
                <span className="text-2xl font-semibold tabular-nums">
                  {grading ? '...' : `${sub.score} / ${sub.maxScore}`}
                </span>
              </div>
              <Progress
                value={grading ? 0 : pct}
                className={pct === 100 ? '[&>*]:bg-emerald-500' : pct >= 50 ? '[&>*]:bg-amber-500' : '[&>*]:bg-red-500'}
              />
            </div>
          </CardContent>
        </Card>

        {/* the student's network, full width so it stays readable */}
        <Card className="overflow-hidden py-0">
          <div className="flex items-center justify-between border-b px-4 py-2.5">
            <span className="text-sm font-medium">Submitted network</span>
            {highlight ? (
              <button className="text-xs font-medium text-primary hover:underline" onClick={() => setHighlight(null)}>
                Clear path
              </button>
            ) : (
              <span className="text-xs text-muted-foreground">Open a check and pick "Show path" to trace it here</span>
            )}
          </div>
          <div className="h-[380px]">
            <TopologyCanvas topology={topology} leases={network.data?.leases} highlight={highlight} issues={report.issues} />
          </div>
        </Card>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Checks</CardTitle>
            </CardHeader>
            <CardContent>
              {grading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2Icon className="size-4 animate-spin" /> Grading in progress...
                </div>
              ) : lab.data ? (
                <ChecksList
                  checks={lab.data.checks}
                  results={report.checks}
                  onShowPath={(r) => setHighlight(buildHighlight(topology, r.path, r.passed))}
                />
              ) : null}
            </CardContent>
          </Card>

          <div className="space-y-6">
            {issues.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-sm">Validation</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1.5">
                  {issues.map((issue, i) => (
                    <div key={i} className="flex items-start gap-2 text-sm">
                      {issue.level === 'error' ? (
                        <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-red-600" />
                      ) : (
                        <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-amber-600" />
                      )}
                      {issue.message}
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Run log</CardTitle>
              </CardHeader>
              <CardContent>
                <pre className="max-h-80 overflow-auto rounded-md bg-zinc-950 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-zinc-200">
                  {(report.logs ?? []).map((line, i) => (
                    <div
                      key={i}
                      className={
                        line.includes('PASS') ? 'text-emerald-400' : line.includes('FAIL') || line.startsWith('error') ? 'text-red-400' : undefined
                      }
                    >
                      {line}
                    </div>
                  ))}
                  {!report.logs?.length && 'waiting...'}
                </pre>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </AppShell>
  )
}
