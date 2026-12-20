import { CheckCircle2Icon, CircleDashedIcon, Loader2Icon, XCircleIcon } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Badge } from '@/components/ui/badge'
import type { Difficulty, GradeStatus } from '@/lib/types'
import { cn } from '@/lib/utils'

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn('prose prose-sm max-w-none prose-headings:font-semibold prose-code:before:content-none prose-code:after:content-none prose-code:rounded prose-code:bg-muted prose-code:px-1 prose-pre:bg-zinc-900 prose-pre:text-zinc-100 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-zinc-100 prose-table:text-xs prose-th:px-1.5 prose-td:px-1.5', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{children}</ReactMarkdown>
    </div>
  )
}

const difficultyClass: Record<Difficulty, string> = {
  easy: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  medium: 'bg-amber-50 text-amber-700 border-amber-200',
  hard: 'bg-red-50 text-red-700 border-red-200',
}

export function DifficultyBadge({ value }: { value: Difficulty }) {
  return (
    <Badge variant="outline" className={cn('capitalize', difficultyClass[value])}>
      {value}
    </Badge>
  )
}

export function StatusBadge({ status }: { status: GradeStatus }) {
  const map: Record<GradeStatus, { label: string; className: string }> = {
    queued: { label: 'Queued', className: 'bg-muted text-muted-foreground' },
    running: { label: 'Grading', className: 'bg-sky-50 text-sky-700 border-sky-200' },
    done: { label: 'Graded', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    invalid: { label: 'Invalid topology', className: 'bg-amber-50 text-amber-700 border-amber-200' },
    error: { label: 'Error', className: 'bg-red-50 text-red-700 border-red-200' },
  }
  const { label, className } = map[status]
  return (
    <Badge variant="outline" className={className}>
      {(status === 'running' || status === 'queued') && <Loader2Icon className="animate-spin" />}
      {label}
    </Badge>
  )
}

export function PassIcon({ passed, pending, className }: { passed?: boolean; pending?: boolean; className?: string }) {
  if (pending) return <CircleDashedIcon className={cn('size-4 shrink-0 text-muted-foreground', className)} />
  return passed ? (
    <CheckCircle2Icon className={cn('size-4 shrink-0 text-emerald-600', className)} />
  ) : (
    <XCircleIcon className={cn('size-4 shrink-0 text-red-600', className)} />
  )
}

export const formatDate = (iso: string) =>
  new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
