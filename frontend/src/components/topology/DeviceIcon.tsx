import type { DeviceType } from '@/lib/types'

/** Cisco-style device symbols (router cylinder, switch box, PC, server tower). */
export function DeviceIcon({ type, className }: { type: DeviceType; className?: string }) {
  if (type === 'router') {
    return (
      <svg viewBox="0 0 64 44" className={className} aria-hidden>
        <defs>
          <linearGradient id="rt-body" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#3b82f6" />
            <stop offset="1" stopColor="#1e40af" />
          </linearGradient>
          <marker id="rt-arrow" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="4" markerHeight="4" orient="auto">
            <path d="M0 0 L6 3 L0 6 z" fill="white" />
          </marker>
        </defs>
        <path d="M5 14 v14 a27 9 0 0 0 54 0 v-14" fill="url(#rt-body)" stroke="#1e3a8a" strokeWidth="1.2" />
        <ellipse cx="32" cy="14" rx="27" ry="9" fill="#60a5fa" stroke="#1e3a8a" strokeWidth="1.2" />
        <g stroke="white" strokeWidth="2" strokeLinecap="round" markerEnd="url(#rt-arrow)">
          <line x1="11" y1="11" x2="22" y2="13.5" />
          <line x1="53" y1="17" x2="42" y2="14.5" />
          <line x1="35" y1="11.5" x2="45" y2="7.5" />
          <line x1="29" y1="16.5" x2="19" y2="20.5" />
        </g>
      </svg>
    )
  }
  if (type === 'switch') {
    return (
      <svg viewBox="0 0 64 44" className={className} aria-hidden>
        <defs>
          <marker id="sw-arrow" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="4" markerHeight="4" orient="auto">
            <path d="M0 0 L6 3 L0 6 z" fill="white" />
          </marker>
        </defs>
        <polygon points="4,18 16,6 60,6 48,18" fill="#60a5fa" stroke="#1e3a8a" strokeWidth="1.2" />
        <rect x="4" y="18" width="44" height="18" fill="#1d4ed8" stroke="#1e3a8a" strokeWidth="1.2" />
        <polygon points="48,18 60,6 60,24 48,36" fill="#1e40af" stroke="#1e3a8a" strokeWidth="1.2" />
        <g stroke="white" strokeWidth="1.8" strokeLinecap="round" markerEnd="url(#sw-arrow)">
          <line x1="16" y1="9.5" x2="34" y2="9.5" />
          <line x1="48" y1="14.5" x2="30" y2="14.5" />
          <line x1="22" y1="9.5" x2="22" y2="9.5" />
        </g>
        <g fill="#93c5fd">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <rect key={i} x={8 + i * 6.5} y="25" width="4.5" height="4" rx="0.6" />
          ))}
        </g>
      </svg>
    )
  }
  if (type === 'server') {
    return (
      <svg viewBox="0 0 64 44" className={className} aria-hidden>
        <rect x="18" y="2" width="28" height="40" rx="2.5" fill="#e2e8f0" stroke="#334155" strokeWidth="1.3" />
        {[0, 1, 2].map((i) => (
          <g key={i}>
            <rect x="22" y={6 + i * 11} width="20" height="8" rx="1" fill="#94a3b8" stroke="#334155" strokeWidth="0.8" />
            <circle cx="38.5" cy={10 + i * 11} r="1.4" fill="#22c55e" />
          </g>
        ))}
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 64 44" className={className} aria-hidden>
      <rect x="10" y="3" width="44" height="28" rx="2.5" fill="#e2e8f0" stroke="#334155" strokeWidth="1.3" />
      <rect x="14" y="7" width="36" height="20" rx="1" fill="#38bdf8" />
      <path d="M17 24 L28 12 L33 18 L37 14 L47 24 Z" fill="#0ea5e9" opacity="0.7" />
      <rect x="28" y="31" width="8" height="5" fill="#94a3b8" />
      <rect x="18" y="36" width="28" height="4" rx="1.5" fill="#cbd5e1" stroke="#334155" strokeWidth="1" />
    </svg>
  )
}
