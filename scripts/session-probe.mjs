// Sign-ins last: node scripts/session-probe.mjs <port>   (after pnpm build; starts its own server in a temporary directory)
// 5 Dec 2026, prod: people were signed out whenever the browser closed or the phone dropped the app, because the session
// cookie had no expiry (nuxt-auth-utils sets no maxAge, so h3 wrote a browser-session cookie). shared/utils/session.ts.
// 1. Sign-up and log-in answer a cookie with Max-Age 30 days (HttpOnly, Secure, SameSite=Lax, no Domain), also over an old
//    signed-out session cookie.
// 2. A restart with the same NUXT_SESSION_PASSWORD (what a deploy does) keeps the person signed in; another password signs
//    everyone out (so the restart case proves something).
// 3. Idle and upgrade: cookies sealed as the server seals them (h3's own iron-webcrypto, ttl 0 as before and after the fix),
//    dated in the past. Renewed 29 days ago = still signed in, and /api/me (and an SSR page, through loadMe) answers a fresh
//    30-day cookie; renewed an hour ago = signed in, no new cookie; a cookie written before the fix (no renewedAt, its session
//    started 400 days ago, as the old build kept createdAt from the first visit) = still signed in and renewed (review s1r: the
//    first fix signed these out); not renewed for 31 days = signed out, also on a content route. A forged fresh cookie signs in
//    first, so the forgery is the real format and the refused case means something. The same idle cookie with spaces around
//    its name is refused, and h3's session header transport is off (review s1r r2).
// 4. Log-out clears the cookie.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const port = Number(process.argv[2])
if (!port) { console.error('usage: node scripts/session-probe.mjs <port>'); process.exit(2) }
const root = new URL('..', import.meta.url).pathname
const base = `http://localhost:${port}`
const DAY = 86400_000
const MAX_AGE = 30 * DAY
const ok = msg => console.log(`ok - ${msg}`)

// The iron-webcrypto h3 itself seals with (pnpm: nuxt-auth-utils → h3 → iron-webcrypto, each a sibling in its store dir).
const authUtils = realpathSync(join(root, 'node_modules/nuxt-auth-utils'))
const h3Dir = realpathSync(join(authUtils, '..', 'h3'))
const iron = await import(pathToFileURL(createRequire(join(h3Dir, 'dist/index.mjs')).resolve('iron-webcrypto')).href)

const cwd = mkdtempSync(join(tmpdir(), 'session-probe-'))
const P1 = randomBytes(24).toString('hex')
let server
async function start(password) {
  server = spawn(process.execPath, [join(root, '.output/server/index.mjs')], { cwd, stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NUXT_'))), PORT: String(port), HOST: 'localhost', NUXT_SESSION_PASSWORD: password, NUXT_MODEL_MODE: 'mock' } })
  for (let i = 0; i < 300; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return } catch {}
    await delay(100)
  }
  throw new Error('server did not start')
}
async function stop() {
  if (!server || server.exitCode !== null) return
  const done = new Promise(r => server.once('close', r))
  server.kill('SIGTERM')
  await done
}

const sessionCookie = res => res.headers.getSetCookie().find(c => c.startsWith('nuxt-session='))
const value = c => c.split(';')[0]
const attrs = c => Object.fromEntries(c.split(';').slice(1).map(p => p.trim().split('=')).map(([k, v]) => [k.toLowerCase(), v ?? true]))
// How long the browser keeps the cookie: Max-Age wins over Expires (RFC 6265); none of either = a browser-session cookie.
function expiresIn(c) {
  const a = attrs(c)
  if (a['max-age'] !== undefined) return Number(a['max-age']) * 1000
  assert.ok(a.expires, `cookie has no expiry (no Max-Age or Expires): ${c.replace(/=[^;]+/, '=<sealed>')}`)
  return new Date(a.expires).getTime() - Date.now()
}
// ~30 days (cookie dates have one-second precision; allow a minute of slack).
const freshMonth = c => Math.abs(expiresIn(c) - MAX_AGE) < 60_000
async function call(path, cookie, init = {}) {
  return fetch(`${base}${path}`, { ...init, redirect: 'manual', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...init.headers } })
}
const me = async cookie => (await (await call('/api/me', cookie)).json()).user

