import { CableIcon, RotateCwIcon, Trash2Icon, ZapIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { DeviceIcon } from '@/components/topology/DeviceIcon'
import { SELECT, type Tool } from '@/components/topology/TopologyCanvas'
import type { DeviceType, PduResult } from '@/lib/types'
import { cn } from '@/lib/utils'

export type PduRecord = { id: number; from: string; to: string; result: PduResult }
export type SimMode = 'realtime' | 'simulation'

const GROUPS: { title: string; items: { type: DeviceType; name: string; model: string }[] }[] = [
  { title: 'Network devices', items: [{ type: 'router', name: 'Router', model: '2911' }, { type: 'switch', name: 'Switch', model: '2960' }] },
  { title: 'End devices', items: [{ type: 'pc', name: 'PC', model: 'desktop' }, { type: 'server', name: 'Server', model: 'web, SSH' }] },
]

function Tile({ active, label, note, title, onClick, drag, children }: {
  active: boolean
  label: string
  note: string
  title: string
  onClick: () => void
  drag?: DeviceType
  children: ReactNode
}) {
  return (
    <button
      title={title}
      aria-pressed={active}
      draggable={!!drag}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/netlab', drag ?? '')
        e.dataTransfer.effectAllowed = 'move'
      }}
      onClick={onClick}
      className={cn(
        'flex h-full w-[76px] flex-col items-center justify-center rounded-md border text-slate-700 transition-colors',
        active ? 'border-sky-600 bg-sky-100' : 'border-transparent hover:border-slate-300 hover:bg-white',
      )}
    >
      <span className="flex h-9 items-center justify-center">{children}</span>
      <span className="mt-0.5 text-xs leading-tight font-medium">{label}</span>
      <span className="text-[10px] leading-tight text-slate-500">{note}</span>
    </button>
  )
}

export function BottomBar({ tool, onTool, mode, onMode, pdus, selected, onSelect, onAgain, onClear }: {
  tool: Tool
  onTool: (t: Tool) => void
  mode: SimMode
  onMode: (m: SimMode) => void
  pdus: PduRecord[]
  selected: number | null
  onSelect: (id: number | null) => void
  onAgain: (p: PduRecord) => void
  onClear: () => void
}) {
  const group = (title: string, children: ReactNode) => (
    <div className="flex flex-col border-r border-slate-300 px-2 py-1.5">
      <span className="px-1 text-[11px] font-semibold text-slate-500">{title}</span>
      <div className="flex min-h-0 flex-1 gap-0.5 pt-0.5">{children}</div>
    </div>
  )
  return (
    <div className="flex h-[112px] shrink-0 border-t border-slate-300 bg-slate-100">
      {GROUPS.map((g) => (
        <div key={g.title} className="contents">
          {group(
            g.title,
            g.items.map((i) => {
              const active = tool.kind === 'place' && tool.type === i.type
              return (
                <Tile
                  key={i.type}
                  drag={i.type}
                  active={active}
                  label={i.name}
                  note={i.model}
                  title={`Drag a ${i.name} into the workspace, or click here and then click where it should go`}
                  onClick={() => onTool(active ? SELECT : { kind: 'place', type: i.type })}
                >
                  <DeviceIcon type={i.type} className="h-9 w-13" />
                </Tile>
              )
            }),
          )}
        </div>
      ))}
      {group(
        'Connections',
        [true, false].map((auto) => {
          const active = tool.kind === 'cable' && tool.auto === auto
          return (
            <Tile
              key={String(auto)}
              active={active}
              label={auto ? 'Automatic' : 'Cable'}
              note={auto ? 'picks the ports' : 'you pick ports'}
              title={auto ? 'Click two devices to connect them on their first free ports' : 'Click a device, choose a port, then do the same on the other device'}
              onClick={() => onTool(active ? SELECT : { kind: 'cable', auto })}
            >
              {auto ? <ZapIcon className="size-7 fill-amber-400 text-amber-600" /> : <CableIcon className="size-7 text-slate-700" />}
            </Tile>
          )
        }),
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 px-2.5 pt-1.5 pb-1">
          <span className="text-[11px] font-semibold text-slate-500">Packets</span>
          {pdus.length > 0 && (
            <button onClick={onClear} className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900">
              <Trash2Icon className="size-3" /> Clear
            </button>
          )}
          <div className="ml-auto flex rounded-md border border-slate-300 bg-white p-0.5" role="group" aria-label="Mode">
            {(['realtime', 'simulation'] as const).map((m) => (
              <button
                key={m}
                aria-pressed={mode === m}
                title={m === 'realtime' ? 'Packets arrive at once' : 'Watch every packet step by step'}
                onClick={() => onMode(m)}
                className={cn('rounded px-3 py-0.5 text-xs font-medium capitalize', mode === m ? 'bg-sky-600 text-white' : 'text-slate-600 hover:text-slate-900')}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
        <div className="mx-2.5 mb-2 min-h-0 flex-1 overflow-auto rounded border border-slate-300 bg-white">
          {pdus.length === 0 ? (
            <p className="p-2 text-xs text-slate-500">To send a ping, click Packet in the toolbar, then the sender, then the receiver.</p>
          ) : (
            <table className="w-full text-xs">
              <tbody>
                {[...pdus].reverse().map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => onSelect(selected === r.id ? null : r.id)}
                    title="Show the path in the workspace"
                    className={cn('cursor-pointer border-b border-slate-100 hover:bg-slate-50', selected === r.id && 'bg-sky-50')}
                  >
                    <td className={cn('w-20 py-1 pl-2 font-semibold', r.result.ok ? 'text-emerald-600' : 'text-red-600')}>{r.result.ok ? 'Successful' : 'Failed'}</td>
                    <td className="w-px py-1 pr-3 whitespace-nowrap">
                      {r.from} to {r.to}
                    </td>
                    <td className="max-w-0 truncate py-1 text-slate-500" title={r.result.reason}>
                      {r.result.ok ? r.result.path.join(' > ') : r.result.reason}
                    </td>
                    <td className="w-8 py-0.5 pr-1 text-right">
                      <button
                        aria-label={`Send ${r.from} to ${r.to} again`}
                        title="Send again"
                        className="rounded p-1 text-slate-500 hover:bg-slate-200"
                        onClick={(e) => {
                          e.stopPropagation()
                          onAgain(r)
                        }}
                      >
                        <RotateCwIcon className="size-3" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}
