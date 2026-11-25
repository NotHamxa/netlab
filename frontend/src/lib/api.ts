import type {
  Health,
  Issue,
  Lab,
  LabSummary,
  Report,
  Submission,
  SubmissionSummary,
  Topology,
  TraceResult,
} from './types'
import { toPayload } from './topology'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  if (!res.ok) {
    let detail = res.statusText
    try {
      const body = await res.json()
      detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail)
    } catch {
      /* not JSON */
    }
    throw new Error(detail)
  }
  return res.json() as Promise<T>
}

const post = <T>(path: string, body: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(body) })

export const api = {
  health: () => request<Health>('/health'),
  labs: () => request<LabSummary[]>('/labs'),
  lab: (id: string) => request<Lab>(`/labs/${id}`),
  validate: (topology: Topology, labId?: string) =>
    post<{ ok: boolean; issues: Issue[] }>('/validate', { labId, topology: toPayload(topology) }),
  trace: (topology: Topology, from: string, to: string, proto: 'icmp' | 'tcp', port?: number) =>
    post<TraceResult>('/trace', { topology: toPayload(topology), from, to, proto, port }),
  simulate: (labId: string, topology: Topology) =>
    post<Report>(`/labs/${labId}/simulate`, { topology: toPayload(topology) }),
  submit: (body: {
    labId: string
    topology: Topology
    studentName: string
    rollNumber: string
    mode: 'simulate' | 'docker'
  }) => post<Submission>('/submissions', { ...body, topology: toPayload(body.topology) }),
  submission: (id: number | string) => request<Submission>(`/submissions/${id}`),
  submissions: (params: { labId?: string; student?: string } = {}) => {
    const q = new URLSearchParams()
    if (params.labId) q.set('lab_id', params.labId)
    if (params.student) q.set('student', params.student)
    return request<SubmissionSummary[]>(`/submissions?${q}`)
  },
  exportUrl: (labId?: string) => `/api/submissions/export.csv${labId ? `?lab_id=${labId}` : ''}`,
}
