import { Loader2Icon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { DeviceProvider } from '@/components/device/DeviceContext'
import { DeviceWindow, type WindowState } from '@/components/device/DeviceWindow'
import { SELECT, TopologyCanvas, type Highlight, type Tool } from '@/components/topology/TopologyCanvas'
import { BottomBar, type PduRecord, type SimMode } from '@/components/workspace/BottomBar'
import { LabPanel, useSubmissions } from '@/components/workspace/LabPanel'
import { SimPanel } from '@/components/workspace/SimPanel'
import { SubmitDialog } from '@/components/workspace/SubmitDialog'
import { TopBar } from '@/components/workspace/TopBar'
import { YamlDialog } from '@/components/workspace/YamlDialog'
import { api } from '@/lib/api'
import { readStore, useLoad, useStudent, useUndo, writeStore } from '@/lib/hooks'
import { buildHighlight, emptyTopology, fromYaml, normalize, toYaml } from '@/lib/topology'
import type { Issue, Lab, Leases, Report, SimEvent, Topology } from '@/lib/types'
import { cn } from '@/lib/utils'

const draftKey = (labId?: string) => `netlab:v2:draft:${labId ?? 'sandbox'}`

/** "/" is the free workspace; "/labs/:labId" is the same screen with a lab window. */
export function WorkspacePage() {
  const { labId } = useParams()
  const lab = useLoad<Lab | null>(() => (labId ? api.lab(labId) : Promise.resolve(null)), [labId])
  if (labId && lab.error)
    return (
      <div className="space-y-2 p-8 text-sm">
        <p className="text-red-600">This lab could not be opened: {lab.error}</p>
        <Link to="/" className="font-medium underline">
          Go to the free workspace
        </Link>
      </div>
    )
  if (labId && lab.data?.id !== labId)
    return (
      <div className="flex h-dvh items-center justify-center text-muted-foreground">
        <Loader2Icon className="animate-spin" />
      </div>
    )
  return <Workspace key={labId ?? 'sandbox'} lab={labId ? lab.data : null} />
}

function starter(lab: Lab | null): Topology {
  try {
    return lab ? fromYaml(lab.starterTopology) : emptyTopology()
  } catch {
    return emptyTopology()
  }
}

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))

