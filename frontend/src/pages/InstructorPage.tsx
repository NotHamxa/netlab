import { DownloadIcon, InfoIcon } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { AppShell } from '@/components/AppShell'
import { StatusBadge, formatDate } from '@/components/common'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/lib/api'
import { useLoad } from '@/lib/hooks'

export function InstructorPage() {
  const [labId, setLabId] = useState('all')
  const labs = useLoad(() => api.labs(), [])
  const subs = useLoad(() => api.submissions(labId === 'all' ? {} : { labId }), [labId])
  const titles = new Map(labs.data?.map((l) => [l.id, l.title]))

  // best score per student per lab
  const best = new Map<string, { student: string; lab: string; score: number; max: number; attempts: number }>()
  for (const s of subs.data ?? []) {
    const key = `${s.labId}|${s.studentName}`
    const cur = best.get(key)
    best.set(key, {
      student: s.studentName,
      lab: s.labId,
      score: Math.max(cur?.score ?? 0, s.score),
      max: s.maxScore,
      attempts: (cur?.attempts ?? 0) + 1,
    })
  }

  const graded = (subs.data ?? []).filter((s) => s.status === 'done' || s.status === 'invalid')
  const avg = graded.length ? Math.round((graded.reduce((a, s) => a + s.score / (s.maxScore || 1), 0) / graded.length) * 100) : null
  const full = [...best.values()].filter((b) => b.score === b.max).length
  const stats = [
    { label: 'Submissions', value: String(subs.data?.length ?? 0) },
    { label: 'Students', value: String(new Set((subs.data ?? []).map((s) => s.studentName)).size) },
    { label: 'Average score', value: avg === null ? '-' : `${avg}%` },
    { label: 'Full marks (student x lab)', value: `${full} / ${best.size}` },
  ]

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 md:px-6">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex-1">
            <h1 className="text-2xl font-semibold tracking-tight">Instructor</h1>
            <p className="text-muted-foreground">All submissions and best scores.</p>
          </div>
          <Select value={labId} onValueChange={setLabId}>
            <SelectTrigger className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All labs</SelectItem>
              {labs.data?.map((l) => (
                <SelectItem key={l.id} value={l.id}>
                  {l.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button asChild variant="outline">
            <a href={api.exportUrl(labId === 'all' ? undefined : labId)}>
              <DownloadIcon /> Export CSV
            </a>
          </Button>
        </div>

        <Alert>
          <InfoIcon />
          <AlertDescription>
            This page is open to everyone for now. Labs are YAML files in <code>backend/labs/</code>; an editor for them comes later.
          </AlertDescription>
        </Alert>

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {stats.map((st) => (
            <Card key={st.label} className="gap-1 py-4">
              <CardContent className="px-4">
                <div className="text-xs text-muted-foreground">{st.label}</div>
                <div className="text-2xl font-semibold tabular-nums">{st.value}</div>
              </CardContent>
            </Card>
          ))}
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Best score per student</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Student</TableHead>
                  <TableHead>Lab</TableHead>
                  <TableHead className="text-right">Attempts</TableHead>
                  <TableHead className="text-right">Best</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...best.values()].map((b) => (
                  <TableRow key={`${b.lab}|${b.student}`}>
                    <TableCell className="font-medium">{b.student}</TableCell>
                    <TableCell>{titles.get(b.lab) ?? b.lab}</TableCell>
                    <TableCell className="text-right tabular-nums">{b.attempts}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {b.score} / {b.max}
                    </TableCell>
                  </TableRow>
                ))}
                {best.size === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center text-muted-foreground">
                      No submissions yet.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">All submissions</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>Student</TableHead>
                  <TableHead>Lab</TableHead>
                  <TableHead>Mode</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead className="text-right">Score</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {subs.data?.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>
                      <Link to={`/submissions/${s.id}`} className="font-medium text-primary hover:underline">
                        {s.id}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {s.studentName}
                      {s.rollNumber && <span className="text-muted-foreground"> ({s.rollNumber})</span>}
                    </TableCell>
                    <TableCell>{titles.get(s.labId) ?? s.labId}</TableCell>
                    <TableCell>{s.mode === 'docker' ? 'containers' : 'simulator'}</TableCell>
                    <TableCell>
                      <StatusBadge status={s.status} />
                    </TableCell>
                    <TableCell>{formatDate(s.createdAt)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {s.score} / {s.maxScore}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}
