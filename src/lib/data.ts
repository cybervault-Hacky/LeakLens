import type { Scan, ScanFinding, Severity } from './types'

const daysAgo = (n: number, hour = 10): string => {
  const d = new Date()
  d.setDate(d.getDate() - n)
  d.setHours(hour, 12, 0, 0)
  return d.toISOString()
}

/**
 * Realistic, clearly-labelled sample data used when Supabase is not connected.
 * Never treat these numbers as real findings — they exist only to demonstrate
 * the product UI.
 */
export const SAMPLE_SCANS: Scan[] = [
  { id: 's1', name: 'api-gateway-service', status: 'completed', filesScanned: 48, findingsCount: 3, severity: 'high', createdAt: daysAgo(1, 9) },
  { id: 's2', name: 'frontend-config', status: 'completed', filesScanned: 21, findingsCount: 1, severity: 'medium', createdAt: daysAgo(2, 14) },
  { id: 's3', name: 'payments-module', status: 'failed', filesScanned: 64, findingsCount: 0, severity: null, createdAt: daysAgo(4, 11) },
  { id: 's4', name: 'ci-deploy-scripts', status: 'completed', filesScanned: 12, findingsCount: 2, severity: 'critical', createdAt: daysAgo(6, 16) },
  { id: 's5', name: 'legacy-auth', status: 'completed', filesScanned: 137, findingsCount: 5, severity: 'high', createdAt: daysAgo(9, 8) },
  { id: 's6', name: 'marketing-site', status: 'completed', filesScanned: 33, findingsCount: 0, severity: null, createdAt: daysAgo(13, 13) },
  { id: 's7', name: 'data-pipeline', status: 'completed', filesScanned: 58, findingsCount: 4, severity: 'medium', createdAt: daysAgo(18, 10) },
  { id: 's8', name: 'mobile-sdk', status: 'completed', filesScanned: 91, findingsCount: 2, severity: 'low', createdAt: daysAgo(24, 15) },
]

export const SAMPLE_FINDINGS: ScanFinding[] = [
  { id: 'f1', scanId: 's1', type: 'AWS Access Key ID', maskedValue: 'AKIA****************3F2', fileName: 'config/aws.ts', lineNumber: 42, severity: 'high' },
  { id: 'f2', scanId: 's1', type: 'Private Key', maskedValue: '-----BEGIN RSA PRIVATE KEY----- …', fileName: 'certs/key.pem', lineNumber: 1, severity: 'critical' },
  { id: 'f3', scanId: 's1', type: 'Slack Token', maskedValue: 'xoxb-************************', fileName: 'scripts/notify.js', lineNumber: 17, severity: 'medium' },
  { id: 'f4', scanId: 's2', type: 'Google API Key', maskedValue: 'AIza************************', fileName: '.env', lineNumber: 8, severity: 'medium' },
  { id: 'f5', scanId: 's4', type: 'Stripe Secret Key', maskedValue: 'sk_live_********************', fileName: 'payments/client.ts', lineNumber: 23, severity: 'critical' },
  { id: 'f6', scanId: 's4', type: 'GitHub Token', maskedValue: 'ghp_************************', fileName: 'ci/runner.yml', lineNumber: 31, severity: 'high' },
  { id: 'f7', scanId: 's5', type: 'AWS Secret Access Key', maskedValue: 'wJalr************************', fileName: 'secrets.yml', lineNumber: 12, severity: 'high' },
  { id: 'f8', scanId: 's5', type: 'Password in URL', maskedValue: 'mongodb://user:****@host', fileName: 'db/connect.ts', lineNumber: 9, severity: 'medium' },
  { id: 'f9', scanId: 's5', type: 'SendGrid API Key', maskedValue: 'SG.************************', fileName: 'mailer/index.ts', lineNumber: 5, severity: 'high' },
  { id: 'f10', scanId: 's5', type: 'JWT Secret', maskedValue: 'eyJ****.****.****', fileName: 'auth/jwt.ts', lineNumber: 44, severity: 'critical' },
  { id: 'f11', scanId: 's5', type: 'npm Token', maskedValue: 'npm_************************', fileName: '.npmrc', lineNumber: 2, severity: 'medium' },
  { id: 'f12', scanId: 's7', type: 'Facebook Access Token', maskedValue: 'EAAC************************', fileName: 'social/api.ts', lineNumber: 27, severity: 'high' },
  { id: 'f13', scanId: 's7', type: 'Twilio API Key', maskedValue: 'SK************************', fileName: 'sms/client.ts', lineNumber: 14, severity: 'medium' },
  { id: 'f14', scanId: 's7', type: 'Generic API Key', maskedValue: 'api_key=****************', fileName: 'config/keys.json', lineNumber: 3, severity: 'low' },
  { id: 'f15', scanId: 's7', type: 'Mailgun Key', maskedValue: 'key-************************', fileName: 'mail/config.ts', lineNumber: 19, severity: 'low' },
  { id: 'f16', scanId: 's8', type: 'GitLab PAT', maskedValue: 'glpat-********************', fileName: '.gitlab-ci.yml', lineNumber: 6, severity: 'high' },
  { id: 'f17', scanId: 's8', type: 'OpenAI API Key', maskedValue: 'sk-************************', fileName: 'ai/client.ts', lineNumber: 11, severity: 'medium' },
]

/** Maps a Supabase `scans` row (snake_case) to the app's `Scan` shape. */
export function mapScanRow(row: Record<string, unknown>): Scan {
  return {
    id: String(row.id),
    name: String(row.name),
    status: row.status as Scan['status'],
    filesScanned: Number(row.files_scanned ?? 0),
    findingsCount: Number(row.findings_count ?? 0),
    severity: (row.severity as Severity | null) ?? null,
    createdAt: String(row.created_at),
  }
}
