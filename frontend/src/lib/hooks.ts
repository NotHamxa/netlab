import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { api } from './api'
import type { Health } from './types'

// --- tiny localStorage helpers (wrapped: storage can be blocked) ---------------
export function readStore<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export function writeStore(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}

// --- the student's identity (no login yet: name kept in the browser) -----------
export type Student = { name: string; rollNumber: string }
const STUDENT_KEY = 'netlab:student'
const listeners = new Set<() => void>()
let cached: Student = readStore<Student>(STUDENT_KEY, { name: '', rollNumber: '' })

export function useStudent(): [Student, (s: Student) => void] {
  const student = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => cached,
  )
  const set = useCallback((s: Student) => {
    cached = { name: s.name.trim(), rollNumber: s.rollNumber.trim() }
    writeStore(STUDENT_KEY, cached)
    listeners.forEach((l) => l())
  }, [])
  return [student, set]
}

// --- backend / Docker status ----------------------------------------------------
export function useHealth(): Health | null {
  const [health, setHealth] = useState<Health | null>(null)
  useEffect(() => {
    let alive = true
    const load = () =>
      api
        .health()
        .then((h) => alive && setHealth(h))
        .catch(() => alive && setHealth({ status: 'down', docker: false, dockerError: 'backend not reachable', labs: 0 }))
    load()
    const timer = setInterval(load, 15000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])
  return health
}

/** A value with undo and redo. */
export function useUndo<T>(initial: () => T) {
  const [s, setS] = useState(() => ({ past: [] as T[], now: initial(), future: [] as T[] }))
  const set = useCallback((next: T) => setS((h) => (next === h.now ? h : { past: [...h.past, h.now].slice(-100), now: next, future: [] })), [])
  const undo = useCallback(
    () => setS((h) => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future] } : h)),
    [],
  )
  const redo = useCallback(() => setS((h) => (h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h)), [])
  return { value: s.now, set, undo, redo, canUndo: s.past.length > 0, canRedo: s.future.length > 0 }
}

/** Fetch helper for page data. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    setError(null)
    load()
      .then((d) => alive && setData(d))
      .catch((e: Error) => alive && setError(e.message))
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])
  return { data, error, reload: () => setTick((t) => t + 1) }
}
