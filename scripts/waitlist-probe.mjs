// Waitlist probe (card c125) against a server with sign-up closed:
//   node scripts/waitlist-probe.mjs <url> [<server cwd>]
// The server runs with NUXT_SIGNUP_OPEN=false, NUXT_MAIL_MODE=log (default; mails land in <cwd>/.data/mail/) and lists the user
// id of site-admin@waitlist-probe.test in NUXT_SITE_ADMINS. That account must exist before sign-up closes: sign it up on the same
// server while open, then restart it closed with that id (scripts/check-all.mjs does exactly that; the probe prints the id).
// Checks:
// 1. Closed: /api/me says signup_open false; POST /api/auth/signup is 403 SIGNUP_CLOSED and creates nothing; an unknown invite 404.
//    A guest (Try the demo, owner of its Demo studio) can't make invite links (403 GUEST_NO_INVITES), and a guest-made link seeded
//    in the database (<server cwd>/.data/storybible.db) creates no account (403 INVITE_FROM_GUEST).
// 2. Waitlist: the same 200 body for a new address, a repeat (other case, spaces) and an address with an account; one row per
//    mailbox (lower case, +tag and Gmail dots folded; first address and created_at kept, a blank name filled, requests counted);
//    malformed address / long name / non-object 400; one mail per mailbox per 10 min (5 requests at once, +1/+2 and dotted
//    variants included), sent to the first address; nothing the visitor typed (name, studio) in the mail; no mail for *.invalid;
//    10 requests per 10 min per IP, then 429.
// 3. Still open: sign-in of an existing account; an invite link creates an account that joins the studio in the same request
//    (used once, then 410); its e-mail confirmation link works; Try the demo (guest).
// 4. Admin list: 404 signed out and for a non-admin; the site admin sees every entry newest first with a count and has_account;
//    CSV download (attachment, header, formula-safe cells).
// 5. The hourly cap: 100 waitlist mails per process; past it entries are stored with the same answer and no mail.
// Per-process limits (the hourly mail cap) make it a one-run-per-server-start probe, like check-all runs every probe.
// The probe resets the one site setting it changes (plan.free.seats, so the admin's Free studio can invite).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const cwd = process.argv[3] ?? '.'
if (!base) throw new Error('Usage: node scripts/waitlist-probe.mjs <url> [<server cwd>]')
const ADMIN = 'site-admin@waitlist-probe.test'
const PASSWORD = 'correct horse battery staple'
const run = Date.now().toString(36)
const started = new Date().toISOString()
const net = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
let host = 1
const freshIp = () => `${net}.${host++}`
let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== '' ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)})` : ''}`)
}
// A client with its own cookie jar; ip null = a fresh address per request (so per-IP limits don't mix checks up).
function web(ip = null) {
  let cookie = ''
  return async (path, { method = 'GET', body, raw } = {}) => {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip ?? freshIp(), cookie }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data, headers: res.headers }
  }
}
const mailDir = join(cwd, '.data', 'mail')
const mailsTo = (to, purpose) => {
  try {
    return readdirSync(mailDir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(readFileSync(join(mailDir, f), 'utf8')))
      .filter(m => m.to === to && (!purpose || m.purpose === purpose))
  } catch { return [] }
}
const readdirSafe = () => { try { return readdirSync(mailDir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(mailDir, f), 'utf8'))) } catch { return [] } }
const sleep = ms => new Promise(r => setTimeout(r, ms))
// The waitlist mail goes out after the answer: give it a moment to land.
async function settle(to, purpose, want) {
  for (let i = 0; i < 30 && mailsTo(to, purpose).length < want; i++) await sleep(100)
  await sleep(300)
  return mailsTo(to, purpose)
}

// ---------- 1. Sign-up is closed ----------
const anon = web()
const meOut = (await anon('/api/me')).data
if (meOut.signup_open !== false) throw new Error('The server has sign-up open: start it with NUXT_SIGNUP_OPEN=false.')
check('/api/me signed out: signup_open false', meOut.signup_open === false)

const admin = web()
const login = await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } })
if (login.status !== 200) throw new Error(`Log-in as ${ADMIN} failed (${login.status}). Sign it up while the server is open, then restart it with NUXT_SIGNUP_OPEN=false and its id in NUXT_SITE_ADMINS.`)
check('existing account signs in while sign-up is closed', login.status === 200)
const adminMe = (await admin('/api/me')).data
if (!adminMe.user?.site_admin) throw new Error(`List ${adminMe.user?.id} in NUXT_SITE_ADMINS and restart the server.`)

