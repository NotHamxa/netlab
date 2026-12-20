import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { fromYaml, toYaml } from '@/lib/topology'
import type { Topology } from '@/lib/types'

export function YamlDialog({ open, onOpenChange, topology, onApply }: {
  open: boolean
  onOpenChange: (o: boolean) => void
  topology: Topology
  onApply: (t: Topology) => void
}) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (open) {
      setText(toYaml(topology))
      setError(null)
    }
    // only when it opens: typing must not be overwritten
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Edit as YAML text</DialogTitle>
          <DialogDescription>The whole network as text, the same format lab files use.</DialogDescription>
        </DialogHeader>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label="Network as YAML" className="h-[55vh] resize-none font-mono text-xs" />
        {error && <p className="text-xs text-red-600">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              try {
                onApply(fromYaml(text))
                onOpenChange(false)
              } catch (e) {
                setError((e as Error).message)
              }
            }}
          >
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
