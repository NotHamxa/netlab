import { ArrowRightIcon, ListChecksIcon } from 'lucide-react'
import { Link } from 'react-router-dom'
import { AppShell } from '@/components/AppShell'
import { DifficultyBadge } from '@/components/common'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { api } from '@/lib/api'
import { useLoad, useStudent } from '@/lib/hooks'

export function LabsPage() {
  const [student] = useStudent()
  const labs = useLoad(() => api.labs(), [])
  const mine = useLoad(() => (student.name ? api.submissions({ student: student.name }) : Promise.resolve([])), [student.name])

  const best = new Map<string, number>()
  for (const s of mine.data ?? []) best.set(s.labId, Math.max(best.get(s.labId) ?? 0, s.score))

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl px-4 py-8 md:px-6">
        <div className="mb-8 max-w-2xl">
          <h1 className="text-2xl font-semibold tracking-tight">Networking labs</h1>
          <p className="mt-1 text-muted-foreground">
            Build the network on the canvas, test it with packets, then submit. NETLAB deploys your design in real containers and grades it.
          </p>
        </div>

        {labs.error && (
          <Alert variant="destructive" className="mb-6">
            <AlertTitle>Could not load labs</AlertTitle>
            <AlertDescription>{labs.error}. Is the backend running on port 8000?</AlertDescription>
          </Alert>
        )}

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {labs.data?.map((lab) => {
            const score = best.get(lab.id)
            return (
              <Link key={lab.id} to={`/labs/${lab.id}`} className="group rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
              <Card className="flex h-full flex-col transition-all group-hover:-translate-y-0.5 group-hover:shadow-md">
                <CardHeader>
                  <div className="mb-1 flex items-center gap-2">
                    <DifficultyBadge value={lab.difficulty} />
                    <span className="text-xs text-muted-foreground">{lab.points} pts</span>
                  </div>
                  <CardTitle className="text-base">{lab.title}</CardTitle>
                  <CardDescription>{lab.summary}</CardDescription>
                </CardHeader>
                <CardContent className="mt-auto space-y-2">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <ListChecksIcon className="size-3.5" /> {lab.checkCount} checks
                  </div>
                  {score !== undefined ? (
                    <div className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground">Your best</span>
                        <span className="font-medium">
                          {score} / {lab.points}
                        </span>
                      </div>
                      <Progress
                        value={(score / lab.points) * 100}
                        className={score === lab.points ? '[&>*]:bg-emerald-500' : '[&>*]:bg-amber-500'}
                      />
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground">Not attempted</div>
                  )}
                </CardContent>
                <CardFooter>
                  <span className="inline-flex items-center gap-1 text-sm font-medium text-primary">
                    {score !== undefined ? 'Continue' : 'Start lab'}
                    <ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </CardFooter>
              </Card>
              </Link>
            )
          })}
        </div>
      </div>
    </AppShell>
  )
}