const closedEmail = `closed-${run}@waitlist-probe.test`
const refused = await anon('/api/auth/signup', { method: 'POST', body: { name: 'Closed Out', email: closedEmail, password: PASSWORD } })
check('sign-up without an invite: 403 SIGNUP_CLOSED with a plain line', refused.status === 403 && refused.data.statusMessage === 'SIGNUP_CLOSED' && /waitlist/i.test(refused.data.message ?? ''), refused.data)
check('…and no account was created', (await web()('/api/auth/login', { method: 'POST', body: { email: closedEmail, password: PASSWORD } })).status === 401)
const blankInvite = await anon('/api/auth/signup', { method: 'POST', body: { name: 'Closed Out', email: closedEmail, password: PASSWORD, invite: '  ' } })
check('a blank invite is no invite: 403', blankInvite.status === 403, blankInvite.status)
const unknownInvite = await anon('/api/auth/signup', { method: 'POST', body: { name: 'Closed Out', email: closedEmail, password: PASSWORD, invite: `nope-${run}` } })
check('an unknown invite: 404, no account', unknownInvite.status === 404 && (await web()('/api/auth/login', { method: 'POST', body: { email: closedEmail, password: PASSWORD } })).status === 401, unknownInvite.status)
const guestSignup = web()
await guestSignup('/api/auth/guest', { method: 'POST' })
const gs = await guestSignup('/api/auth/signup', { method: 'POST', body: { name: 'Guest Upgrade', email: `guest-up-${run}@waitlist-probe.test`, password: PASSWORD } })
check('a guest can’t sign up either: 403', gs.status === 403, gs.status)

// A guest owns its Demo studio, but its invite links must never get anyone past closed sign-up (card c130).
const gme = (await guestSignup('/api/me')).data
check('the guest owns its Demo studio', gme.current?.role === 'owner', gme.current?.role)
for (const role of ['owner', 'editor']) {
  const made = await guestSignup('/api/team/invites', { method: 'POST', body: { role } })
  check(`a guest can’t make an invite link (${role}): 403 GUEST_NO_INVITES with a plain line`, made.status === 403 && made.data.statusMessage === 'GUEST_NO_INVITES' && /demo/i.test(made.data.message ?? '') && !made.data.token, made.data)
}
check('…and the guest’s team lists no invite', ((await guestSignup('/api/team')).data.invites ?? []).length === 0)
// An older guest-made link (before this fix) seeded straight into the database: sign-up refuses it and makes no account.
const seeded = `guest-seeded-${run}`
{
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(cwd, '.data', 'storybible.db'), { timeout: 5000 })
  try {
    db.prepare('insert into invites (id, studio_id, token, role, created_by, created_at, expires_at) values (?, ?, ?, ?, ?, ?, ?)')
      .run(`inv_probe${run}`, gme.current.studio.id, seeded, 'owner', gme.user.id, new Date().toISOString(), new Date(Date.now() + 864e5).toISOString())
  } finally { db.close() }
}
const viaGuest = `via-guest-${run}@waitlist-probe.test`
const guestInvite = await anon('/api/auth/signup', { method: 'POST', body: { name: 'Via Guest', email: viaGuest, password: PASSWORD, invite: seeded } })
check('sign-up with a guest-made invite: 403 INVITE_FROM_GUEST, plain line', guestInvite.status === 403 && guestInvite.data.statusMessage === 'INVITE_FROM_GUEST' && /demo/i.test(guestInvite.data.message ?? ''), guestInvite.data)
check('…no account was created', (await web()('/api/auth/login', { method: 'POST', body: { email: viaGuest, password: PASSWORD } })).status === 401)

