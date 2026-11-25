import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { InstructorPage } from '@/pages/InstructorPage'
import { LabsPage } from '@/pages/LabsPage'
import { SubmissionPage } from '@/pages/SubmissionPage'
import { WorkspacePage } from '@/pages/WorkspacePage'

export default function App() {
  return (
    <TooltipProvider delayDuration={300}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LabsPage />} />
          <Route path="/labs/:labId" element={<WorkspacePage />} />
          <Route path="/submissions/:id" element={<SubmissionPage />} />
          <Route path="/instructor" element={<InstructorPage />} />
        </Routes>
      </BrowserRouter>
      <Toaster position="bottom-right" richColors />
    </TooltipProvider>
  )
}
