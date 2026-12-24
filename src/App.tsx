import { Routes, Route } from 'react-router-dom'
import { AppLayout } from './components/layout/AppLayout'
import { ProtectedRoute } from './components/auth/ProtectedRoute'
import { ToastProvider } from './components/ui/Toast'
import { AuthProvider } from './lib/AuthContext'
import { ThemeProvider } from './lib/ThemeContext'
import { Overview } from './pages/Overview'
import { NewScan } from './pages/NewScan'
import { ScanHistory } from './pages/ScanHistory'
import { Settings } from './pages/Settings'
import { Help } from './pages/Help'
import { Guardian } from './pages/Guardian'
import { ScamChecker } from './pages/ScamChecker'
import { DigitalFootprint } from './pages/DigitalFootprint'
import { FamilySafety } from './pages/FamilySafety'
import { Assistant } from './pages/Assistant'
import { WebsiteSecurity } from './pages/WebsiteSecurity'
import { FindingsCenter } from './pages/FindingsCenter'
import { SecurityReports } from './pages/SecurityReports'
import { ScheduledScans } from './pages/ScheduledScans'
import { Login } from './pages/Login'
import { Signup } from './pages/Signup'
import { ForgotPassword } from './pages/ForgotPassword'
import { ResetPassword } from './pages/ResetPassword'
import { AuthCallback } from './pages/AuthCallback'

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <Routes>
            {/* Public auth routes (outside the app shell) */}
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/auth/callback" element={<AuthCallback />} />

            {/* Authenticated app */}
            <Route
              element={
                <ProtectedRoute>
                  <AppLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<Overview />} />
              <Route path="scan/new" element={<NewScan />} />
              <Route path="history" element={<ScanHistory />} />
              <Route path="settings" element={<Settings />} />
              <Route path="help" element={<Help />} />
              <Route path="guardian" element={<Guardian />} />
              <Route path="scam-checker" element={<ScamChecker />} />
              <Route path="digital-footprint" element={<DigitalFootprint />} />
              <Route path="family-safety" element={<FamilySafety />} />
              <Route path="assistant" element={<Assistant />} />
              <Route path="website" element={<WebsiteSecurity />} />
              <Route path="scheduled-scans" element={<ScheduledScans />} />
              <Route path="findings" element={<FindingsCenter />} />
              <Route path="reports" element={<SecurityReports />} />
              <Route path="*" element={<Overview />} />
            </Route>
          </Routes>
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  )
}
