// Password reset by e-mail probe (task #804): node scripts/password-reset-probe.mjs <port>
// Starts its own throwaway server (temp cwd, NUXT_MAIL_MODE=log) on <port>, plus a local slow/failing SMTP stand-in on <port+1>
// for the timing phase. Sends nothing outside localhost and never touches the checkout's .data/.
// Covers:
// 1. /login link to /forgot-password (keeping ?redirect), no "not available" text; /forgot-password UI; /reset-password/<token> public.
// 2. Identical 200 { ok: true } for real, unknown, guest, template, *.invalid and disabled accounts; no mail/row/audit for non-eligible ones.
// 3. Token: 32 random bytes, only sha256 stored, 1 h expiry, single use; branded mail ("Reset your CanonTracker password",
//    "Choose a new password", ignore line, link twice, X-Forwarded-Host ignored).
// 4. Secret-link rules: no-store, noindex, no-referrer, meta tags, no analytics; opening page / checking token never consumes it;
//    errors never echo the token; no token in server log (even on [mail:log], GET page, and induced 500).
// 5. Invalidation: newer request kills older link; Profile password change kills older link; e-mail change kills older link;
//    disabled account cannot reset with an older link; expired link refused.
// 6. Limits: 3 mails/hour/account (4th returns same 200 { ok: true }, no 4th mail, 3rd link stays valid); per-IP 429; bad body 400.
// 7. Reset success: sets password, signs in to last_project_id, verifies email_verified_at & turns on Free monthly AI, audits
//    account.password_reset, sends "Your CanonTracker password was changed" mail.
// 8. Sessions: two browsers + legacy (no renewedAt) + equal-timestamp (renewedAt === sessions_from) signed out on reset AND on
//    Profile password change (keeping the browser that changed it); sb_ MCP agent token stays working.
// 9. Parallel reset submissions on one link: exactly one 200, the rest refused.
// 10. Slow SMTP stand-in (1200 ms delay): forgot-password answers in < 300 ms for both real and unknown addresses while mail
//     finishes in the background; a failing SMTP server still answers 200 fast and logs the failure without leaking the token.
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { createWriteStream, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { killOnExit, tempDir } from './lib/temp-dir.mjs'

const port = Number(process.argv[2])
if (!port) { console.error('usage: node scripts/password-reset-probe.mjs <port>'); process.exit(2) }
const smtpPort = port + 1
const root = new URL('..', import.meta.url).pathname
const base = `http://localhost:${port}`
const run = Date.now().toString(36)
const netPrefix = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
let hostOctet = 1
const freshIp = () => `${netPrefix}.${hostOctet++}`

let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== '' ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300)})` : ''}`)
}

// Same iron-webcrypto h3 seals sessions with, so we can forge a pre-fix (no renewedAt) and an equal-timestamp cookie.
const authUtils = realpathSync(join(root, 'node_modules/nuxt-auth-utils'))
const h3Dir = realpathSync(join(authUtils, '..', 'h3'))
const iron = await import(pathToFileURL(createRequire(join(h3Dir, 'dist/index.mjs')).resolve('iron-webcrypto')).href)

const SESSION_PW = randomBytes(24).toString('hex')
const cwd = tempDir('password-reset-probe-')
const logFile = join(cwd, 'server.log')
const mailDir = join(cwd, '.data', 'mail')
const dbPath = join(cwd, '.data', 'storybible.db')
const allTokens = new Set()
const allResponses = []

let server
async function startServer(extraEnv = {}) {
  const out = createWriteStream(logFile, { flags: 'a' })
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NUXT_') && !k.startsWith('STRIPE_')))
  server = killOnExit(spawn(process.execPath, [join(root, '.output/server/index.mjs')], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...baseEnv, PORT: String(port), HOST: 'localhost', NUXT_MODEL_MODE: 'mock', NUXT_MAIL_MODE: 'log', NUXT_SESSION_PASSWORD: SESSION_PW, ...extraEnv },
  }))
  server.stdout.pipe(out)
  server.stderr.pipe(out)
  for (let i = 0; i < 300; i++) {
    if (server.exitCode !== null) throw new Error(`server exited early (${server.exitCode})`)
    try { if ((await fetch(`${base}/api/health`)).ok) return } catch {}
    await delay(100)
  }
  throw new Error('server did not become ready')
}
async function stopServer() {
  if (!server || server.exitCode !== null) return
  const done = new Promise(r => server.once('close', r))
  server.kill('SIGTERM')
  await done
}

function web(ip = null) {
  let cookie = ''
  const fn = async (path, { method = 'GET', body, raw, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        ...(raw !== undefined || body !== undefined ? { 'content-type': 'application/json' } : {}),
        'x-forwarded-for': ip ?? freshIp(),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    allResponses.push(text)
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data, text, headers: res.headers }
  }
  fn.cookie = () => cookie
  fn.setCookie = (c) => { cookie = c }
  return fn
}