function Workspace({ lab }: { lab: Lab | null }) {
  const [student] = useStudent()
  const sessionId = useMemo(() => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`), [])
  const history = useUndo<Topology>(() => {
    const draft = readStore<Topology | null>(draftKey(lab?.id), null)
    return draft ? normalize(draft) : starter(lab)
  })
  const { value: topology, set, undo, redo } = history
  const [tool, setTool] = useState<Tool>(SELECT)
  const [labels, setLabels] = useState(true)
  const [issues, setIssues] = useState<Issue[]>([])
  const [leases, setLeases] = useState<Leases>({})
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const [windows, setWindows] = useState<WindowState[]>([])
  const [yamlOpen, setYamlOpen] = useState(false)
  // lab
  const [labOpen, setLabOpen] = useState(true)
  const [report, setReport] = useState<Report | null>(null)
  const [running, setRunning] = useState(false)
  const [submitOpen, setSubmitOpen] = useState(false)
  const [submissions, reloadSubmissions] = useSubmissions(lab?.id, student.name)
  // packets
  const [mode, setMode] = useState<SimMode>('realtime')
  const [dock, setDock] = useState<'lab' | 'sim'>('lab')
  const [pdus, setPdus] = useState<PduRecord[]>([])
  const [selectedPdu, setSelectedPdu] = useState<number | null>(null)
  const [events, setEvents] = useState<SimEvent[]>([])
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)

  const labs = useLoad(() => api.labs(), [])
  const mine = useLoad(() => (student.name ? api.submissions({ student: student.name }) : Promise.resolve([])), [student.name, submissions])
  const best = useMemo(() => {
    const map = new Map<string, number>()
    for (const s of mine.data ?? []) map.set(s.labId, Math.max(map.get(s.labId) ?? 0, s.score))
    return map
  }, [mine.data])

  useEffect(() => {
    document.title = lab ? `${lab.title} - NETLAB` : 'NETLAB'
  }, [lab])

  const setTopology = useCallback(
    (t: Topology) => {
      set(t)
      setHighlight(null)
      setSelectedPdu(null)
    },
    [set],
  )

  useEffect(() => {
    writeStore(draftKey(lab?.id), topology)
    let alive = true
    const timer = setTimeout(() => {
      api
        .validate(topology, lab?.id)
        .then((r) => {
          if (!alive) return
          setIssues(r.issues)
          setLeases(r.leases)
        })
        .catch(() => {})
    }, 200)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [topology, lab?.id])

  // close windows of deleted devices
  useEffect(() => {
    setWindows((ws) => (ws.every((w) => topology.devices[w.device]) ? ws : ws.filter((w) => topology.devices[w.device])))
  }, [topology.devices])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return setTool(SELECT)
      if (!(e.ctrlKey || e.metaKey) || typing(e.target)) return
      const key = e.key.toLowerCase()
      if (key === 'z' || key === 'y') {
        e.preventDefault()
        if (key === 'y' || e.shiftKey) redo()
        else undo()
        setHighlight(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo])

  // Simulation mode playback
  useEffect(() => {
    if (!playing) return
    if (index >= events.length - 1) return setPlaying(false)
    const t = setTimeout(() => setIndex((i) => i + 1), 1000)
    return () => clearTimeout(t)
  }, [playing, index, events.length])

  const openDevice = (name: string) => {
    setWindows((ws) => {
      const top = Math.max(0, ...ws.map((w) => w.z)) + 1
      if (ws.some((w) => w.device === name)) return ws.map((w) => (w.device === name ? { ...w, z: top } : w))
      const n = ws.length % 5
      return [...ws, { device: name, x: 60 + n * 36, y: 30 + n * 28, z: top, tab: '' }]
    })
  }

  const onRenamed = useCallback((from: string, to: string) => {
    setWindows((ws) => ws.map((w) => (w.device === from ? { ...w, device: to } : w)))
  }, [])

  const sendPdu = async (from: string, to: string) => {
    try {
      const result = await api.pdu({ sessionId, topology, from, to, proto: 'icmp' })
      const rec: PduRecord = { id: Date.now(), from, to, result }
      setPdus((p) => [...p, rec].slice(-50))
      if (mode === 'simulation') {
        setEvents(result.events)
        setIndex(0)
        setPlaying(true)
        setDock('sim')
      } else {
        setSelectedPdu(rec.id)
        setHighlight(buildHighlight(topology, result.path, result.ok))
      }
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const changeMode = (m: SimMode) => {
    setMode(m)
    setPlaying(false)
    setHighlight(null)
    setSelectedPdu(null)
    setDock(m === 'simulation' ? 'sim' : 'lab')
  }

  const check = async () => {
    if (!lab) return
    setRunning(true)
    try {
      setReport(await api.simulate(lab.id, topology))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRunning(false)
    }
  }

  const startOver = () => {
    setTopology(starter(lab))
    setReport(null)
    setPdus([])
    setEvents([])
    toast(lab ? 'The lab is back to its starting network.' : 'Started a new network.', { action: { label: 'Undo', onClick: undo } })
  }

  const save = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([toYaml(topology)], { type: 'text/yaml' }))
    a.download = `${lab?.id ?? 'network'}.yaml`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const openFile = (text: string) => {
    try {
      setTopology(fromYaml(text))
    } catch (e) {
      toast.error(`That file could not be opened: ${(e as Error).message}`)
    }
  }

  const simulating = mode === 'simulation'
  const showLab = !!lab && labOpen
  const panel = simulating && (dock === 'sim' || !showLab) ? 'sim' : showLab ? 'lab' : null

  return (
    <DeviceProvider topology={topology} leases={leases} issues={issues} onChange={setTopology} onRenamed={onRenamed} sessionId={sessionId}>
      <div className="flex h-dvh flex-col overflow-hidden bg-white">
        <TopBar
          title={lab?.title ?? 'Free workspace'}
          labId={lab?.id}
          labs={labs.data ?? []}
          best={best}
          tool={tool}
          onTool={setTool}
          undo={undo}
          redo={redo}
          canUndo={history.canUndo}
          canRedo={history.canRedo}
          labels={labels}
          onLabels={() => setLabels((v) => !v)}
          labOpen={labOpen}
          onLabOpen={() => setLabOpen((v) => !v)}
          onNew={startOver}
          onOpenFile={openFile}
          onSave={save}
          onYaml={() => setYamlOpen(true)}
        />

        <div className="flex min-h-0 flex-1">
          <section className="relative min-w-0 flex-1 overflow-hidden" aria-label="Workspace">
            <TopologyCanvas
              topology={topology}
              onChange={setTopology}
              tool={tool}
              onTool={setTool}
              labels={labels}
              leases={leases}
              onOpenDevice={openDevice}
              onPacket={sendPdu}
              onBackgroundClick={() => {
                setHighlight(null)
                setSelectedPdu(null)
              }}
              highlight={simulating ? null : highlight}
              activeEvent={simulating ? (events[index] ?? null) : null}
              issues={issues}
            >
              {Object.keys(topology.devices).length === 0 && tool.kind === 'select' && <Welcome labs={lab ? [] : (labs.data ?? [])} />}
            </TopologyCanvas>
            <div className="pointer-events-none absolute inset-0 overflow-hidden">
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
          </section>

          {panel && (
            <aside className="flex w-[350px] shrink-0 flex-col border-l border-slate-300 bg-white" aria-label={panel === 'lab' ? 'Lab window' : 'Simulation'}>
              {simulating && showLab && (
                <div className="flex border-b border-slate-300 bg-slate-100 text-xs font-medium">
                  {(['lab', 'sim'] as const).map((d) => (
                    <button key={d} onClick={() => setDock(d)} aria-pressed={panel === d} className={cn('flex-1 py-1.5', panel === d ? 'bg-white text-slate-900' : 'text-slate-500 hover:text-slate-900')}>
                      {d === 'lab' ? 'Lab' : 'Simulation'}
                    </button>
                  ))}
                </div>
              )}
              <div className="min-h-0 flex-1">
                {panel === 'sim' && (
                  <SimPanel events={events} index={index} playing={playing} onIndex={(i) => setIndex(Math.max(0, Math.min(events.length - 1, i)))} onPlay={setPlaying} />
                )}
                {lab && (
                  <div className={cn('h-full', panel !== 'lab' && 'hidden')}>
                    <LabPanel
                      lab={lab}
                      issues={issues}
                      report={report}
                      running={running}
                      submissions={submissions}
                      onCheck={check}
                      onSubmit={() => setSubmitOpen(true)}
                      onReset={startOver}
                      onClose={() => setLabOpen(false)}
                      onShowPath={(r) => setHighlight(buildHighlight(topology, r.path, r.passed))}
                    />
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>

        <BottomBar
          tool={tool}
          onTool={setTool}
          mode={mode}
          onMode={changeMode}
          pdus={pdus}
          selected={selectedPdu}
          onSelect={(id) => {
            setSelectedPdu(id)
            const rec = pdus.find((p) => p.id === id)
            if (rec && simulating) {
              setEvents(rec.result.events)
              setIndex(0)
              setDock('sim')
            }
            setHighlight(rec ? buildHighlight(topology, rec.result.path, rec.result.ok) : null)
          }}
          onAgain={(p) => sendPdu(p.from, p.to)}
          onClear={() => {
            setPdus([])
            setHighlight(null)
          }}
        />
      </div>

      <YamlDialog open={yamlOpen} onOpenChange={setYamlOpen} topology={topology} onApply={setTopology} />
      {lab && <SubmitDialog open={submitOpen} onOpenChange={setSubmitOpen} labId={lab.id} topology={topology} issues={issues} onSubmitted={reloadSubmissions} />}
    </DeviceProvider>
  )
}

function Welcome({ labs }: { labs: { id: string; title: string; points: number }[] }) {
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div className="max-w-md text-center text-sm text-slate-600">
        <p className="text-base font-semibold text-slate-900">Build a network</p>
        <p className="mt-1">Drag devices from the bar below into this space, connect them with a cable, and click a device to set it up.</p>
        {labs.length > 0 && (
          <div className="pointer-events-auto mt-5 rounded-lg border border-slate-200 bg-white text-left">
            <p className="border-b px-3 py-2 text-xs font-semibold text-slate-500">Or open a graded lab</p>
            {labs.map((l) => (
              <Link key={l.id} to={`/labs/${l.id}`} className="flex items-center justify-between px-3 py-1.5 text-slate-900 last:rounded-b-lg hover:bg-sky-50">
                {l.title} <span className="text-xs text-slate-500">{l.points} points</span>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
