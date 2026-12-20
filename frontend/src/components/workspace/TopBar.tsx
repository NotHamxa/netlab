import { CheckIcon, EraserIcon, MailIcon, MousePointer2Icon, Redo2Icon, Undo2Icon, UserIcon } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { StudentDialog } from '@/components/AppShell'
import { SELECT, type Tool } from '@/components/topology/TopologyCanvas'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useHealth, useStudent } from '@/lib/hooks'
import type { LabSummary } from '@/lib/types'
import { cn } from '@/lib/utils'

function Menu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="rounded px-2.5 py-1 text-sm hover:bg-slate-200 data-[state=open]:bg-slate-200">{label}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const Shortcut = ({ children }: { children: string }) => <span className="ml-auto pl-6 text-xs text-slate-400">{children}</span>

function ToolButton({ icon: Icon, label, title, active, disabled, onClick }: {
  icon: typeof MailIcon
  label: string
  title: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      title={title}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[13px] font-medium disabled:opacity-35',
        active ? 'border-sky-600 bg-sky-100 text-sky-950' : 'border-transparent text-slate-700 enabled:hover:border-slate-300 enabled:hover:bg-white',
      )}
    >
      <Icon className="size-4" /> {label}
    </button>
  )
}

type Props = {
  title: string
  labId?: string
  labs: LabSummary[]
  best: Map<string, number>
  tool: Tool
  onTool: (t: Tool) => void
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
  labels: boolean
  onLabels: () => void
  labOpen: boolean
  onLabOpen: () => void
  onNew: () => void
  onOpenFile: (text: string) => void
  onSave: () => void
  onYaml: () => void
}

export function TopBar(p: Props) {
  const [student] = useStudent()
  const health = useHealth()
  const [nameOpen, setNameOpen] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const toggle = (t: Tool) => p.onTool(p.tool.kind === t.kind ? SELECT : t)
  const status = !health ? ['bg-slate-400', 'Connecting'] : health.status !== 'ok' ? ['bg-red-500', 'Server offline']
    : health.docker ? ['bg-emerald-500', 'Docker ready'] : ['bg-amber-400', 'Docker off']

  return (
    <header className="shrink-0 border-b border-slate-300 bg-slate-100 text-slate-800">
      <div className="flex h-9 items-center gap-0.5 px-2">
        <span className="px-2 text-sm font-bold tracking-tight">NETLAB</span>
        <Menu label="File">
          <DropdownMenuItem onClick={p.onNew}>{p.labId ? 'New (start this lab over)' : 'New'}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => file.current?.click()}>Open file...</DropdownMenuItem>
          <DropdownMenuItem onClick={p.onSave}>Save as file</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={p.onYaml}>Edit as YAML text...</DropdownMenuItem>
        </Menu>
        <Menu label="Edit">
          <DropdownMenuItem disabled={!p.canUndo} onClick={p.undo}>Undo <Shortcut>Ctrl+Z</Shortcut></DropdownMenuItem>
          <DropdownMenuItem disabled={!p.canRedo} onClick={p.redo}>Redo <Shortcut>Ctrl+Y</Shortcut></DropdownMenuItem>
        </Menu>
        <Menu label="View">
          <DropdownMenuItem onClick={p.onLabels}>
            <CheckIcon className={cn(!p.labels && 'opacity-0')} /> Port and address labels
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!p.labId} onClick={p.onLabOpen}>
            <CheckIcon className={cn(!(p.labId && p.labOpen) && 'opacity-0')} /> Lab window
          </DropdownMenuItem>
        </Menu>
        <Menu label="Labs">
          <DropdownMenuItem asChild>
            <Link to="/">
              <CheckIcon className={cn(p.labId && 'opacity-0')} /> Free workspace
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {p.labs.map((l) => {
            const score = p.best.get(l.id)
            return (
              <DropdownMenuItem key={l.id} asChild>
                <Link to={`/labs/${l.id}`}>
                  <CheckIcon className={cn(p.labId !== l.id && 'opacity-0')} /> {l.title}
                  <span className={cn('ml-auto pl-6 text-xs tabular-nums', score === l.points ? 'font-semibold text-emerald-600' : 'text-slate-400')}>
                    {score === undefined ? `${l.points} points` : `${score}/${l.points}`}
                  </span>
                </Link>
              </DropdownMenuItem>
            )
          })}
        </Menu>
        <Link to="/instructor" className="rounded px-2.5 py-1 text-sm hover:bg-slate-200">
          Instructor
        </Link>
        <span className="mx-auto truncate px-4 text-xs text-slate-500">{p.title}</span>
        <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-slate-600" title={health?.dockerError ?? 'Submissions are graded in Docker'}>
          <span className={cn('size-2 rounded-full', status[0])} /> {status[1]}
        </span>
        <button onClick={() => setNameOpen(true)} className="ml-2 flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium whitespace-nowrap hover:bg-slate-200">
          <UserIcon className="size-3.5" /> {student.name || 'Set your name'}
        </button>
      </div>
      <div className="flex h-11 items-center gap-1 border-t border-slate-200 bg-slate-50 px-2">
        <ToolButton icon={Undo2Icon} label="Undo" title="Undo (Ctrl+Z)" disabled={!p.canUndo} onClick={p.undo} />
        <ToolButton icon={Redo2Icon} label="Redo" title="Redo (Ctrl+Y)" disabled={!p.canRedo} onClick={p.redo} />
        <span className="mx-1.5 h-5 w-px bg-slate-300" />
        <ToolButton icon={MousePointer2Icon} label="Select" title="Click a device to open it, drag to move it (Esc)" active={p.tool.kind === 'select'} onClick={() => p.onTool(SELECT)} />
        <ToolButton icon={EraserIcon} label="Delete" title="Click devices or cables to delete them" active={p.tool.kind === 'delete'} onClick={() => toggle({ kind: 'delete' })} />
        <ToolButton icon={MailIcon} label="Packet" title="Send a ping: click the sender, then the receiver" active={p.tool.kind === 'packet'} onClick={() => toggle({ kind: 'packet' })} />
      </div>
      <input
        ref={file}
        type="file"
        accept=".yaml,.yml"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          f?.text().then(p.onOpenFile)
        }}
      />
      <StudentDialog open={nameOpen} onOpenChange={setNameOpen} />
    </header>
  )
}