async function forgeCookie(data) {
  const sealed = await iron.seal(globalThis.crypto, { id: randomUUID(), createdAt: Date.now() - 86_400_000, data }, SESSION_PW, { ...iron.defaults, ttl: 0 })
  return `nuxt-session=${sealed}`
}

const mailsTo = (to, purpose) => {
  try {
    return readdirSync(mailDir).filter(f => f.endsWith('.json')).sort()
      .map(f => JSON.parse(readFileSync(join(mailDir, f), 'utf8')))
      .filter(m => m.to === to && (!purpose || m.purpose === purpose))
  } catch { return [] }
}
const allMails = () => {
  try { return readdirSync(mailDir).filter(f => f.endsWith('.json')).length } catch { return 0 }
}
async function waitMails(to, purpose, want) {
  for (let i = 0; i < 40 && mailsTo(to, purpose).length < want; i++) await delay(100)
  await delay(150)
  return mailsTo(to, purpose)
}
const tokenFromLink = (m) => {
  const tok = m?.link?.match(/\/reset-password\/([^/?#]+)/)?.[1] ?? null
  if (tok) allTokens.add(tok)
  return tok
}
const openDb = () => new DatabaseSync(dbPath, { timeout: 5000 })

// Local fake SMTP server with configurable delay and RCPT reply.
function startFakeSmtp({ delayMs = 0, rcptReply = '250 ok' } = {}) {
  const received = []
  const srv = createServer((sock) => {
    sock.on('error', () => {})
    sock.setEncoding('utf8')
    let inData = false
    let buf = ''
    let to = ''
    let data = ''
    setTimeout(() => { if (!sock.destroyed) sock.write('220 slow-fake ESMTP\r\n') }, delayMs)
    sock.on('data', (chunk) => {
      buf += chunk
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n')
          if (end < 0) return
          data = buf.slice(0, end)
          buf = buf.slice(end + 5)
          inData = false
          received.push({ to, data })
          sock.write('250 queued\r\n')
          continue
        }
        const i = buf.indexOf('\r\n')
        if (i < 0) return
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        if (line.startsWith('EHLO')) sock.write('250 fake\r\n')
        else if (line.startsWith('MAIL FROM')) sock.write('250 ok\r\n')
        else if (line.startsWith('RCPT TO')) { to = line; sock.write(`${rcptReply}\r\n`) }
        else if (line === 'DATA') { inData = true; sock.write('354 go\r\n') }
        else if (line === 'QUIT') { sock.write('221 bye\r\n'); sock.end() }
      }
    })
  })
  return new Promise((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(smtpPort, '127.0.0.1', () => resolve({ received, close: () => new Promise(r => srv.close(r)) }))
  })
}

async function mcpInit(secret) {
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } } }),
  })
}