// ---------- 2. Waitlist ----------
const join_ = (body, client = web()) => client('/api/public/waitlist', { method: 'POST', body })
const email = `wl-${run}@waitlist-probe.test`
const first = await join_({ email, studio: 'Probe Studio', source: 'signup' })
const repeat = await join_({ email: `  ${email.toUpperCase()} `, name: 'Wren Probe', studio: 'Other Studio' })
const existing = await join_({ email: ADMIN, name: 'Already Here' })
check('new address: 200 { ok: true }', first.status === 200 && JSON.stringify(first.data) === '{"ok":true}', first.data)
check('repeat: the same answer', repeat.status === first.status && JSON.stringify(repeat.data) === JSON.stringify(first.data), repeat.data)
check('address with an account: the same answer', existing.status === first.status && JSON.stringify(existing.data) === JSON.stringify(first.data), existing.data)
const bad = [
  ['missing e-mail', await join_({ name: 'No Mail' })],
  ['malformed e-mail', await join_({ email: 'not-an-email' })],
  ['e-mail with a space', await join_({ email: 'a b@example.com' })],
  ['name over 80 characters', await join_({ email: `long-${run}@waitlist-probe.test`, name: 'x'.repeat(81) })],
  ['studio not text', await join_({ email: `obj-${run}@waitlist-probe.test`, studio: { a: 1 } })],
  ['not a JSON object', await anon('/api/public/waitlist', { method: 'POST', raw: '["a"]' })],
]
for (const [label, r] of bad) check(`${label}: 400`, r.status === 400, r.status)

const mails = await settle(email, 'waitlist', 1)
check('one confirmation mail for new + repeat within 10 min', mails.length === 1, mails.length)
check('mail: branded HTML + text, the address is on the list, no link token', /<!doctype html>/i.test(mails[0]?.html ?? '') && /on the list/i.test(mails[0]?.html ?? '') && /when you can create your account/.test(mails[0]?.text ?? '') && !/token=/.test(mails[0]?.text ?? ''), mails[0]?.subject)
check('mail: points to the demo on the home page, in HTML and text', mails[0]?.html.includes('Open the demo from our home page. It needs no account.') && mails[0]?.text.includes('Open the demo from our home page. It needs no account.'), mails[0]?.text)
check('the account holder’s address: at most one mail in this run (one per 10 min)', (await settle(ADMIN, 'waitlist', 1)).filter(m => m.at >= started).length <= 1)

const burst = `burst-${run}@waitlist-probe.test`
const answers = await Promise.all(Array.from({ length: 5 }, () => join_({ email: burst })))
check('5 requests at once: all 200', answers.every(r => r.status === 200), answers.map(r => r.status))
check('…one mail', (await settle(burst, 'waitlist', 1)).length === 1, mailsTo(burst, 'waitlist').length)
// Nothing the visitor typed reaches the mail: a stranger could otherwise send our branded mail with their link in it.
const lure = `lure-${run}@waitlist-probe.test`
await join_({ email: lure, name: 'https://evil.example/phish click', studio: 'Visit evil.example now' })
const lureMail = (await settle(lure, 'waitlist', 1))[0]
check('mail carries no visitor text (name, studio) and greets with a fixed "Hi,"', !!lureMail && !/evil\.example|phish/i.test(`${lureMail.subject}${lureMail.text}${lureMail.html}`) && lureMail.text.startsWith('Hi,\n'), lureMail?.text.split('\n')[0])

// One mailbox, many spellings: +tags and (for Gmail) dots reach the same inbox, so they are one row and one mail.
const tagBase = `tag-${run}@waitlist-probe.test`
const variants = [tagBase, `tag-${run}+1@waitlist-probe.test`, `TAG-${run}+2@waitlist-probe.test`, ...Array.from({ length: 9 }, (_, i) => `tag-${run}+x${i}@waitlist-probe.test`)]
const tagAnswers = []
for (const v of variants) tagAnswers.push(await join_({ email: v }))
check('12 spellings of one mailbox: all the same answer', tagAnswers.every(r => r.status === 200 && JSON.stringify(r.data) === '{"ok":true}'), tagAnswers.map(r => r.status))
await settle(tagBase, 'waitlist', 1)
const tagMails = readdirSafe().filter(m => m.purpose === 'waitlist' && m.to.toLowerCase().startsWith(`tag-${run}`))
check('…one mail, to the first address', tagMails.length === 1 && tagMails[0].to === tagBase, tagMails.map(m => m.to))
const gmailFirst = `wl.probe.${run}@gmail.com`
const gmailOther = `wlprobe${run}+news@googlemail.com`
await join_({ email: gmailFirst })
await join_({ email: gmailOther })
const gmailMails = (await settle(gmailFirst, 'waitlist', 1)).length + mailsTo(gmailOther, 'waitlist').length
check('Gmail: dots, +tag and googlemail.com are one mailbox: one mail', gmailMails === 1, gmailMails)

