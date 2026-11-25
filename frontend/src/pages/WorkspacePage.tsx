import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CircleAlertIcon,
  DownloadIcon,
  EllipsisVerticalIcon,
  Loader2Icon,
  PlayIcon,
  RotateCcwIcon,
  SendHorizontalIcon,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { AppShell } from '@/components/AppShell'
import { DifficultyBadge, Markdown, StatusBadge, formatDate } from '@/components/common'
import { ConfigPanel } from '@/components/topology/ConfigPanel'
import { TopologyCanvas, type Highlight } from '@/components/topology/TopologyCanvas'
import { ChecksList } from '@/components/workspace/ChecksList'
import { PacketTool } from '@/components/workspace/PacketTool'
import { SubmitDialog } from '@/components/workspace/SubmitDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import { readStore, useLoad, useStudent, writeStore } from '@/lib/hooks'
import { DEVICE_PREFIX, NET_PREFIX, buildHighlight, emptyTopology, fromYaml, normalize, toYaml } from '@/lib/topology'
import type { Issue, Lab, Report, Topology } from '@/lib/types'
import { cn } from '@/lib/utils'

const draftKey = (labId: string) => `netlab:draft:${labId}`

export function WorkspacePage() {
  const { labId = '' } = useParams()
  const lab = useLoad(() => api.lab(labId), [labId])

  return (
    <AppShell fullHeight>
      {lab.error && <div className="p-8 text-sm text-red-600">Could not load lab: {lab.error}</div>}
      {!lab.data && !lab.error && (
        <div className="flex h-full items-center justify-center text-muted-foreground">
          <Loader2Icon className="animate-spin" />
        </div>
      )}
      {lab.data && <Workspace key={lab.data.id} lab={lab.data} />}
    </AppShell>
  )
}

function starter(lab: Lab): Topology {
  try {
    return fromYaml(lab.starterTopology)
  } catch {
    return emptyTopology()
  }
}