try {
  await startServer()

  // ---------- 1. Pages & login link ----------
  const loginPage = await web()('/login?redirect=%2Fcanon')
  check('/login answers 200 and links "Forgot your password?" to /forgot-password keeping ?redirect',
    loginPage.status === 200 && /Forgot your password\?/.test(loginPage.text)
    && /href="\/forgot-password\?redirect=(?:\/|%2F)canon"/.test(loginPage.text)
    && !/isn[’']t available yet|contact your studio owner/i.test(loginPage.text),
    loginPage.status)

  const forgotPage = await web()('/forgot-password?redirect=%2Fcanon')
  check('/forgot-password answers 200 signed out with Send reset link',
    forgotPage.status === 200 && /Send reset link/.test(forgotPage.text), forgotPage.status)

  // ---------- 2. Unknown address, guests, template, *.invalid, bad bodies ----------
  const anon = web()
  const badBody = await anon('/api/auth/forgot-password', { method: 'POST', raw: '[]' })
  check('non-object JSON body on forgot-password: 400 BAD_BODY', badBody.status === 400 && badBody.data?.statusMessage === 'BAD_BODY', badBody.status)
  const badEmail = await anon('/api/auth/forgot-password', { method: 'POST', body: { email: 'not-an-email' } })
  check('invalid email syntax on forgot-password: 400 INVALID', badEmail.status === 400, badEmail.status)

  const unknownEmail = `nobody-${run}@probe.example`
  const mailCount0 = allMails()
  const rUnknown = await anon('/api/auth/forgot-password', { method: 'POST', body: { email: unknownEmail } })
  await delay(300)
  check('unknown address returns 200 { ok: true } with no mail',
    rUnknown.status === 200 && rUnknown.data?.ok === true && allMails() === mailCount0, [rUnknown.status, rUnknown.data])

  // Guest + template + *.invalid get no mail and no password_resets row.
  const guest = web()
  await guest('/api/auth/guest', { method: 'POST' })
  const guestEmail = (await guest('/api/me')).data?.user?.email
  const invalidEmail = `someone-${run}@probe.invalid`
  await web()('/api/auth/signup', { method: 'POST', body: { name: 'Invalid User', email: invalidEmail, password: 'probe-pass-123' } })
  const db0 = openDb()
  const tplRow = db0.prepare(`select email from users where email like 'template-%@demo.invalid' limit 1`).get()
  db0.close()
  const mailCountBeforeNon = allMails()
  const rGuest = await anon('/api/auth/forgot-password', { method: 'POST', body: { email: guestEmail } })
  const rInv = await anon('/api/auth/forgot-password', { method: 'POST', body: { email: invalidEmail } })
  const rTpl = tplRow ? await anon('/api/auth/forgot-password', { method: 'POST', body: { email: tplRow.email } }) : { status: 200, data: { ok: true } }
  await delay(300)
  check('guest, template, *.invalid: same 200 { ok: true }, no mail sent',
    rGuest.status === 200 && rGuest.data?.ok === true
    && rInv.status === 200 && rInv.data?.ok === true
    && rTpl.status === 200 && rTpl.data?.ok === true
    && allMails() === mailCountBeforeNon, [rGuest.status, rInv.status, rTpl.status, allMails() - mailCountBeforeNon])

  // ---------- 3. Real account + branded mail + sha256 only + secret-link headers + check never consumes ----------
  const email1 = `alice-${run}@probe.example`
  const pass1 = 'initial-pass-123'
  const b1 = web()
  await b1('/api/auth/signup', { method: 'POST', body: { name: 'Alice Reset', email: email1, password: pass1 } })
  const s1 = await b1('/api/studios', { method: 'POST', body: { name: `Alice Studio ${run}` } })
  const p1a = await b1('/api/projects', { method: 'POST', body: { studio_id: s1.data.id, name: 'First World', medium: 'prose' } })
  const p1b = await b1('/api/projects', { method: 'POST', body: { studio_id: s1.data.id, name: 'Second World', medium: 'prose' } })
  // Switch to p1b so last_project_id = p1b.id
  await b1(`/api/projects/${p1b.data.id}/switch`, { method: 'POST' })
  // Create a second browser session for Alice + an sb_ MCP token
  const b2 = web()
  await b2('/api/auth/login', { method: 'POST', body: { email: email1, password: pass1 } })
  const tokRes = await b1('/api/agent-tokens', { method: 'POST', body: { name: 'alice agent' } })
  const aliceSb = tokRes.data?.secret
  check('setup: Alice has two browsers, two projects (last = p1b), and an sb_ token',
    !!p1a.data?.id && !!p1b.data?.id && /^sb_/.test(aliceSb ?? ''), [p1a.status, p1b.status, tokRes.status])

  // Request reset with spoofed X-Forwarded-Host to ensure it never reaches the link.
  const rReal = await anon('/api/auth/forgot-password', {
    method: 'POST',
    body: { email: `  ${email1.toUpperCase()}  ` },
    headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https', forwarded: 'host=evil.example' },
  })
  check('real account returns exact same 200 { ok: true } as unknown',
    rReal.status === rUnknown.status && JSON.stringify(rReal.data) === JSON.stringify(rUnknown.data), [rReal.status, rReal.data])
  const resetMails1 = await waitMails(email1, 'password-reset', 1)
  const m1 = resetMails1[0]
  const t1 = tokenFromLink(m1)
  check('reset mail sent with branded HTML, text, subject, CTA, ignore line, link twice, no spoofed host',
    !!m1 && m1.subject === 'Reset your CanonTracker password'
    && /<!doctype html>/i.test(m1.html) && /Choose a new password/.test(m1.html)
    && /didn[’']t ask for this/i.test(m1.html) && /didn[’']t ask for this/i.test(m1.text)
    && m1.link?.startsWith(`${base}/reset-password/`) && (m1.html.split(m1.link).length - 1) >= 2
    && !JSON.stringify(m1).includes('evil.example'), m1?.subject)

  // DB checks: only sha256 stored, 1h expiry, audit row written (and NOT for unknown/guest).
  {
    const db = openDb()
    const hasTable = !!db.prepare(`select 1 from sqlite_master where type = 'table' and name = 'password_resets'`).get()
    const rows = hasTable ? db.prepare('select * from password_resets where email = ?').all(email1) : []
    const ttlMs = rows[0] ? Date.parse(rows[0].expires_at) - Date.parse(rows[0].created_at) : 0
    const badRows = hasTable ? db.prepare(`select count(*) n from password_resets p join users u on u.id = p.user_id where u.guest = 1 or u.email like '%.invalid'`).get().n : -1
    const audits = db.prepare(`select event_type, detail from audit_events where event_type = 'account.password_reset_requested'`).all()
    const unknownAudit = db.prepare(`select count(*) n from audit_events where detail like ?`).get(`%${unknownEmail}%`).n
    db.close()
    check('password_resets stores only 64-hex sha256, ~1h expiry, none for guests/*.invalid',
      hasTable && rows.length === 1 && rows[0].token_hash.length === 64 && !JSON.stringify(rows).includes(t1 ?? 'NONE')
      && Math.abs(ttlMs - 3_600_000) < 2000 && badRows === 0, { hasTable, n: rows.length, ttlMs, badRows })
    check('auditAccount wrote account.password_reset_requested for real user, none for unknown, never token',
      audits.length === 1 && !JSON.stringify(audits).includes(t1 ?? 'NONE') && unknownAudit === 0, { audits: audits.length, unknownAudit })
  }

  // Secret-link page headers, meta tags, no analytics, and GET never consumes.
  const page1 = await anon(`/reset-password/${t1}`)
  const page1Again = await anon(`/reset-password/${t1}`)
  check('/reset-password/<token> answers 200 with no-store, noindex, no-referrer, meta tags, Save and log in',
    page1.status === 200 && page1Again.status === 200
    && page1.headers.get('cache-control') === 'no-store'
    && (page1.headers.get('x-robots-tag') ?? '').includes('noindex')
    && page1.headers.get('referrer-policy') === 'no-referrer'
    && /name="robots" content="noindex"/.test(page1.text)
    && /name="referrer" content="no-referrer"/.test(page1.text)
    && /Save and log in/.test(page1.text)
    && !/ctAnalyticsFilter/.test(page1.text),
    { status: page1.status, cc: page1.headers.get('cache-control'), robots: page1.headers.get('x-robots-tag'), ref: page1.headers.get('referrer-policy') })

  const chk1a = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: t1 } })
  const chk1b = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: t1 } })
  check('POST /api/auth/reset-password/check is read-only (does not consume) and sends no-store',
    chk1a.status === 200 && chk1b.status === 200 && chk1a.headers.get('cache-control') === 'no-store', [chk1a.status, chk1b.status])

  const junkTok = 'unknown-token-never-echo-me-0123456789'
  allTokens.add(junkTok)
  const chkJunk = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: junkTok } })
  const subJunk = await anon('/api/auth/reset-password', { method: 'POST', body: { token: junkTok, password: 'new-password-123' } })
  const pageJunk = await anon(`/reset-password/${junkTok}`)
  check('unknown link: check & submit refused without echoing token; page shows link to /forgot-password',
    chkJunk.status === 404 && chkJunk.data?.statusMessage === 'INVALID_TOKEN'
    && subJunk.status === 404 && subJunk.data?.statusMessage === 'INVALID_TOKEN'
    && !chkJunk.text.includes(junkTok) && !subJunk.text.includes(junkTok)
    && pageJunk.status === 200 && /href="\/forgot-password"/.test(pageJunk.text),
    [chkJunk.status, subJunk.status, pageJunk.status])

  // ---------- 4. Newer request kills older link + 3/hour account limit ----------
  await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email1 } })
  const resetMails2 = await waitMails(email1, 'password-reset', 2)
  const t2 = tokenFromLink(resetMails2[1])
  const chkOld1 = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: t1 } })
  const subOld1 = await anon('/api/auth/reset-password', { method: 'POST', body: { token: t1, password: 'try-old-pass-123' } })
  check('newer reset request kills the older link',
    !!t2 && t2 !== t1 && chkOld1.status === 410 && chkOld1.data?.statusMessage === 'TOKEN_REPLACED'
    && subOld1.status === 410 && subOld1.data?.statusMessage === 'TOKEN_REPLACED', [chkOld1.status, subOld1.status])

  // 3rd request succeeds, 4th is silently throttled (same 200 { ok: true }, no 4th mail, 3rd link stays valid!)
  await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email1 } })
  const resetMails3 = await waitMails(email1, 'password-reset', 3)
  const t3 = tokenFromLink(resetMails3[2])
  const r4th = await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email1 } })
  await delay(300)
  const resetMailsAfter4 = mailsTo(email1, 'password-reset')
  const chkT3After4 = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: t3 } })
  check('3 mails/hour/account: 4th returns same 200 { ok: true }, sends no 4th mail, keeps 3rd link alive',
    r4th.status === 200 && r4th.data?.ok === true && resetMailsAfter4.length === 3 && chkT3After4.status === 200,
    { status: r4th.status, count: resetMailsAfter4.length, chkT3: chkT3After4.status })

  // Weak password rejected without consuming t3.
  const weak = await anon('/api/auth/reset-password', { method: 'POST', body: { token: t3, password: 'short' } })
  const chkAfterWeak = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: t3 } })
  check('weak password (< 8 chars) refused 400 WEAK_PASSWORD without consuming token',
    weak.status === 400 && weak.data?.statusMessage === 'WEAK_PASSWORD' && chkAfterWeak.status === 200, [weak.status, chkAfterWeak.status])

  // ---------- 5. Successful reset: sessions invalidated (incl. legacy & equal-ms), last_project_id, email_verified, Free AI, confirmation mail, sb_ survives ----------
  // Forge a pre-fix legacy cookie (no renewedAt) for Alice before reset.
  const aliceMeBefore = (await b1('/api/me')).data
  const aliceId = aliceMeBefore.user.id
  check('Alice starts with unverified email before reset', aliceMeBefore.user.email_verified === false)
  const legacyCookie = await forgeCookie({ user: { id: aliceId }, projectId: p1b.data.id, loggedInAt: new Date(Date.now() - 86_400_000).toISOString() })
  check('forged legacy cookie (no renewedAt) works before reset', (await web()('/api/me', { headers: { cookie: legacyCookie } })).data?.user?.id === aliceId)

  const b3 = web()
  const pass2 = 'brand-new-pass-456'
  const resetOk = await b3('/api/auth/reset-password', { method: 'POST', body: { token: t3, password: pass2 } })
  check('reset succeeds 200, opens last_project_id (p1b)',
    resetOk.status === 200 && resetOk.data?.project_id === p1b.data.id, resetOk.data)

  const b3Me = (await b3('/api/me')).data
  check('reset browser is signed in, on last_project_id, email verified',
    b3Me.user?.id === aliceId && b3Me.current?.project?.id === p1b.data.id
    && b3Me.user?.email_verified === true && !!b3Me.user?.email_verified_at,
    { id: b3Me.user?.id, proj: b3Me.current?.project?.id, ver: b3Me.user?.email_verified })

  // Free allowance turned on via startFreeAllowanceFor, sessions_from set, audit written.
  let sessionsFromAfterReset = null
  {
    const db = openDb()
    let uRow = null
    try { uRow = db.prepare('select sessions_from, email_verified_at from users where id = ?').get(aliceId) } catch {}
    sessionsFromAfterReset = uRow?.sessions_from
    const claimCount = db.prepare('select count(*) n from trial_claims where studio_id = ?').get(s1.data.id).n
    const resetAudits = db.prepare(`select detail from audit_events where event_type = 'account.password_reset' and target_id = ?`).all(aliceId)
    db.close()
    check('reset sets users.sessions_from, verifies email, starts Free AI allowance, audits account.password_reset',
      !!sessionsFromAfterReset && !!uRow?.email_verified_at && claimCount === 1
      && resetAudits.length === 1 && !JSON.stringify(resetAudits).includes(t3 ?? 'NONE') && !JSON.stringify(resetAudits).includes(pass2),
      { sessionsFromAfterReset, claimCount, audits: resetAudits.length })
  }

  // Both prior browsers + legacy cookie + exact equal-timestamp cookie are signed out for the whole request!
  const b1Stats = await b1('/api/stats')
  const b2Me = await b2('/api/me')
  const legMe = await web()('/api/me', { headers: { cookie: legacyCookie } })
  const eqMs = sessionsFromAfterReset ? Date.parse(sessionsFromAfterReset) : 0
  const equalCookie = await forgeCookie({ user: { id: aliceId }, projectId: p1b.data.id, loggedInAt: sessionsFromAfterReset, renewedAt: eqMs })
  const eqMe = await web()('/api/me', { headers: { cookie: equalCookie } })
  const eqStats = await web()('/api/stats', { headers: { cookie: equalCookie } })
  check('prior browsers, legacy (no renewedAt), and equal-timestamp sessions are signed out everywhere',
    b1Stats.status === 401 && b2Me.data?.user === null && legMe.data?.user === null
    && eqMe.data?.user === null && eqStats.status === 401,
    { b1Stats: b1Stats.status, b2User: b2Me.data?.user, legUser: legMe.data?.user, eqUser: eqMe.data?.user, eqStats: eqStats.status })

  // sb_ MCP token stays working!
  const mcpAfterReset = await mcpInit(aliceSb)
  check('agent token (sb_...) stays working after password reset', mcpAfterReset.status === 200, mcpAfterReset.status)

  // Old password rejected, new password works, token cannot be reused.
  const oldLogin = await web()('/api/auth/login', { method: 'POST', body: { email: email1, password: pass1 } })
  const newLogin = await web()('/api/auth/login', { method: 'POST', body: { email: email1, password: pass2 } })
  const reuse = await anon('/api/auth/reset-password', { method: 'POST', body: { token: t3, password: 'another-pass-789' } })
  check('old password rejected (401), new password logs in (200), used link refused',
    oldLogin.status === 401 && newLogin.status === 200 && reuse.status === 410 && reuse.data?.statusMessage === 'TOKEN_USED', [oldLogin.status, newLogin.status, reuse.status, reuse.data?.statusMessage])

  // Password-changed notification mail sent after reset.
  const changedMails1 = await waitMails(email1, 'password-changed', 1)
  check('password-changed mail sent after reset with subject and recovery guidance',
    changedMails1.length === 1 && changedMails1[0].subject === 'Your CanonTracker password was changed'
    && /forgot-password/.test(changedMails1[0].html) && /forgot-password/.test(changedMails1[0].text),
    changedMails1[0]?.subject)

  // ---------- 6. Profile "Change password": signs out other browser, keeps current browser, kills open reset links, sends mail, keeps sb_ ----------
  const email2 = `bob-${run}@probe.example`
  const bobA = web()
  await bobA('/api/auth/signup', { method: 'POST', body: { name: 'Bob Change', email: email2, password: 'bob-pass-1111' } })
  const bobS = await bobA('/api/studios', { method: 'POST', body: { name: `Bob Studio ${run}` } })
  await bobA('/api/projects', { method: 'POST', body: { studio_id: bobS.data.id, name: 'Bob World', medium: 'prose' } })
  const bobB = web()
  await bobB('/api/auth/login', { method: 'POST', body: { email: email2, password: 'bob-pass-1111' } })
  const bobSb = (await bobA('/api/agent-tokens', { method: 'POST', body: { name: 'bob agent' } })).data?.secret
  // Bob requests a reset link first, then changes password in Profile instead.
  await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email2 } })
  const bobResetTok = tokenFromLink((await waitMails(email2, 'password-reset', 1))[0])
  const bobChg = await bobA('/api/account/password', { method: 'POST', body: { current: 'bob-pass-1111', next: 'bob-pass-2222' } })
  const bobAMe = await bobA('/api/me')
  const bobAStats = await bobA('/api/stats')
  const bobBMe = await bobB('/api/me')
  const bobBStats = await bobB('/api/stats')
  const bobOldLink = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: bobResetTok } })
  const bobMcp = await mcpInit(bobSb)
  const bobChgMails = await waitMails(email2, 'password-changed', 1)
  check('Profile Change password: keeps browser A, signs out browser B, kills old reset link, keeps sb_, sends mail',
    bobChg.status === 200 && bobAMe.data?.user?.email === email2 && bobAStats.status === 200
    && bobBMe.data?.user === null && bobBStats.status === 401
    && bobOldLink.status >= 400 && bobMcp.status === 200
    && bobChgMails.length === 1 && bobChgMails[0].subject === 'Your CanonTracker password was changed',
    { chg: bobChg.status, aMe: !!bobAMe.data?.user, aStats: bobAStats.status, bUser: bobBMe.data?.user, bStats: bobBStats.status, oldLink: bobOldLink.status, mcp: bobMcp.status, mails: bobChgMails.length })

  // ---------- 6b. A renewal at the moment of the change: an old browser's /api/me passes the session check, the password changes, then it renews ----------
  const bobId = bobAMe.data.user.id
  let pwNow = 'bob-pass-2222'
  let renewals = 0
  let survived = 0
  for (let round = 1; round <= 5; round++) {
    await delay(5)
    const old = await forgeCookie({ user: { id: bobId }, projectId: null, loggedInAt: new Date(Date.now() - 172_800_000).toISOString(), renewedAt: Date.now() - 172_800_000 })
    const next = `bob-pass-race-${round}`
    // The cutoff of the round before signs a two-day-old session out: clear it, as for someone who never changed their password.
    { const d = openDb(); d.prepare('update users set sessions_from = null where id = ?').run(bobId); d.close() }
    const tabs = Array.from({ length: 30 }, () => { const w = web(); w.setCookie(old); return w })
    const looks = tabs.slice(0, 15).map(w => w('/api/me'))
    const change = bobA('/api/account/password', { method: 'POST', body: { current: pwNow, next } })
    looks.push(...tabs.slice(15).map(w => w('/api/me')))
    const [changed] = await Promise.all([change, ...looks])
    if (changed.status !== 200) check(`race round ${round}: the change itself works`, false, changed.data)
    pwNow = next
    const renewed = tabs.filter(w => w.cookie() && w.cookie() !== old)
    renewals += renewed.length
    for (const w of renewed) if ((await w('/api/me')).data?.user) survived++
  }
  check('an old browser that renews its session while the password changes is signed out too', survived === 0, `${survived} of ${renewals} renewed sessions still signed in, 5 rounds`)
  check('the browser that changed the password stays signed in through all of it', (await bobA('/api/me')).data?.user?.id === bobId)

  // ---------- 7. Disabled account cannot request OR use older link; e-mail change kills link; expired link refused ----------
  const email3 = `carol-${run}@probe.example`
  const carol = web()
  await carol('/api/auth/signup', { method: 'POST', body: { name: 'Carol Edge', email: email3, password: 'carol-pass-111' } })
  await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email3 } })
  const tCarol = tokenFromLink((await waitMails(email3, 'password-reset', 1))[0])
  // Disable Carol directly in DB, verify older link is refused and new request sends no mail.
  {
    const db = openDb()
    db.prepare('update users set disabled_at = ? where email = ?').run(new Date().toISOString(), email3)
    db.close()
  }
  const disChk = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: tCarol } })
  const disSub = await anon('/api/auth/reset-password', { method: 'POST', body: { token: tCarol, password: 'carol-new-999' } })
  const disReq = await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email3 } })
  await delay(250)
  check('disabled account: older link refused (403 ACCOUNT_DISABLED), new request returns 200 with no mail',
    disChk.status === 403 && disSub.status === 403 && disReq.status === 200 && mailsTo(email3, 'password-reset').length === 1,
    [disChk.status, disSub.status, disReq.status, mailsTo(email3, 'password-reset').length])

  // E-mail changed after link was sent -> link refused.
  const email4 = `dave-${run}@probe.example`
  const dave = web()
  await dave('/api/auth/signup', { method: 'POST', body: { name: 'Dave Move', email: email4, password: 'dave-pass-111' } })
  await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email4 } })
  const tDave = tokenFromLink((await waitMails(email4, 'password-reset', 1))[0])
  await dave('/api/account/profile', { method: 'PATCH', body: { name: 'Dave Move', email: `dave2-${run}@probe.example` } })
  const movedChk = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: tDave } })
  const movedSub = await anon('/api/auth/reset-password', { method: 'POST', body: { token: tDave, password: 'dave-pass-222' } })
  check('e-mail changed since link sent: check and submit refused',
    !!tDave && movedChk.status === 410 && movedChk.data?.statusMessage === 'TOKEN_OUTDATED'
    && movedSub.status === 410 && movedSub.data?.statusMessage === 'TOKEN_OUTDATED', [movedChk.status, movedSub.status, movedChk.data?.statusMessage])

  // Expired link -> refused.
  const email5 = `eve-${run}@probe.example`
  await web()('/api/auth/signup', { method: 'POST', body: { name: 'Eve Late', email: email5, password: 'eve-pass-111' } })
  await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email5 } })
  const tEve = tokenFromLink((await waitMails(email5, 'password-reset', 1))[0])
  {
    const db = openDb()
    try { db.prepare('update password_resets set expires_at = ? where email = ?').run(new Date(Date.now() - 1000).toISOString(), email5) } catch {}
    db.close()
  }
  const expChk = await anon('/api/auth/reset-password/check', { method: 'POST', body: { token: tEve } })
  const expSub = await anon('/api/auth/reset-password', { method: 'POST', body: { token: tEve, password: 'eve-pass-222' } })
  check('expired link: check and submit refused',
    !!tEve && expChk.status === 410 && expChk.data?.statusMessage === 'TOKEN_EXPIRED'
    && expSub.status === 410 && expSub.data?.statusMessage === 'TOKEN_EXPIRED', [expChk.status, expSub.status, expChk.data?.statusMessage])

  // ---------- 8. Parallel reset use: exactly one succeeds ----------
  const email6 = `frank-${run}@probe.example`
  await web()('/api/auth/signup', { method: 'POST', body: { name: 'Frank Race', email: email6, password: 'frank-pass-000' } })
  await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email6 } })
  const tFrank = tokenFromLink((await waitMails(email6, 'password-reset', 1))[0])
  const candidates = ['frank-win-111', 'frank-win-222', 'frank-win-333', 'frank-win-444']
  const raced = await Promise.all(candidates.map(p => web()('/api/auth/reset-password', { method: 'POST', body: { token: tFrank, password: p } })))
  const winners = raced.filter(r => r.status === 200)
  const losers = raced.filter(r => r.status >= 400)
  check('4 parallel resets on one link: exactly one 200, three refused',
    winners.length === 1 && losers.length === 3, raced.map(r => r.status))

  // ---------- 9. Induced 500 during reset: no token in body or log, link still unused ----------
  const email7 = `grace-${run}@probe.example`
  await web()('/api/auth/signup', { method: 'POST', body: { name: 'Grace Fail', email: email7, password: 'grace-pass-111' } })
  await anon('/api/auth/forgot-password', { method: 'POST', body: { email: email7 } })
  const tGrace = tokenFromLink((await waitMails(email7, 'password-reset', 1))[0])
  {
    const db = openDb()
    db.exec(`create trigger probe_reset_fails before update on users when new.email = '${email7}' begin select raise(abort, 'probe: induced reset failure'); end`)
    db.close()
  }
  const failRes = await anon('/api/auth/reset-password', { method: 'POST', body: { token: tGrace, password: 'grace-pass-222' } })
  {
    const db = openDb()
    db.exec('drop trigger probe_reset_fails')
    db.close()
  }
  const retryGrace = await anon('/api/auth/reset-password', { method: 'POST', body: { token: tGrace, password: 'grace-pass-222' } })
  check('induced 500 during reset: 500 RESET_FAILED, generic message, no token echoed, link survives for retry',
    failRes.status === 500 && failRes.data?.statusMessage === 'RESET_FAILED'
    && !failRes.text.includes(tGrace ?? 'NONE') && !/induced/.test(failRes.text)
    && retryGrace.status === 200,
    [failRes.status, failRes.data?.statusMessage, retryGrace.status])

  // ---------- 10. Per-IP rate limit on forgot-password ----------
  const spammer = web(freshIp())
  const spamStatuses = []
  for (let i = 0; i < 12; i++) {
    const r = await spammer('/api/auth/forgot-password', { method: 'POST', body: { email: `spam-${i}-${run}@probe.example` } })
    spamStatuses.push(r.status)
  }
  check('per-IP rate limit on forgot-password: 10 allowed then 429',
    spamStatuses.slice(0, 10).every(s => s === 200) && spamStatuses[10] === 429, spamStatuses)

  // ---------- 11. Server log leak check (phase 1) ----------
  await stopServer()
  const log1 = readFileSync(logFile, 'utf8')
  const leakedTokens = [...allTokens].filter(t => log1.includes(t))
  check(`no reset token (${allTokens.size}) in server log, and [mail:log] redacted the link`,
    leakedTokens.length === 0 && /\[mail:log\].*Reset your CanonTracker password/.test(log1) && /\/reset-password\/\[(redacted|token)\]/.test(log1),
    { leaked: leakedTokens.length })

  // ---------- 12. Timing & non-blocking mail with a slow SMTP stand-in (1200 ms delay) ----------
  const slowSmtp = await startFakeSmtp({ delayMs: 1200 })
  try {
    await startServer({
      NUXT_MAIL_MODE: 'smtp',
      NUXT_SMTP_HOST: '127.0.0.1',
      NUXT_SMTP_PORT: String(smtpPort),
      NUXT_SMTP_SECURE: 'none',
      NUXT_SMTP_FROM: 'CanonTracker <no-reply@canontracker.test>',
    })
    const emailSlow = `slow-${run}@probe.example`
    await web()('/api/auth/signup', { method: 'POST', body: { name: 'Slow Smtp', email: emailSlow, password: 'slow-pass-111' } })
    await delay(1500) // let sign-up verification mail finish against slow SMTP
    const beforeSlow = slowSmtp.received.length

    const t0Real = Date.now()
    const rSlowReal = await web()('/api/auth/forgot-password', { method: 'POST', body: { email: emailSlow } })
    const dtReal = Date.now() - t0Real

    const t0Unk = Date.now()
    const rSlowUnk = await web()('/api/auth/forgot-password', { method: 'POST', body: { email: `missing-${run}@probe.example` } })
    const dtUnk = Date.now() - t0Unk

    check('slow SMTP (1200 ms): forgot-password answers in < 300 ms for both real and unknown addresses',
      rSlowReal.status === 200 && rSlowUnk.status === 200 && dtReal < 300 && dtUnk < 300,
      { dtReal, dtUnk })

    for (let i = 0; i < 30 && slowSmtp.received.length <= beforeSlow; i++) await delay(100)
    const delivered = slowSmtp.received.slice(beforeSlow)
    check('slow SMTP eventually received reset mail for real account only',
      delivered.length === 1 && delivered[0].to.includes(emailSlow) && delivered[0].data.includes('Reset your CanonTracker password'),
      { count: delivered.length, to: delivered[0]?.to })
  } finally {
    await stopServer()
    await slowSmtp.close()
  }

  // Failing SMTP (550): still answers 200 fast, logs failure without leaking token.
  const badSmtp = await startFakeSmtp({ delayMs: 200, rcptReply: '550 mailbox unavailable' })
  try {
    await startServer({
      NUXT_MAIL_MODE: 'smtp',
      NUXT_SMTP_HOST: '127.0.0.1',
      NUXT_SMTP_PORT: String(smtpPort),
      NUXT_SMTP_SECURE: 'none',
      NUXT_SMTP_FROM: 'CanonTracker <no-reply@canontracker.test>',
    })
    const t0Fail = Date.now()
    const rFail = await web()('/api/auth/forgot-password', { method: 'POST', body: { email: email2 } })
    const dtFail = Date.now() - t0Fail
    await delay(500)
    await stopServer()
    const logAll = readFileSync(logFile, 'utf8')
    check('failing SMTP (550): forgot-password still answers 200 fast and logs error cleanly',
      rFail.status === 200 && dtFail < 300 && /\[mail\] password reset mail not sent:/i.test(logAll),
      { status: rFail.status, dtFail })
  } finally {
    await stopServer()
    await badSmtp.close()
  }
} finally {
  await stopServer()
}

console.log(failures ? `\n${failures} check(s) failed` : '\npassword reset probe: all checks passed')
process.exit(failures ? 1 : 0)
