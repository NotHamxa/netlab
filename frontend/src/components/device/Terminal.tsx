import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { bootBanner, normalize } from '@/lib/topology'
import { useDevices } from './DeviceContext'

/** IOS CLI (routers, switches) or Command Prompt (PCs), backed by /api/console. */
export function Terminal({ device }: { device: string }) {
  const ctx = useDevices()
  const term = ctx.terminal(device)
  const [, force] = useState(0)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [histPos, setHistPos] = useState<number | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const isHost = ['pc', 'server'].includes(ctx.getTopology().devices[device]?.type ?? 'pc')

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  })
  useEffect(() => {
    inputRef.current?.focus()
  }, [device])

  const submit = () => {
    const line = input
    setInput('')
    setHistPos(null)
    return run(line)
  }

  /** Pasting several lines (for example from the cheat sheet) types them one after another, like a real console. */
  const pasteLines = async (lines: string[]) => {
    for (const line of lines) await run(line)
  }

  const run = async (line: string) => {
    term.lines.push({ text: term.prompt + line, kind: 'cmd' })
    if (line.trim()) term.history.push(line)
    if (isHost && line.trim().toLowerCase() === 'cls') {
      term.lines = []
      force((n) => n + 1)
      return
    }
    if (!line.trim()) {
      force((n) => n + 1)
      return
    }
    setBusy(true)
    force((n) => n + 1)
    try {
      const res = await ctx.inTurn(async () => {
        const r = await api.console({ sessionId: ctx.sessionId, topology: ctx.getTopology(), device, line, state: term.state })
        if (r.topology) ctx.setTopology(normalize(r.topology))
        return r
      })
      term.state = res.state
      term.prompt = res.prompt
      if (res.output) term.lines.push({ text: res.output, kind: 'out' })
      if (res.renamed && res.renamed !== device) {
        ctx.renameTerminal(device, res.renamed)
        ctx.onRenamed(device, res.renamed)
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
      force((n) => n + 1)
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!busy) submit()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!term.history.length) return
      const pos = histPos === null ? term.history.length - 1 : Math.max(0, histPos - 1)
      setHistPos(pos)
      setInput(term.history[pos])
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (histPos === null) return
      const pos = histPos + 1
      if (pos >= term.history.length) {
        setHistPos(null)
        setInput('')
      } else {
        setHistPos(pos)
        setInput(term.history[pos])
      }
    } else if (e.key === 'Tab') {
      e.preventDefault()
      if (isHost || !input.trim()) return
      api
        .complete({ topology: ctx.getTopology(), device, line: input, state: term.state })
        .then((r) => setInput((now) => (now === input ? r.line : now)))
        .catch(() => {})
    } else if (e.key === '?' && !isHost) {
      // like IOS: help appears at once and the line stays as you typed it
      e.preventDefault()
      const line = input
      term.lines.push({ text: `${term.prompt}${line}?`, kind: 'cmd' })
      api
        .console({ sessionId: ctx.sessionId, topology: ctx.getTopology(), device, line: `${line}?`, state: term.state })
        .then((r) => term.lines.push({ text: r.output, kind: 'out' }))
        .catch((err: Error) => toast.error(err.message))
        .finally(() => force((n) => n + 1))
    } else if (e.key === 'l' && e.ctrlKey) {
      e.preventDefault()
      term.lines = [{ text: bootBanner(device, isHost ? 'pc' : 'router').split('\n')[0], kind: 'out' }]
      force((n) => n + 1)
    }
  }

  return (
    <div
      ref={scroller}
      onClick={() => inputRef.current?.focus()}
      className="h-full min-h-0 overflow-auto bg-black px-3 py-2 font-mono text-[12.5px] leading-[1.35] text-zinc-100"
    >
      {term.lines.map((l, i) => (
        <pre key={i} className={l.kind === 'cmd' ? 'whitespace-pre-wrap text-zinc-100' : 'whitespace-pre-wrap text-zinc-300'}>
          {l.text}
        </pre>
      ))}
      <div className="flex items-center">
        <span className="whitespace-pre">{term.prompt}</span>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKey}
          onPaste={(e) => {
            const lines = e.clipboardData.getData('text').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean)
            if (lines.length < 2 || busy) return
            e.preventDefault()
            pasteLines(lines)
          }}
          spellCheck={false}
          autoComplete="off"
          aria-label={`${device} command line`}
          className="min-w-0 flex-1 bg-transparent text-zinc-100 caret-zinc-100 outline-none"
        />
        {busy && <span className="ml-2 animate-pulse text-zinc-500">...</span>}
      </div>
    </div>
  )
}
