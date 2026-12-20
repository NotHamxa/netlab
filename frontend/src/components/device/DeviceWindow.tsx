import { XIcon } from 'lucide-react'
import { useRef, type PointerEvent } from 'react'
import { DeviceIcon } from '@/components/topology/DeviceIcon'
import { Button } from '@/components/ui/button'
import { TYPE_LABEL } from '@/lib/topology'
import { cn } from '@/lib/utils'
import { useDevices } from './DeviceContext'
import { HostConfig, HostDesktop } from './HostPanels'
import { RouterConfig } from './RouterConfig'
import { SwitchConfig } from './SwitchConfig'
import { Terminal } from './Terminal'

export type WindowState = { device: string; x: number; y: number; z: number; tab: string }

/** A Packet Tracer style device window: draggable, with Config / CLI / Desktop tabs. */
export function DeviceWindow({
  win,
  onChange,
  onFocus,
  onClose,
}: {
  win: WindowState
  onChange: (w: WindowState) => void
  onFocus: () => void
  onClose: () => void
}) {
  const ctx = useDevices()
  const dev = ctx.topology.devices[win.device]
  const drag = useRef<{ dx: number; dy: number } | null>(null)
  if (!dev) return null
  const isHost = dev.type === 'pc' || dev.type === 'server'
  const tabs = isHost ? ['Config', 'Desktop'] : ['Config', 'CLI']
  const tab = tabs.includes(win.tab) ? win.tab : isHost ? 'Desktop' : 'CLI'

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    drag.current = { dx: e.clientX - win.x, dy: e.clientY - win.y }
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    onFocus()
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    onChange({ ...win, x: Math.max(0, e.clientX - drag.current.dx), y: Math.max(0, e.clientY - drag.current.dy) })
  }

  return (
    <div
      className="absolute flex h-[min(520px,85%)] w-[min(640px,92%)] min-h-64 min-w-96 resize flex-col overflow-hidden rounded-xl border bg-background shadow-2xl"
      style={{ left: win.x, top: win.y, zIndex: 20 + win.z }}
      onPointerDownCapture={onFocus}
    >
      <div
        className="flex cursor-move items-center gap-2 border-b bg-gradient-to-b from-slate-50 to-slate-100 px-3 py-1.5 select-none"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={() => (drag.current = null)}
      >
        <DeviceIcon type={dev.type} className="h-5 w-7" />
        <span className="text-sm font-semibold">{win.device}</span>
        <span className="text-xs text-muted-foreground">{TYPE_LABEL[dev.type]}</span>
        <Button variant="ghost" size="icon-xs" className="ml-auto" onClick={onClose} aria-label={`Close ${win.device}`}>
          <XIcon />
        </Button>
      </div>
      <div className="flex gap-0.5 border-b bg-slate-50 px-2 pt-1">
        {tabs.map((t) => (
          <button
            key={t}
            onClick={() => onChange({ ...win, tab: t })}
            className={cn(
              'rounded-t-md border border-b-0 px-3 py-1 text-xs font-medium',
              t === tab ? 'border-border bg-background' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {t}
          </button>
        ))}
      </div>
      <div className={cn('min-h-0 flex-1', tab === 'Config' ? 'overflow-auto' : 'overflow-hidden')}>
        {tab === 'CLI' && <Terminal device={win.device} />}
        {tab === 'Desktop' && <HostDesktop device={win.device} />}
        {tab === 'Config' && dev.type === 'router' && <RouterConfig device={win.device} />}
        {tab === 'Config' && dev.type === 'switch' && <SwitchConfig device={win.device} />}
        {tab === 'Config' && isHost && <HostConfig device={win.device} />}
      </div>
    </div>
  )
}
