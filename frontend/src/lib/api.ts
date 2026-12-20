import type {
  ConsoleResponse,
  ConsoleState,
  Health,
  Issue,
  Lab,
  LabSummary,
  Leases,
  PduResult,
  Report,
  Submission,
  SubmissionSummary,
  Topology,
} from './types'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } })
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
  validate: (topology: Topology, labId?: string) => post<{ ok: boolean; issues: Issue[]; leases: Leases }>('/validate', { labId, topology }),
  console: (body: { sessionId: string; topology: Topology; device: string; line: string; state: ConsoleState }) =>
    post<ConsoleResponse>('/console', body),
  complete: (body: { topology: Topology; device: string; line: string; state: ConsoleState }) => post<{ line: string }>('/complete', body),
  pdu: (body: { sessionId: string; topology: Topology; from: string; to: string; proto: 'icmp' | 'tcp'; port?: number }) =>
    post<PduResult>('/pdu', body),
  simulate: (labId: string, topology: Topology) => post<Report>(`/labs/${labId}/simulate`, { topology }),
  submit: (body: { labId: string; topology: Topology; studentName: string; rollNumber: string; mode: 'simulate' | 'docker' }) =>
    post<Submission>('/submissions', body),
  submission: (id: number | string) => request<Submission>(`/submissions/${id}`),
  submissions: (params: { labId?: string; student?: string } = {}) => {
    const q = new URLSearchParams()
    if (params.labId) q.set('lab_id', params.labId)
    if (params.student) q.set('student', params.student)
    return request<SubmissionSummary[]>(`/submissions?${q}`)
  },
  exportUrl: (labId?: string) => `/api/submissions/export.csv${labId ? `?lab_id=${labId}` : ''}`,
}
