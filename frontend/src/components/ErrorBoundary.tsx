import { Component, type ReactNode } from 'react'

/** Work is saved in the browser as you go, so a reload after a crash loses nothing. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="mx-auto max-w-md space-y-3 p-10 text-sm">
        <h1 className="text-lg font-semibold">NETLAB ran into a problem</h1>
        <p>Your network is saved in this browser. Reload the page to continue where you were.</p>
        <p className="font-mono text-xs text-slate-500">{this.state.error.message}</p>
        <button onClick={() => window.location.reload()} className="rounded-md bg-slate-900 px-3 py-1.5 font-medium text-white">
          Reload
        </button>
      </div>
    )
  }
}
