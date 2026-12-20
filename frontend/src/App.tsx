import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { InstructorPage } from '@/pages/InstructorPage'
import { SubmissionPage } from '@/pages/SubmissionPage'
import { WorkspacePage } from '@/pages/WorkspacePage'

export default function App() {
  return (
    <TooltipProvider delayDuration={300}>
      <BrowserRouter>
        <ErrorBoundary>
          <Routes>
            <Route path="/" element={<WorkspacePage />} />
            <Route path="/labs/:labId" element={<WorkspacePage />} />
            <Route path="/submissions/:id" element={<SubmissionPage />} />
            <Route path="/instructor" element={<InstructorPage />} />
          </Routes>
        </ErrorBoundary>
      </BrowserRouter>
      <Toaster position="bottom-right" richColors />
    </TooltipProvider>
  )
}