const nobox = `someone-${run}@demo.invalid`
check('*.invalid: 200 and no mail', (await join_({ email: nobox })).status === 200 && (await settle(nobox, 'waitlist', 1)).length === 0)

const ipClient = web(freshIp())
const limited = []
for (let i = 0; i < 11; i++) limited.push((await join_({ email: `ip-${i}-${run}@waitlist-probe.test` }, ipClient)).status)
check('10 per IP per 10 min, the 11th: 429', limited.slice(0, 10).every(s => s === 200) && limited[10] === 429, limited)

// ---------- 3. Sign-in, invites, e-mail confirmation and the demo still work ----------
const studio = await admin('/api/studios', { method: 'POST', body: { name: `Waitlist Studio ${run}` } })
const project = await admin('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Waitlist Project', studio_id: studio.data.id } })
check('admin makes a studio and a project', studio.status === 200 && project.status === 200, [studio.status, project.status])
const seats = await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.free.seats', value: 10 } })
check('admin raises plan.free.seats for this check', seats.status === 200, seats.status)
try {
  const invite = await admin('/api/team/invites', { method: 'POST', body: { role: 'editor' } })
  check('invite link created', invite.status === 200 && !!invite.data.token, invite.data)
  const invitee = web()
  const inviteeEmail = `invitee-${run}@waitlist-probe.test`
  const joined = await invitee('/api/auth/signup', { method: 'POST', body: { name: 'Ina Vitee', email: inviteeEmail, password: PASSWORD, invite: invite.data.token } })
  check('sign-up with a valid invite while closed: 200, joined the studio', joined.status === 200 && joined.data.studio_id === studio.data.id && joined.data.project_id === project.data.id, joined.data)
  const inviteeMe = (await invitee('/api/me')).data
  check('…as editor, in the studio’s project', inviteeMe.studios?.some(s => s.id === studio.data.id && s.role === 'editor') && inviteeMe.current?.project.id === project.data.id, inviteeMe.current)
  const again = await web()('/api/auth/signup', { method: 'POST', body: { name: 'Second', email: `second-${run}@waitlist-probe.test`, password: PASSWORD, invite: invite.data.token } })
  check('the same invite again: 410 INVITE_USED, no account', again.status === 410 && again.data.statusMessage === 'INVITE_USED', again.data)
  const revoke = await admin('/api/team/invites', { method: 'POST', body: { role: 'viewer' } })
  await admin(`/api/team/invites/${revoke.data.id}`, { method: 'DELETE' })
  const revoked = await web()('/api/auth/signup', { method: 'POST', body: { name: 'Third', email: `third-${run}@waitlist-probe.test`, password: PASSWORD, invite: revoke.data.token } })
  check('a revoked invite: 410', revoked.status === 410, revoked.data)

  const verify = await settle(inviteeEmail, 'verify-email', 1)
  const token = verify[0] && new URL(verify[0].link).searchParams.get('token')
  const confirmed = await web()('/api/account/verify-email', { method: 'POST', body: { token } })
  check('the invitee’s e-mail confirmation link works', !!token && confirmed.status === 200, confirmed.data)

  const relog = web()
  check('the invitee signs in again', (await relog('/api/auth/login', { method: 'POST', body: { email: inviteeEmail, password: PASSWORD } })).status === 200)
  const known = await join_({ email: inviteeEmail })
  check('an address with an account (new to the list): the same answer and the same mail', known.status === 200 && JSON.stringify(known.data) === '{"ok":true}' && (await settle(inviteeEmail, 'waitlist', 1)).length === 1, known.data)

  // ---------- 4. The admin list ----------
  check('admin list signed out: 404', (await web()('/api/admin/waitlist')).status === 404)
  check('admin list for a non-admin (studio editor): 404', (await relog('/api/admin/waitlist')).status === 404)
  check('admin CSV for a non-admin: 404', (await relog('/api/admin/waitlist?format=csv')).status === 404)
} finally {
  const reset = await admin('/api/admin/settings/reset', { method: 'POST', body: { key: 'plan.free.seats' } })
  check('plan.free.seats reset', reset.status === 200, reset.status)
}

const guest = web()
const g = await guest('/api/auth/guest', { method: 'POST' })
check('Try the demo still works', g.status === 200 && (await guest('/api/me')).data.user?.guest === true, g.status)