// A cookie sealed exactly as h3 seals one (useSession: { id, createdAt, data }; no session.maxAge, so ttl 0).
async function forge(password, { createdAt, data }) {
  const sealed = await iron.seal(globalThis.crypto, { id: randomUUID(), createdAt, data }, password, { ...iron.defaults, ttl: 0 })
  return `nuxt-session=${sealed}`
}

try {
  await start(P1)

  // 1. Sign-up: a cookie that outlives the browser.
  const email = `session-${randomBytes(4).toString('hex')}@session-probe.test`
  const password = randomBytes(12).toString('hex')
  const signup = await call('/api/auth/signup', null, { method: 'POST', body: JSON.stringify({ name: 'Session Probe', email, password }) })
  assert.equal(signup.status, 200, await signup.clone().text())
  const c1 = sessionCookie(signup)
  assert.ok(c1, 'sign-up sets the session cookie')
  const a = attrs(c1)
  assert.deepEqual([!!a.httponly, !!a.secure, String(a.samesite).toLowerCase(), a.domain ?? null, a.path], [true, true, 'lax', null, '/'], c1.replace(/=[^;]+/, '=<sealed>'))
  assert.ok(freshMonth(c1), `sign-up cookie expires in ${expiresIn(c1) / DAY} days`)
  const cookie = value(c1)
  const first = await (await call('/api/me', cookie)).json()
  const user = first.user
  const projectId = first.current?.project.id ?? null
  assert.equal(user?.email, email)
  ok('sign-up: HttpOnly, Secure, SameSite=Lax, host-only cookie expiring in 30 days; /api/me signed in')

  // Log-in while the browser still holds a signed-out session cookie from 29 days ago: the sign-in is dated from now.
  const stale = await forge(P1, { createdAt: Date.now() - 29 * DAY, data: {} })
  const login = await call('/api/auth/login', stale, { method: 'POST', body: JSON.stringify({ email, password }) })
  assert.equal(login.status, 200, await login.clone().text())
  const c2 = sessionCookie(login)
  assert.ok(c2 && freshMonth(c2), `log-in cookie expires in ${c2 && expiresIn(c2) / DAY} days`)
  assert.equal((await me(value(c2)))?.id, user.id)
  ok('log-in over a 29-day-old signed-out cookie: a fresh 30-day cookie')

  // 2. A deploy: same password, new process.
  await stop()
  await start(P1)
  assert.equal((await me(cookie))?.id, user.id, 'signed out by a restart with the same session password')
  ok('restart with the same NUXT_SESSION_PASSWORD: still signed in')

  // 3. Idle. The forgery is the real format: a fresh one signs in.
  const sess = (createdAt, renewedAt) => ({ createdAt, data: { user: { id: user.id }, projectId, loggedInAt: new Date(createdAt).toISOString(), ...(renewedAt === undefined ? {} : { renewedAt }) } })
  const now = Date.now()
  assert.equal((await me(await forge(P1, sess(now, now))))?.id, user.id, 'a forged fresh cookie does not sign in: the forgery is wrong')

  const idle29 = await forge(P1, sess(now - 400 * DAY, now - 29 * DAY))
  const r29 = await call('/api/me', idle29)
  assert.equal((await r29.json()).user?.id, user.id, 'signed out after 29 idle days')
  const c29 = sessionCookie(r29)
  assert.ok(c29 && freshMonth(c29), `29 idle days: /api/me renews to 30 days (${c29 ? expiresIn(c29) / DAY : 'no cookie'})`)
  assert.equal((await me(value(c29)))?.id, user.id)
  ok('29 days idle: still signed in, and the visit renews the cookie to 30 days from now')

  const page = await call('/settings', idle29, { headers: { accept: 'text/html' } })
  const cp = sessionCookie(page)
  assert.ok(cp && freshMonth(cp), `an SSR page passes the renewed cookie on (status ${page.status}, ${cp ? expiresIn(cp) / DAY : 'no cookie'})`)
  ok('an SSR page load passes the renewed cookie on to the browser (loadMe)')

  const recent = await call('/api/me', await forge(P1, sess(now - 3 * DAY, now - 3600_000)))
  assert.equal((await recent.json()).user?.id, user.id)
  assert.equal(sessionCookie(recent), undefined, 'renewed an hour ago: no new cookie expected')
  ok('renewed an hour ago: signed in, no cookie rewritten')

  // Before the fix: no renewedAt, and createdAt from the browser's first visit (the old build kept it across sign-ins).
  const legacyCookie = await forge(P1, sess(now - 400 * DAY, undefined))
  const legacy = await call('/api/me', legacyCookie)
  assert.equal((await legacy.json()).user?.id, user.id, 'a session from before the fix whose first visit was 400 days ago was signed out (review s1r)')
  const cl = sessionCookie(legacy)
  assert.ok(cl && freshMonth(cl), 'a cookie from before the fix (no renewedAt) gets a 30-day expiry on the first page load')
  assert.equal((await me(value(cl)))?.id, user.id)
  ok('a cookie written before the fix (session started 400 days ago) stays signed in and gets a 30-day expiry on the next page load')
  const legacyLogin = await call('/api/auth/login', legacyCookie, { method: 'POST', body: JSON.stringify({ email, password }) })
  const cll = sessionCookie(legacyLogin)
  assert.ok(legacyLogin.status === 200 && cll && freshMonth(cll) && (await me(value(cll)))?.id === user.id, 'log-in over a pre-fix cookie')
  ok('log-in over a pre-fix 400-day-old session: signed in, 30-day cookie')

  const idle31 = await forge(P1, sess(now - 31 * DAY, now - 31 * DAY))
  const r31 = await call('/api/me', idle31)
  assert.equal((await r31.json()).user, null, '31 idle days should sign out')
  assert.ok(sessionCookie(r31), 'signing out an idle session clears its cookie')
  assert.equal((await call('/api/stats', idle31)).status, 401, 'a content route refuses a session idle for 31 days')
  ok('31 days without a renewal: signed out on /api/me and on a content route, cookie cleared')
  const spaced = idle31.replace('nuxt-session=', 'nuxt-session = ')
  assert.equal((await (await call('/api/me', `theme=dark; ${spaced}`)).json()).user, null, 'an idle cookie written with spaces around its name must be refused too')
  const fresh = await forge(P1, sess(now, now))
  const viaHeader = await call('/api/me', null, { headers: { 'x-nuxt-session-session': fresh.slice('nuxt-session='.length) } })
  assert.equal((await viaHeader.json()).user, null, 'a session sent in the x-nuxt-session-session header must be ignored (sessionHeader: false)')
  ok('the idle check holds for a cookie name with spaces; a sealed session in the h3 session header is ignored (review s1r r2)')

  // Another password (not what a deploy does): everyone is signed out, so the restart case above proves something.
  await stop()
  await start(randomBytes(24).toString('hex'))
  assert.equal(await me(cookie), null)
  ok('restart with a different session password: signed out')
  await stop()
  await start(P1)

  // 4. Log-out.
  const out = await call('/api/_auth/session', cookie, { method: 'DELETE' })
  const cleared = sessionCookie(out)
  assert.ok(cleared, 'log-out answers a session cookie')
  assert.equal(await me(value(cleared)), null)
  ok('log-out clears the session')
} finally {
  await stop()
  rmSync(cwd, { recursive: true, force: true })
}
