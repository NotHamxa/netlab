import { NetworkIcon, UserIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { NavLink, Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useHealth, useStudent } from '@/lib/hooks'
import { cn } from '@/lib/utils'

export function StudentDialog({ open, onOpenChange, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; onSaved?: () => void }) {
  const [student, setStudent] = useStudent()
  const [name, setName] = useState(student.name)
  const [roll, setRoll] = useState(student.rollNumber)
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setName(student.name)
          setRoll(student.rollNumber)
        }
        onOpenChange(o)
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim()) return
            setStudent({ name, rollNumber: roll })
            onOpenChange(false)
            onSaved?.()
          }}
        >
          <DialogHeader>
            <DialogTitle>Who are you?</DialogTitle>
            <DialogDescription>There are no accounts yet. Your name is saved in this browser and attached to your submissions.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="student-name">Name</Label>
            <Input id="student-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="student-roll">Roll number (optional)</Label>
            <Input id="student-roll" value={roll} onChange={(e) => setRoll(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim()}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AppShell({ children, fullHeight }: { children: ReactNode; fullHeight?: boolean }) {
  const [student] = useStudent()
  const health = useHealth()
  const [open, setOpen] = useState(false)
  const nav = ({ isActive }: { isActive: boolean }) =>
    cn('rounded-md px-3 py-1.5 text-sm font-medium transition-colors', isActive ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground')

  const dockerLabel = !health ? 'checking...' : health.status !== 'ok' ? 'backend offline' : health.docker ? 'Docker ready' : 'Docker offline (simulator only)'
  return (
    <div className={cn('flex flex-col bg-background', fullHeight ? 'h-dvh' : 'min-h-dvh')}>
      <header className="flex h-14 shrink-0 items-center gap-4 border-b px-4">
        <Link to="/" className="flex items-center gap-2 font-semibold">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <NetworkIcon className="size-4" />
          </span>
          NETLAB
        </Link>
        <nav className="flex items-center gap-1">
          <NavLink to="/" end className={nav}>
            Workspace
          </NavLink>
          <NavLink to="/instructor" className={nav}>
            Instructor
          </NavLink>
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
                <span
                  className={cn(
                    'size-2 rounded-full',
                    !health ? 'bg-muted-foreground' : health.status !== 'ok' ? 'bg-red-500' : health.docker ? 'bg-emerald-500' : 'bg-amber-400',
                  )}
                />
                {dockerLabel}
              </span>
            </TooltipTrigger>
            {health?.dockerError && <TooltipContent className="max-w-xs">{health.dockerError}</TooltipContent>}
          </Tooltip>
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
            <UserIcon />
            {student.name || 'Set your name'}
          </Button>
        </div>
      </header>
      <main className={cn('flex-1', fullHeight && 'min-h-0')}>{children}</main>
      <StudentDialog open={open} onOpenChange={setOpen} />
    </div>
  )
}