const list = await admin('/api/admin/waitlist')
const mine = list.data.entries?.filter(e => e.email.includes(run) || e.email === ADMIN) ?? []
const row = list.data.entries?.filter(e => e.email === email) ?? []
check('site admin: the list with a total', list.status === 200 && list.data.total === list.data.entries.length && list.data.total >= mine.length, list.data.total)
check('one row per address (new + repeat)', row.length === 1, row.length)
const tagRows = list.data.entries.filter(e => e.email.toLowerCase().startsWith(`tag-${run}`))
check('one row for the 12 spellings, keeping the first address, 12 requests', tagRows.length === 1 && tagRows[0].email === tagBase && tagRows[0].requests === 12, tagRows.map(e => [e.email, e.requests]))
const gmailRows = list.data.entries.filter(e => e.email === gmailFirst || e.email === gmailOther)
check('one row for the Gmail spellings, keeping the first address', gmailRows.length === 1 && gmailRows[0].email === gmailFirst && gmailRows[0].requests === 2, gmailRows.map(e => e.email))
check('repeat kept the first entry, filled the blank name, counted', row[0]?.name === 'Wren Probe' && row[0]?.studio === 'Probe Studio' && row[0]?.requests === 2 && row[0]?.source === 'signup', row[0])
check('the burst made one row with 5 requests', list.data.entries.filter(e => e.email === burst).map(e => e.requests).join() === '5')
check('has_account for the address with an account', list.data.entries.find(e => e.email === ADMIN)?.has_account === true && row[0]?.has_account === false)
check('no row for refused input', !list.data.entries.some(e => e.email === `long-${run}@waitlist-probe.test` || e.email === `obj-${run}@waitlist-probe.test`))
const times = list.data.entries.map(e => e.created_at)
check('newest first', times.every((t, i) => i === 0 || times[i - 1] >= t))

const formula = `formula-${run}@waitlist-probe.test`
await join_({ email: formula, name: '=HYPERLINK("x")', studio: 'Comma, Inc' })
const csv = await admin('/api/admin/waitlist?format=csv')
const lines = String(csv.data).trim().split(/\r\n/)
check('CSV: text/csv attachment', csv.status === 200 && /^text\/csv/.test(csv.headers.get('content-type') ?? '') && /^attachment; filename="canontracker-waitlist-\d{4}-\d{2}-\d{2}\.csv"/.test(csv.headers.get('content-disposition') ?? ''), [csv.headers.get('content-type'), csv.headers.get('content-disposition')])
check('CSV: header and one line per entry', lines[0] === 'email,name,studio,source,joined,last_request,requests,has_account' && lines.length === list.data.total + 2, [lines[0], lines.length, list.data.total])
check('CSV: formula cells quoted as text, commas quoted', lines.some(l => l.startsWith(`${formula},"'=HYPERLINK(""x"")","Comma, Inc",waitlist,`)), lines.find(l => l.startsWith(formula)))

// ---------- 5. The hourly cap (last: it uses up this process's mail budget) ----------
const CAP = 100
// Every waitlist mail this process sent so far is this run's (a fresh server: check-all starts one per probe).
const sentBefore = readdirSafe().filter(m => m.purpose === 'waitlist' && m.at >= started).length
const capAddresses = Array.from({ length: CAP - sentBefore + 10 }, (_, i) => `cap-${i}-${run}@waitlist-probe.test`)
const capAnswers = []
for (let i = 0; i < capAddresses.length; i += 10) capAnswers.push(...await Promise.all(capAddresses.slice(i, i + 10).map(email => join_({ email }))))
await sleep(1500)
const capMails = readdirSafe().filter(m => m.purpose === 'waitlist' && m.at >= started && m.to.startsWith('cap-') && m.to.includes(run)).length
check(`past ${CAP} mails an hour: the same answer for everyone`, capAnswers.every(r => r.status === 200 && JSON.stringify(r.data) === '{"ok":true}'), [...new Set(capAnswers.map(r => r.status))])
check(`…exactly ${CAP} waitlist mails this hour (this run’s ${sentBefore} + ${CAP - sentBefore}), none after`, capMails === CAP - sentBefore, { sentBefore, capMails, requests: capAddresses.length })
const capList = (await admin('/api/admin/waitlist')).data
check('…every entry stored, mailed or not', capAddresses.every(a => capList.entries.some(e => e.email === a)))

console.log(failures ? `\n${failures} check(s) failed` : '\nwaitlist probe: all checks passed')
process.exit(failures ? 1 : 0)
