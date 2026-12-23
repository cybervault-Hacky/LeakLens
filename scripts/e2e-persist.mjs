// End-to-end verification of the persistence path using the REAL supabase-js
// client and the app's own .env.development credentials. Mirrors saveScan():
// anonymous sign-in → insert scan → insert findings (with returned scan id)
// → read back history → cleanup (cascade check).
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'

const env = readFileSync(new URL('../.env.development', import.meta.url), 'utf8')
const pick = (k) => env.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1]?.trim()
const url = pick('VITE_SUPABASE_URL')
const key = pick('VITE_SUPABASE_ANON_KEY')
if (!url || !key) {
  console.error('E2E_FAIL missing env')
  process.exit(1)
}

const sb = createClient(url, key, { auth: { persistSession: false } })

// 1) Anonymous auth (same call the app uses)
const { data: auth, error: authErr } = await sb.auth.signInAnonymously()
if (authErr || !auth.session) {
  console.error('E2E_FAIL auth:', authErr?.message ?? 'no session')
  process.exit(1)
}
const uid = auth.session.user.id
console.log('1) anonymous sign-in OK, user:', uid)

// 2) Insert scan row (same payload saveScan builds)
const { data: scan, error: scanErr } = await sb
  .from('scans')
  .insert({
    user_id: uid,
    name: 'e2e-verify-task6',
    status: 'completed',
    files_scanned: 1,
    findings_count: 1,
    severity: 'high',
  })
  .select('id')
  .single()
if (scanErr || !scan) {
  console.error('E2E_FAIL scan insert:', scanErr?.message)
  process.exit(1)
}
console.log('2) scan insert OK, id:', scan.id)

// 3) Insert findings with the CORRECT scan id
const { error: fErr } = await sb.from('scan_findings').insert([
  {
    scan_id: scan.id,
    type: 'AWS Access Key ID',
    masked_value: 'AKIA••••••••••••MPLE',
    file_name: 'config.js',
    line_number: 3,
    severity: 'high',
  },
])
if (fErr) {
  console.error('E2E_FAIL findings insert:', fErr.message)
  await sb.from('scans').delete().eq('id', scan.id)
  process.exit(1)
}
console.log('3) findings insert OK (correct scan_id)')

// 4) Retrieve history (as the app's useScans does)
const { data: history, error: hErr } = await sb
  .from('scans')
  .select('*')
  .order('created_at', { ascending: false })
if (hErr) {
  console.error('E2E_FAIL history read:', hErr.message)
  process.exit(1)
}
const mine = history.filter((r) => r.name === 'e2e-verify-task6')
if (mine.length !== 1 || mine[0].user_id !== uid) {
  console.error('E2E_FAIL history row missing or wrong owner', JSON.stringify(mine))
  process.exit(1)
}
const { data: findings, error: rErr } = await sb
  .from('scan_findings')
  .select('*')
  .eq('scan_id', scan.id)
if (rErr || findings.length !== 1 || findings[0].scan_id !== scan.id) {
  console.error('E2E_FAIL findings read-back:', rErr?.message ?? JSON.stringify(findings))
  process.exit(1)
}
console.log('4) history read OK: 1 scan (owner matches), 1 finding (scan_id matches)')

// 5) Cleanup + cascade check
const { error: dErr } = await sb.from('scans').delete().eq('id', scan.id)
if (dErr) {
  console.error('E2E_FAIL cleanup:', dErr.message)
  process.exit(1)
}
const { data: left } = await sb.from('scan_findings').select('id').eq('scan_id', scan.id)
if ((left ?? []).length !== 0) {
  console.error('E2E_FAIL cascade: findings survived scan delete')
  process.exit(1)
}
console.log('5) cleanup OK, findings cascaded')
console.log('E2E_PASS: sign-in → save scan → save findings → read history → cleanup all green')
