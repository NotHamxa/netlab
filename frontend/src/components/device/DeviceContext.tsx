import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { bootBanner, initialPrompt, normalize } from '@/lib/topology'
import type { ConsoleState, Topology } from '@/lib/types'

export type TermLine = { text: string; kind: 'out' | 'cmd' }
export type TermState = { lines: TermLine[]; prompt: string; state: ConsoleState; history: string[] }

type Ctx = {
  sessionId: string
  topology: Topology
  readOnly: boolean
  setTopology: (t: Topology) => void
  getTopology: () => Topology
  terminal: (device: string) => TermState
  renameTerminal: (from: string, to: string) => void
  equivalent: (device: string) => string[]
  /** Run IOS commands on a router/switch starting in global config mode (what the Config tab does). */
  runCommands: (device: string, commands: string[]) => Promise<{ device: string; outputs: string[] }>
  onRenamed: (from: string, to: string) => void
}

const DeviceCtx = createContext<Ctx | null>(null)

export function useDevices(): Ctx {
  const ctx = useContext(DeviceCtx)
  if (!ctx) throw new Error('DeviceProvider missing')
  return ctx
}

export function DeviceProvider({
  topology,
  onChange,
  onRenamed,
  sessionId,
  children,
}: {
  topology: Topology
  onChange: (t: Topology) => void
  onRenamed: (from: string, to: string) => void
  sessionId: string
  children: ReactNode
}) {
  const topoRef = useRef(topology)
  topoRef.current = topology
  const terms = useRef(new Map<string, TermState>())
  const equiv = useRef(new Map<string, string[]>())

  const setTopology = useCallback(
    (t: Topology) => {
      topoRef.current = t
      onChange(t)
    },
    [onChange],
  )

  const terminal = useCallback((device: string) => {
    let t = terms.current.get(device)
    if (!t) {
      const d = topoRef.current.devices[device]
      t = { lines: [{ text: bootBanner(device, d?.type ?? 'pc'), kind: 'out' }], prompt: initialPrompt(device, d?.type ?? 'pc'), state: {}, history: [] }
      terms.current.set(device, t)
    }
    return t
  }, [])

  const renameTerminal = useCallback((from: string, to: string) => {
    for (const store of [terms.current, equiv.current] as Map<string, unknown>[]) {
      const v = store.get(from)
      if (v !== undefined) {
        store.set(to, v)
        store.delete(from)
      }
    }
  }, [])

  const equivalent = useCallback((device: string) => {
    let list = equiv.current.get(device)
    if (!list) {
      list = []
      equiv.current.set(device, list)
    }
    return list
  }, [])

  const runCommands = useCallback(
    async (device: string, commands: string[]) => {
      let topo = topoRef.current
      let state: ConsoleState = { mode: 'config' }
      let dev = device
      const outputs: string[] = []
      for (const line of commands) {
        const res = await api.console({ sessionId, topology: topo, device: dev, line, state })
        state = res.state
        if (res.topology) topo = normalize(res.topology)
        if (res.output) outputs.push(res.output)
        equivalent(dev).push(line)
        if (res.renamed && res.renamed !== dev) {
          renameTerminal(dev, res.renamed)
          onRenamed(dev, res.renamed)
          dev = res.renamed
        }
      }
      setTopology(topo)
      return { device: dev, outputs }
    },
    [sessionId, equivalent, renameTerminal, onRenamed, setTopology],
  )

  const value = useMemo<Ctx>(
    () => ({
      sessionId,
      topology,
      readOnly: false,
      setTopology,
      getTopology: () => topoRef.current,
      terminal,
      renameTerminal,
      equivalent,
      runCommands,
      onRenamed,
    }),
    [sessionId, topology, setTopology, terminal, renameTerminal, equivalent, runCommands, onRenamed],
  )
  return <DeviceCtx.Provider value={value}>{children}</DeviceCtx.Provider>
}
