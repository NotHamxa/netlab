import { Loader2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api } from '@/lib/api'
import { useHealth, useStudent } from '@/lib/hooks'
import type { Issue, Topology } from '@/lib/types'

/** Official grading: always Docker when it runs on the server, otherwise the simulator (and it says so). */
export function SubmitDialog({ open, onOpenChange, labId, topology, issues, onSubmitted }: {
  open: boolean
  onOpenChange: (o: boolean) => void
  labId: string
  topology: Topology
  issues: Issue[]
  onSubmitted: () => void
}) {
  const [student, setStudent] = useStudent()
  const health = useHealth()
  const [name, setName] = useState(student.name)
  const [roll, setRoll] = useState(student.rollNumber)
  const [busy, setBusy] = useState(false)
  const mode = health?.docker ? 'docker' : 'simulate'
  const error = issues.find((i) => i.level === 'error')

  const submit = async () => {
    setBusy(true)
    try {
      setStudent({ name, rollNumber: roll })
      await api.submit({ labId, topology, studentName: name.trim(), rollNumber: roll.trim(), mode })
      onOpenChange(false)
      onSubmitted()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim() && !busy) submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>Submit your network</DialogTitle>
            <DialogDescription>
              {mode === 'docker'
                ? 'Your network is rebuilt with real Linux machines in Docker and tested there. This takes a few seconds.'
                : 'Docker is not running on the server, so this submission is graded with the simulator.'}
            </DialogDescription>
          </DialogHeader>
          {error && <p className="rounded-md bg-red-50 p-2.5 text-xs text-red-800">This would score 0, because {error.message}.</p>}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="sub-name">Name</Label>
              <Input id="sub-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sub-roll">Roll number</Label>
              <Input id="sub-roll" value={roll} onChange={(e) => setRoll(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy && <Loader2Icon className="animate-spin" />} Submit
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
