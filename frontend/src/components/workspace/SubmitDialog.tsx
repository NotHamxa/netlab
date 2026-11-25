import { ContainerIcon, CpuIcon, Loader2Icon } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api } from '@/lib/api'
import { useHealth, useStudent } from '@/lib/hooks'
import type { Issue, Topology } from '@/lib/types'
import { cn } from '@/lib/utils'

export function SubmitDialog({
  open,
  onOpenChange,
  labId,
  topology,
  issues,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  labId: string
  topology: Topology
  issues: Issue[]
}) {
  const [student, setStudent] = useStudent()
  const health = useHealth()
  const navigate = useNavigate()
  const [name, setName] = useState(student.name)
  const [roll, setRoll] = useState(student.rollNumber)
  const [mode, setMode] = useState<'docker' | 'simulate'>('docker')
  const [busy, setBusy] = useState(false)
  const dockerOk = !!health?.docker
  const effectiveMode = dockerOk ? mode : 'simulate'
  const errors = issues.filter((i) => i.level === 'error').length

  const submit = async () => {
    if (!name.trim()) return
    setBusy(true)
    try {
      setStudent({ name, rollNumber: roll })
      const sub = await api.submit({ labId, topology, studentName: name, rollNumber: roll, mode: effectiveMode })
      navigate(`/submissions/${sub.id}`)
    } catch (e) {
      toast.error((e as Error).message)
      setBusy(false)
    }
  }

  const option = (value: 'docker' | 'simulate', title: string, text: string, Icon: typeof CpuIcon, disabled?: boolean) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setMode(value)}
      className={cn(
        'flex flex-1 flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        effectiveMode === value ? 'border-primary bg-muted' : 'hover:bg-muted/50',
      )}
    >
      <Icon className="size-4" />
      <span className="text-sm font-medium">{title}</span>
      <span className="text-xs text-muted-foreground">{text}</span>
    </button>
  )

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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Submit for grading</DialogTitle>
          <DialogDescription>
            {errors > 0
              ? `Your topology still has ${errors} error(s). You can submit, but nothing will be deployed until they are fixed.`
              : 'Your topology will be deployed and every check will run against it.'}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="sub-name">Name</Label>
            <Input id="sub-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sub-roll">Roll number</Label>
            <Input id="sub-roll" value={roll} onChange={(e) => setRoll(e.target.value)} />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Grade with</Label>
          <div className="flex gap-2">
            {option('docker', 'Real containers', dockerOk ? 'Docker, like real Linux machines' : 'Docker is not running', ContainerIcon, !dockerOk)}
            {option('simulate', 'Simulator', 'Fast, no Docker needed', CpuIcon)}
          </div>
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={busy || !name.trim()}>
            {busy && <Loader2Icon className="animate-spin" />}
            Submit
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
