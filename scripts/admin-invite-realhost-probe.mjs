// Admin invite mail on a real host in log mode (card c133f, fix 7). With NUXT_SITE_URL set to a non-local origin and mail mode log,
// nothing leaves the machine and nothing is written to .data/mail/, so invite_user / resend_invite must answer mail "none" and leave
// user_invites.mailed_at empty (never "sent").
//   ADMIN_API_TOKEN=<32+ chars> node scripts/admin-invite-realhost-probe.mjs <url> <server cwd>
// The server runs with the same ADMIN_API_TOKEN, NUXT_SITE_URL=https://<a non-local host> and the default mail mode (log).
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const cwd = process.argv[3] ?? ''
const token = process.env.ADMIN_API_TOKEN ?? ''
if (!base || !cwd || token.length < 32) throw new Error('Usage: ADMIN_API_TOKEN=<32+> node scripts/admin-invite-realhost-probe.mjs <url> <server cwd>')

let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== '' ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300)})` : ''}`)
}
const ops = async (path, body) => {
  const res = await fetch(base + path, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': '10.77.0.1' }, body: JSON.stringify(body) })
  return { status: res.status, data: await res.json().catch(() => ({})) }
}
const email = `realhost-${Date.now().toString(36)}@admin-invite-realhost-probe.test`
const mailed = () => {
  const d = new DatabaseSync(join(cwd, '.data', 'storybible.db'), { readOnly: true })
  try { return d.prepare('select mailed_at from user_invites where email = ?').all(email).map(r => r.mailed_at) } finally { d.close() }
}
const files = () => { const dir = join(cwd, '.data', 'mail'); return existsSync(dir) ? readdirSync(dir) : [] }

const inv = await ops('/api/ops/invites', { email, name: 'Real Host', studio: { new: 'Real Host Studio' } })
check('invite on a real host in log mode: 200 and mail "none"', inv.status === 200 && inv.data.mail === 'none', [inv.status, inv.data.mail])
check('…mailed_at stays empty and no .data/mail file was written', mailed().length === 1 && mailed().every(m => m === null) && files().length === 0, [mailed(), files()])
const re = await ops('/api/ops/invites/resend', { email })
check('resend on a real host in log mode: 200 and mail "none", mailed_at still empty', re.status === 200 && re.data.mail === 'none' && mailed().every(m => m === null), [re.status, re.data.mail, mailed()])

if (failures) { console.log(`\n${failures} FAILED`); process.exit(1) }
console.log('\nall PASS')
