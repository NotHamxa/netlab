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
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { AppShell } from '@/components/AppShell'
import { DifficultyBadge, Markdown, StatusBadge, formatDate } from '@/components/common'
import { DeviceProvider } from '@/components/device/DeviceContext'
import { DeviceWindow, type WindowState } from '@/components/device/DeviceWindow'
import { TopologyCanvas, type Highlight } from '@/components/topology/TopologyCanvas'
import { ChecksList } from '@/components/workspace/ChecksList'
import { SimPanel, type PduRecord, type SimMode } from '@/components/workspace/SimPanel'
import { SubmitDialog } from '@/components/workspace/SubmitDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import { readStore, useLoad, useStudent, writeStore } from '@/lib/hooks'
import { buildHighlight, emptyTopology, fromYaml, normalize, toYaml } from '@/lib/topology'
import type { Issue, Lab, Report, SimEvent, Topology } from '@/lib/types'
import { cn } from '@/lib/utils'

const draftKey = (labId: string) => `netlab:v2:draft:${labId}`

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
  const sessionId = useMemo(() => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`), [])
  const [topology, setTopologyRaw] = useState<Topology>(() => {
    const draft = readStore<Topology | null>(draftKey(lab.id), null)
    return draft ? normalize(draft) : starter(lab)
  })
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
  const [windows, setWindows] = useState<WindowState[]>([])
  const [simMode, setSimMode] = useState<SimMode>('realtime')
  const [pdus, setPdus] = useState<PduRecord[]>([])
  const [selectedPdu, setSelectedPdu] = useState<number | null>(null)
  const [events, setEvents] = useState<SimEvent[]>([])
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const history = useLoad(
    () => (student.name ? api.submissions({ labId: lab.id, student: student.name }) : Promise.resolve([])),
    [lab.id, student.name, leftTab],
  )

  const setTopology = useCallback((t: Topology) => {
    setTopologyRaw(t)
    setHighlight(null)
  }, [])

  useEffect(() => {
    writeStore(draftKey(lab.id), topology)
    const timer = setTimeout(() => {
      api.validate(topology, lab.id).then((r) => setIssues(r.issues)).catch(() => {})
    }, 400)
    return () => clearTimeout(timer)
  }, [topology, lab.id])

  // close windows of deleted devices
  useEffect(() => {
    setWindows((ws) => ws.filter((w) => topology.devices[w.device]))
  }, [topology.devices])

  // Simulation mode playback
  useEffect(() => {
    if (!playing) return
    if (index >= events.length - 1) {
      setPlaying(false)
      return
    }
    const t = setTimeout(() => setIndex((i) => i + 1), 1000)
    return () => clearTimeout(t)
  }, [playing, index, events.length])

  const openDevice = (name: string) => {
    setWindows((ws) => {
      const top = Math.max(0, ...ws.map((w) => w.z)) + 1
      const existing = ws.find((w) => w.device === name)
      if (existing) return ws.map((w) => (w.device === name ? { ...w, z: top } : w))
      const n = ws.length
      return [...ws, { device: name, x: 80 + (n % 5) * 36, y: 60 + (n % 5) * 30, z: top, tab: '' }]
    })
  }

  const onRenamed = useCallback((from: string, to: string) => {
    setWindows((ws) => ws.map((w) => (w.device === from ? { ...w, device: to } : w)))
  }, [])

  const sendPdu = async (from: string, to: string, proto: 'icmp' | 'tcp' = 'icmp', port?: number) => {
    try {
      const result = await api.pdu({ sessionId, topology, from, to, proto, port })
      const rec: PduRecord = { id: Date.now(), from, to, proto, port, result }
      setPdus((p) => [...p, rec].slice(-50))
      if (simMode === 'simulation') {
        setEvents(result.events)
        setIndex(0)
        setPlaying(true)
      } else {
        setSelectedPdu(rec.id)
        setHighlight(buildHighlight(topology, result.path, result.ok))
        if (result.ok) toast.success(`${proto === 'tcp' ? `TCP ${port}` : 'Ping'} ${from} to ${to}: successful`)
        else toast.error(`${from} to ${to} failed: ${result.reason}`)
      }
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const runChecks = async () => {
    setRunning(true)
    try {
      const r = await api.simulate(lab.id, topology)
      setReport(r)
      setLeftTab('checks')
      if (r.status === 'invalid') toast.warning('Fix the errors in Problems first.')
      else toast.success(`Simulator score: ${r.score} / ${r.maxScore}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRunning(false)
    }
  }

  const reset = () => {
    if (!window.confirm('Replace your work with the starter network? Your current design will be lost.')) return
    setTopology(starter(lab))
    setReport(null)
    setWindows([])
    setPdus([])
    setEvents([])
  }

  const download = () => {
    const blob = new Blob([toYaml(topology)], { type: 'text/yaml' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${lab.id}.yaml`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const errors = issues.filter((i) => i.level === 'error')
  const warnings = issues.filter((i) => i.level === 'warning')
  const activeEvent = simMode === 'simulation' ? (events[index] ?? null) : null
  const missing = Object.entries(lab.requirements.devices).filter(([n, t]) => topology.devices[n]?.type !== t)

  return (
    <DeviceProvider topology={topology} onChange={setTopology} onRenamed={onRenamed} sessionId={sessionId}>
      <div className="flex h-full min-h-0 flex-col">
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
                      {Object.entries(lab.requirements.devices).map(([name, type]) => (
                        <Badge key={name} variant="outline" className={cn(topology.devices[name]?.type !== type && 'border-red-300 text-red-700')}>
                          {name} ({type})
                        </Badge>
                      ))}
                    </div>
                    {missing.length > 0 && <p className="text-xs text-red-600">Keep these exact names: the checks look for them.</p>}
                  </div>
                </TabsContent>
                <TabsContent value="checks" className="space-y-3 p-4">
                  {report?.status === 'invalid' && (
                    <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">Checks did not run: fix the errors in Problems first.</p>
                  )}
                  <ChecksList checks={lab.checks} results={report?.checks} onShowPath={(r) => setHighlight(buildHighlight(topology, r.path, r.passed))} />
                </TabsContent>
                <TabsContent value="history" className="space-y-2 p-4">
                  {!student.name && <p className="text-sm text-muted-foreground">Set your name (top right) to see your submissions.</p>}
                  {history.data?.length === 0 && student.name && <p className="text-sm text-muted-foreground">No submissions yet.</p>}
                  {history.data?.map((s) => (
                    <Link key={s.id} to={`/submissions/${s.id}`} className="flex items-center justify-between rounded-md border p-2.5 text-sm hover:bg-muted">
                      <div>
                        <div className="font-medium">
                          #{s.id} · {s.score}/{s.maxScore}
                        </div>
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
              <div className="relative min-h-0 flex-1 overflow-hidden">
                <TabsList className="absolute top-2 right-2 z-10">
                  <TabsTrigger value="canvas">Logical</TabsTrigger>
                  <TabsTrigger value="yaml">YAML</TabsTrigger>
                </TabsList>
                <TabsContent value="canvas" className="h-full">
                  <TopologyCanvas
                    topology={topology}
                    onChange={setTopology}
                    onOpenDevice={openDevice}
                    onPacket={(a, b) => sendPdu(a, b)}
                    highlight={simMode === 'realtime' ? highlight : null}
                    activeEvent={activeEvent}
                    issues={issues}
                  />
                  <div className="pointer-events-none absolute inset-0">
                    {windows.map((w) => (
                      <div key={w.device} className="pointer-events-auto">
                        <DeviceWindow
                          win={w}
                          onChange={(nw) => setWindows((ws) => ws.map((x) => (x.device === w.device ? nw : x)))}
                          onFocus={() =>
                            setWindows((ws) => {
                              const top = Math.max(...ws.map((x) => x.z))
                              return w.z === top ? ws : ws.map((x) => (x.device === w.device ? { ...x, z: top + 1 } : x))
                            })
                          }
                          onClose={() => setWindows((ws) => ws.filter((x) => x.device !== w.device))}
                        />
                      </div>
                    ))}
                  </div>
                </TabsContent>
                <TabsContent value="yaml" className="flex h-full flex-col gap-2 p-3 pt-12">
                  <p className="text-xs text-muted-foreground">Advanced: the whole network as YAML (export, or edit and switch back to Logical).</p>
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

            <div className="border-t">
              <button className="flex w-full items-center gap-3 px-3 py-1 text-xs hover:bg-muted/50" onClick={() => setProblemsOpen((o) => !o)}>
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
                <div className="max-h-36 overflow-auto px-3 pb-2">
                  {issues.length === 0 && <p className="py-1 text-xs text-muted-foreground">No problems found.</p>}
                  {issues.map((issue, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        const [section, name] = issue.path.split('.')
                        if (section === 'devices' && name && topology.devices[name]) openDevice(name)
                      }}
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

            <div className={cn('shrink-0', simMode === 'simulation' ? 'h-64' : pdus.length ? 'h-40' : 'h-24')}>
              <SimPanel
                topology={topology}
                mode={simMode}
                onMode={(m) => {
                  setSimMode(m)
                  setPlaying(false)
                }}
                pdus={pdus}
                selectedPdu={selectedPdu}
                onSelectPdu={(id) => {
                  setSelectedPdu(id)
                  const rec = pdus.find((p) => p.id === id)
                  setHighlight(rec ? buildHighlight(topology, rec.result.path, rec.result.ok) : null)
                }}
                onClearPdus={() => {
                  setPdus([])
                  setHighlight(null)
                }}
                onSend={(a, b, proto, port) => sendPdu(a, b, proto, port)}
                events={events}
                index={index}
                playing={playing}
                onIndex={(i) => setIndex(Math.max(0, Math.min(events.length - 1, i)))}
                onPlay={setPlaying}
              />
            </div>
          </section>
        </div>

        <SubmitDialog open={submitOpen} onOpenChange={setSubmitOpen} labId={lab.id} topology={topology} issues={issues} />
      </div>
    </DeviceProvider>
  )
}
