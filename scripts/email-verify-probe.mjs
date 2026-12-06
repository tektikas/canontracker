// E-mail verification probe: node scripts/email-verify-probe.mjs <baseUrl> <server cwd>
// Server in NUXT_MAIL_MODE=log (default): the message lands in <cwd>/.data/mail/. Sign-up → mail with a link → the link verifies
// (no session) → a second use is refused → an expired token is refused (database edited) → resend is throttled (3 per hour,
// sign-up's mail counts) → a guest gets no mail → changing the e-mail un-verifies and mails the new address.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const base = process.argv[2] ?? 'http://localhost:3000'
const cwd = process.argv[3] ?? '.'
const dir = join(cwd, '.data', 'mail')
const db = new DatabaseSync(join(cwd, '.data', 'storybible.db'), { timeout: 5000 })
const run = Date.now().toString(36)
let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== '' ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})` : ''}`)
}
function web(ip) {
  let cookie = ''
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, cookie }, body: body === undefined ? undefined : JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data; try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const mailsTo = (to) => {
  try { return readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(readFileSync(join(dir, f), 'utf8'))).filter(m => m.to === to) } catch { return [] }
}
const tokenOf = m => new URL(m.link).searchParams.get('token')
const net = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`

const email = `verify-${run}@probe.example`
const u = web(`${net}.1`)
const anon = web(`${net}.2`)
const made = await u('/api/auth/signup', { method: 'POST', body: { name: 'Vera Probe', email, password: 'probe-pass-123' } })
check('sign-up works and reports the mail as sent', made.status === 200 && made.data.mail === 'sent', made.data)
let me = (await u('/api/me')).data
check('/api/me: not verified yet', me.user?.email_verified === false && me.user.email_verified_at === null, me.user)

const first = mailsTo(email)
check('one mail written for the new address', first.length === 1, first.length)
const m1 = first[0]
check('mail is branded HTML with a text part', /<!doctype html>/i.test(m1?.html ?? '') && /CanonTracker/.test(m1?.html ?? '') && (m1?.text ?? '').includes('/verify-email?token='), m1?.subject)
check('mail has a button, dark-mode styles and the link twice', /prefers-color-scheme: dark/.test(m1?.html) && (m1.html.split(m1.link).length - 1) >= 2)
check('link points at /verify-email on the serving host', m1?.link?.startsWith(`${base}/verify-email?token=`), m1?.link)
const t1 = tokenOf(m1)
const stored = db.prepare('select token_hash, used_at from email_tokens where email = ?').all(email)
check('only the sha256 of the token is stored', stored.length === 1 && stored[0].token_hash.length === 64 && !JSON.stringify(stored).includes(t1))

// The link page itself is public.
const page = await fetch(`${base}/verify-email?token=${t1}`, { redirect: 'manual' })
check('the link page renders without a session', page.status === 200, page.status)

const ver = await anon('/api/account/verify-email', { method: 'POST', body: { token: t1 } })
check('link verifies with no session', ver.status === 200 && ver.data.verified === true && ver.data.email === email, ver.data)
me = (await u('/api/me')).data
check('/api/me: verified now', me.user?.email_verified === true && !!me.user.email_verified_at)
const again = await anon('/api/account/verify-email', { method: 'POST', body: { token: t1 } })
check('second use is refused', again.status === 400 && again.data.statusMessage === 'TOKEN_USED', again.data)
const junk = await anon('/api/account/verify-email', { method: 'POST', body: { token: 'not-a-real-token-at-all-0000' } })
check('unknown token is refused', junk.status === 400 && junk.data.statusMessage === 'INVALID_TOKEN', junk.data)
const none = await anon('/api/account/verify-email', { method: 'POST', body: {} })
check('missing token is refused', none.status === 400, none.status)

// Already verified: resend is a no-op, no mail.
const noop = await u('/api/account/verify-email-send', { method: 'POST' })
check('resend when verified is a no-op', noop.status === 200 && noop.data.status === 'verified' && mailsTo(email).length === 1, noop.data)

// Changing the e-mail un-verifies and mails the new address.
const email2 = `verify2-${run}@probe.example`
const chg = await u('/api/account/profile', { method: 'PATCH', body: { name: 'Vera Probe', email: email2 } })
check('profile e-mail change reports a sent mail', chg.status === 200 && chg.data.mail === 'sent', chg.data)
me = (await u('/api/me')).data
check('new address is unverified', me.user?.email === email2 && me.user.email_verified === false)
const m2 = mailsTo(email2)
check('a mail went to the new address, none to the old', m2.length === 1 && mailsTo(email).length === 1)
const staleUse = await anon('/api/account/verify-email', { method: 'POST', body: { token: tokenOf(m2[0]) } })
check('the new link verifies the new address', staleUse.status === 200 && staleUse.data.email === email2, staleUse.data)

// Expired: edit the stored expiry, as a clock would.
const email3 = `verify3-${run}@probe.example`
const e = web(`${net}.3`)
await e('/api/auth/signup', { method: 'POST', body: { name: 'Eve Probe', email: email3, password: 'probe-pass-123' } })
const t3 = tokenOf(mailsTo(email3)[0])
db.prepare(`update email_tokens set expires_at = ? where email = ?`).run(new Date(Date.now() - 1000).toISOString(), email3)
const exp = await anon('/api/account/verify-email', { method: 'POST', body: { token: t3 } })
check('expired token is refused', exp.status === 400 && exp.data.statusMessage === 'TOKEN_EXPIRED', exp.data)
me = (await e('/api/me')).data
check('expired link did not verify', me.user?.email_verified === false)

// Resend: sign-up's mail + 2 resends = 3 in the hour; the 4th asks to wait. A new mail has a new token; the old one still works once.
const r1 = await e('/api/account/verify-email-send', { method: 'POST' })
const r2 = await e('/api/account/verify-email-send', { method: 'POST' })
const r3 = await e('/api/account/verify-email-send', { method: 'POST' })
check('two resends go out', r1.status === 200 && r2.status === 200 && mailsTo(email3).length === 3, [r1.status, r2.status])
check('the third resend in an hour is throttled (429)', r3.status === 429 && r3.data.statusMessage === 'TOO_MANY_REQUESTS' && mailsTo(email3).length === 3, r3.data)
const t3b = tokenOf(mailsTo(email3)[2])
const ok3 = await anon('/api/account/verify-email', { method: 'POST', body: { token: t3b } })
check('the newest link verifies', ok3.status === 200, ok3.data)
const unauth = await anon('/api/account/verify-email-send', { method: 'POST' })
check('resend needs a session', unauth.status === 401, unauth.status)

// Guests: no mail, no banner state, resend refused.
const before = readdirSync(dir).length
const g = web(`${net}.4`)
const guest = await g('/api/auth/guest', { method: 'POST' })
check('guest is created', guest.status === 200, guest.status)
const gme = (await g('/api/me')).data
check('guest counts as verified (no banner)', gme.user?.guest === true && gme.user.email_verified === true)
const gr = await g('/api/account/verify-email-send', { method: 'POST' })
check('guest resend is refused', gr.status === 409 && gr.data.statusMessage === 'NO_MAILBOX', gr.data)
const gEmail = gme.user.email
check('no mail for the guest', mailsTo(gEmail).length === 0 && readdirSync(dir).length === before)
const gTokens = db.prepare('select count(*) as n from email_tokens t join users u on u.id = t.user_id where u.guest = 1 or u.email like ?').get('%.invalid')
check('no token rows for guests or template users', gTokens.n === 0, gTokens)

// Parallel Resends can't beat the limit: six at once on a fresh account send at most three mails (sign-up's included).
const email4 = `verify4-${run}@probe.example`
const par = web(`${net}.5`)
await par('/api/auth/signup', { method: 'POST', body: { name: 'Pat Probe', email: email4, password: 'probe-pass-123' } })
const burst = await Promise.all(Array.from({ length: 6 }, () => par('/api/account/verify-email-send', { method: 'POST' })))
await new Promise(r => setTimeout(r, 1500))
const nOk = burst.filter(r => r.status === 200).length
const nThrottled = burst.filter(r => r.status === 429).length
check('parallel Resends: at most 3 mails in total', mailsTo(email4).length === 3 && db.prepare('select count(*) as n from email_tokens where email = ?').get(email4).n === 3, mailsTo(email4).length)
check('parallel Resends: two go out, four are throttled', nOk === 2 && nThrottled === 4, [nOk, nThrottled])

// A spoofed forwarding header never reaches the link or the HTML.
const email5 = `verify5-${run}@probe.example`
const spoof = await fetch(base + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `${net}.6`, 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https', 'x-original-host': 'evil.example', forwarded: 'host=evil.example' }, body: JSON.stringify({ name: 'Sid Spoof', email: email5, password: 'probe-pass-123' }) })
check('spoofed-header sign-up works', spoof.status === 200, spoof.status)
const sm = mailsTo(email5)[0]
check('X-Forwarded-Host never reaches the link, text or HTML', !!sm && sm.link.startsWith(`${base}/verify-email?token=`) && !JSON.stringify(sm).includes('evil.example'), sm?.link)

// Addresses that could redirect the envelope are refused at sign-up and in Profile.
for (const bad of ['<postmaster>x@y.example', 'a@b.example,c@d.example', '"q"@y.example']) {
  const r = await web(`${net}.7`)('/api/auth/signup', { method: 'POST', body: { name: 'Bad Mail', email: bad, password: 'probe-pass-123' } })
  check(`sign-up refuses ${bad}`, r.status === 400, r.status)
}

// On confirmation the Free studio's monthly AI turns on (a claim, no credits: the one-time trial is retired, c164); confirming a changed
// address later adds nothing and says so.
const email6 = `verify6-${run}@probe.example`
const t6 = web(`${net}.8`)
await t6('/api/auth/signup', { method: 'POST', body: { name: 'Tess Probe', email: email6, password: 'probe-pass-123' } })
const studio6 = await t6('/api/studios', { method: 'POST', body: { name: `Tess ${run}` } })
const first6 = await anon('/api/account/verify-email', { method: 'POST', body: { token: tokenOf(mailsTo(email6)[0]) } })
const grants = () => db.prepare(`select count(*) n from wallet_entries where studio_id = ? and kind = 'trial_grant'`).get(studio6.data.id).n
const claims = () => db.prepare('select count(*) n from trial_claims where studio_id = ?').get(studio6.data.id).n
check('first confirm: the free monthly AI is on (one claim, no trial_grant row)', first6.status === 200 && first6.data.free_ai === 'started' && claims() === 1 && grants() === 0, [first6.data, claims(), grants()])
const email6b = `verify6b-${run}@probe.example`
await t6('/api/account/profile', { method: 'PATCH', body: { name: 'Tess Probe', email: email6b } })
const second6 = await anon('/api/account/verify-email', { method: 'POST', body: { token: tokenOf(mailsTo(email6b)[0]) } })
check('confirming a changed e-mail: free_ai "already", no second claim, no trial_grant row', second6.status === 200 && second6.data.free_ai === 'already' && claims() === 1 && grants() === 0, [second6.data, claims(), grants()])

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
