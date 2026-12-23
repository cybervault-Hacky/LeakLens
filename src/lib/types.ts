export type ScanStatus = 'completed' | 'failed' | 'running'
export type Severity = 'low' | 'medium' | 'high' | 'critical'
export type Confidence = 'low' | 'medium' | 'high'

export interface Scan {
  id: string
  name: string
  status: ScanStatus
  filesScanned: number
  findingsCount: number
  severity: Severity | null
  createdAt: string
}

export interface ScanFinding {
  id: string
  scanId: string
  type: string
  maskedValue: string
  fileName: string | null
  lineNumber: number | null
  severity: Severity
}

export const STATUS_LABEL: Record<ScanStatus, string> = {
  completed: 'Completed',
  failed: 'Failed',
  running: 'Running',
}

export const SEVERITY_LABEL: Record<Severity, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
}
