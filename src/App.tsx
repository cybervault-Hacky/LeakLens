import { Routes, Route } from 'react-router-dom'
import { AppLayout } from './components/layout/AppLayout'
import { ToastProvider } from './components/ui/Toast'
import { Overview } from './pages/Overview'
import { NewScan } from './pages/NewScan'
import { ScanHistory } from './pages/ScanHistory'
import { Settings } from './pages/Settings'

export default function App() {
  return (
    <ToastProvider>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<Overview />} />
          <Route path="scan/new" element={<NewScan />} />
          <Route path="history" element={<ScanHistory />} />
          <Route path="settings" element={<Settings />} />
          <Route path="*" element={<Overview />} />
        </Route>
      </Routes>
    </ToastProvider>
  )
}