function Workspace({ lab }: { lab: Lab }) {
  const [student] = useStudent()
  const [topology, setTopologyRaw] = useState<Topology>(() => {
    const draft = readStore<Topology | null>(draftKey(lab.id), null)
    return draft ? normalize(draft) : starter(lab)
  })
  const [selected, setSelected] = useState<string | null>(null)
  const [issues, setIssues] = useState<Issue[]>([])
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const [report, setReport] = useState<Report | null>(null)
  const [running, setRunning] = useState(false)
  const [leftTab, setLeftTab] = useState('task')
  const [view, setView] = useState('canvas')
  const [yamlText, setYamlText] = useState('')
  const [yamlError, setYamlError] = useState<string | null>(null)
  const [submitOpen, setSubmitOpen] = useState(false)
  const [problemsOpen, setProblemsOpen] = useState(false)
  const [packetRequest, setPacketRequest] = useState<{ from: string; to: string; nonce: number } | null>(null)
  const history = useLoad(
    () => (student.name ? api.submissions({ labId: lab.id, student: student.name }) : Promise.resolve([])),
    [lab.id, student.name, leftTab],
  )

  const setTopology = (t: Topology) => {
    setTopologyRaw(t)
    setHighlight(null)
  }

  // save draft + live validation
  useEffect(() => {
    writeStore(draftKey(lab.id), topology)
    const timer = setTimeout(() => {
      api
        .validate(topology, lab.id)
        .then((r) => setIssues(r.issues))
        .catch(() => {})
    }, 350)
    return () => clearTimeout(timer)
  }, [topology, lab.id])

  const errors = issues.filter((i) => i.level === 'error')
  const warnings = issues.filter((i) => i.level === 'warning')

  const runChecks = async () => {
    setRunning(true)
    try {
      const r = await api.simulate(lab.id, topology)
      setReport(r)
      setLeftTab('checks')
      if (r.status === 'invalid') toast.warning('Fix the validation errors first (see Problems).')
      else toast.success(`Simulator score: ${r.score} / ${r.maxScore}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRunning(false)
    }
  }

  const reset = () => {
    if (!window.confirm('Replace your work with the starter topology?')) return
    setTopology(starter(lab))
    setReport(null)
    setSelected(null)
  }

  const download = () => {
    const blob = new Blob([toYaml(topology)], { type: 'text/yaml' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${lab.id}.yaml`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const selectIssue = (issue: Issue) => {
    const [section, name] = issue.path.split('.')
    if (section === 'nodes' && name && topology.nodes[name]) setSelected(DEVICE_PREFIX + name)
    if (section === 'networks' && name && topology.networks[name]) setSelected(NET_PREFIX + name)
  }

  const requiredMissing = useMemo(
    () => Object.entries(lab.requirements.nodes).filter(([n, k]) => topology.nodes[n]?.kind !== k),
    [lab.requirements.nodes, topology.nodes],
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* lab bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b px-4 py-2">
        <Button asChild variant="ghost" size="icon-sm" aria-label="Back to labs">
          <Link to="/">
            <ArrowLeftIcon />
          </Link>
        </Button>
        <h1 className="truncate font-semibold">{lab.title}</h1>
        <DifficultyBadge value={lab.difficulty} />
        <span className="text-sm text-muted-foreground">{lab.points} pts</span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={runChecks} disabled={running}>
            {running ? <Loader2Icon className="animate-spin" /> : <PlayIcon />} Run checks
          </Button>
          <Button size="sm" onClick={() => setSubmitOpen(true)}>
            <SendHorizontalIcon /> Submit
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="More">
                <EllipsisVerticalIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={download}>
                <DownloadIcon /> Download YAML
              </DropdownMenuItem>
              <DropdownMenuItem onClick={reset} variant="destructive">
                <RotateCcwIcon /> Reset to starter
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* left: task / checks / history */}
        <aside className="hidden w-80 shrink-0 flex-col border-r md:flex">
          <Tabs value={leftTab} onValueChange={setLeftTab} className="flex min-h-0 flex-1 flex-col gap-0">
            <div className="border-b p-2">
              <TabsList className="w-full">
                <TabsTrigger value="task">Task</TabsTrigger>
                <TabsTrigger value="checks">
                  Checks
                  {report && (
                    <Badge variant="secondary" className="ml-1 tabular-nums">
                      {report.score}/{report.maxScore}
                    </Badge>
                  )}
                </TabsTrigger>
                <TabsTrigger value="history">History</TabsTrigger>
              </TabsList>
            </div>
            <ScrollArea className="min-h-0 flex-1">
              <TabsContent value="task" className="space-y-4 p-4">
                <Markdown>{lab.description}</Markdown>
                <div className="space-y-1.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Required devices</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(lab.requirements.nodes).map(([name, kind]) => {
                      const ok = topology.nodes[name]?.kind === kind
                      return (
                        <Badge key={name} variant="outline" className={cn(!ok && 'border-red-300 text-red-700')}>
                          {name} ({kind})
                        </Badge>
                      )
                    })}
                  </div>
                  {requiredMissing.length > 0 && (
                    <p className="text-xs text-red-600">Keep these exact names: the checks look for them.</p>
                  )}
                </div>
              </TabsContent>
              <TabsContent value="checks" className="space-y-3 p-4">
                {report?.status === 'invalid' && (
                  <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">Checks did not run: fix the errors in Problems first.</p>
                )}
                <ChecksList
                  checks={lab.checks}
                  results={report?.checks}
                  onShowPath={(r) => setHighlight(buildHighlight(topology, r.path, r.passed))}
                />
              </TabsContent>
              <TabsContent value="history" className="space-y-2 p-4">
                {!student.name && <p className="text-sm text-muted-foreground">Set your name (top right) to see your submissions.</p>}
                {history.data?.length === 0 && student.name && <p className="text-sm text-muted-foreground">No submissions yet.</p>}
                {history.data?.map((s) => (
                  <Link key={s.id} to={`/submissions/${s.id}`} className="flex items-center justify-between rounded-md border p-2.5 text-sm hover:bg-muted">
                    <div>
                      <div className="font-medium">#{s.id} · {s.score}/{s.maxScore}</div>
                      <div className="text-xs text-muted-foreground">
                        {formatDate(s.createdAt)} · {s.mode === 'docker' ? 'containers' : 'simulator'}
                      </div>
                    </div>
                    <StatusBadge status={s.status} />
                  </Link>
                ))}
              </TabsContent>
            </ScrollArea>
          </Tabs>
        </aside>

        {/* center: canvas / yaml */}
        <section className="flex min-w-0 flex-1 flex-col">
          <Tabs
            value={view}
            onValueChange={(v) => {
              if (v === 'yaml') {
                setYamlText(toYaml(topology))
                setYamlError(null)
              }
              setView(v)
            }}
            className="flex min-h-0 flex-1 flex-col gap-0"
          >
            <div className="relative min-h-0 flex-1">
              <TabsList className="absolute top-2 right-2 z-10">
                <TabsTrigger value="canvas">Canvas</TabsTrigger>
                <TabsTrigger value="yaml">YAML</TabsTrigger>
              </TabsList>
              <TabsContent value="canvas" className="h-full">
                <TopologyCanvas
                  topology={topology}
                  onChange={setTopology}
                  selected={selected}
                  onSelect={setSelected}
                  highlight={highlight}
                  issues={issues}
                  onPacket={(from, to) => setPacketRequest({ from, to, nonce: Date.now() })}
                />
                {/* floating config window, like Packet Tracer's device dialog: the canvas keeps its size */}
                {selected && (
                  <div className="absolute top-14 right-2 bottom-2 z-10 w-80 overflow-hidden rounded-xl border bg-background shadow-xl">
                    <ConfigPanel topology={topology} selected={selected} onChange={setTopology} onSelect={setSelected} />
                  </div>
                )}
              </TabsContent>
              <TabsContent value="yaml" className="flex h-full flex-col gap-2 p-3 pt-12">
                <Textarea
                  value={yamlText}
                  spellCheck={false}
                  className="min-h-0 flex-1 resize-none font-mono text-xs"
                  onChange={(e) => {
                    setYamlText(e.target.value)
                    try {
                      setTopology(fromYaml(e.target.value))
                      setYamlError(null)
                    } catch (err) {
                      setYamlError((err as Error).message)
                    }
                  }}
                />
                {yamlError && <p className="text-xs text-red-600">{yamlError}</p>}
              </TabsContent>
            </div>
          </Tabs>

          {/* problems */}
          <div className="border-t">
            <button
              className="flex w-full items-center gap-3 px-3 py-1.5 text-xs hover:bg-muted/50"
              onClick={() => setProblemsOpen((o) => !o)}
            >
              <span className="font-semibold uppercase tracking-wide text-muted-foreground">Problems</span>
              <span className={cn('flex items-center gap-1', errors.length ? 'text-red-600' : 'text-muted-foreground')}>
                <CircleAlertIcon className="size-3.5" /> {errors.length}
              </span>
              <span className={cn('flex items-center gap-1', warnings.length ? 'text-amber-600' : 'text-muted-foreground')}>
                <AlertTriangleIcon className="size-3.5" /> {warnings.length}
              </span>
              <span className="ml-auto text-muted-foreground">{problemsOpen ? 'hide' : 'show'}</span>
            </button>
            {problemsOpen && (
              <div className="max-h-40 overflow-auto px-3 pb-2">
                {issues.length === 0 && <p className="py-1 text-xs text-muted-foreground">No problems found.</p>}
                {issues.map((issue, i) => (
                  <button
                    key={i}
                    onClick={() => selectIssue(issue)}
                    className="flex w-full items-start gap-2 rounded px-1 py-1 text-left text-xs hover:bg-muted"
                  >
                    {issue.level === 'error' ? (
                      <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-red-600" />
                    ) : (
                      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                    )}
                    <span>{issue.message}</span>
                    <span className="ml-auto shrink-0 font-mono text-muted-foreground">{issue.code}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <PacketTool
            topology={topology}
            request={packetRequest}
            onResult={(r) => setHighlight(r ? buildHighlight(topology, r.forward, r.ok, r.reply) : null)}
          />
        </section>

      </div>

      <SubmitDialog open={submitOpen} onOpenChange={setSubmitOpen} labId={lab.id} topology={topology} issues={issues} />
    </div>
  )
}
