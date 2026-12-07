// Admin invites probe (card c133): an operator invites an e-mail as a new user through the ops API and MCP while sign-up is closed.
//   NUXT_ADMIN_TOKENS=probe=<t1>,other=<t2> ADMIN_API_TOKEN=<t3> node scripts/admin-invite-probe.mjs <url> <server cwd> [<server log>]
// The server runs with the same NUXT_ADMIN_TOKENS and ADMIN_API_TOKEN, NUXT_SIGNUP_OPEN=false, mail mode log (mails land in
// <server cwd>/.data/mail/) and lists the user id of site-admin@admin-invite-probe.test in NUXT_SITE_ADMINS (signed up while the
// server was still open; scripts/check-all.mjs does that). The site admin raises plan.free.seats after the SEAT_LIMIT check and
// resets it at the end.
// Checks, over REST (/api/ops/**) and MCP (/ops/mcp):
// 1. Tokens: none / wrong 401; a live project token (sb_…) 403 NOT_ADMIN; each named token and the shared one 200; MCP tools and
//    their annotations (read-only only where true).
// 2. Sign-up stays closed (403 SIGNUP_CLOSED); invite with a new studio → mail with the link → GET join → POST join → signed in as
//    owner of the new studio, e-mail confirmed; invite into an existing studio as editor (seat limit first, 409 SEAT_LIMIT) → joins
//    with role editor, lands in the studio's project.
// 3. Links: used again 410 INVITE_USED; expired (expires_at moved back in <server cwd>/.data/storybible.db) 410 INVITE_EXPIRED;
//    revoked 410 INVITE_REVOKED; resend kills the old link and the new one works; 3 mails an hour per address (409 TOO_MANY_MAILS);
//    two joins at once on one link: exactly one account.
// 4. Refusals: EMAIL_TAKEN, INVITE_PENDING, unknown studio 404, a guest's studio 400 BAD_STUDIO, bad input 400.
// 5. list_users (accounts and invites with status and studios, no guests); disable: log-in refused after the right password, an
//    existing session's /api/me signed out and a guarded route 401, the user's sb_ token refused; enable restores log-in.
// 6. admin_audit rows carry probe / other / admin token / the joiner as actor with the right via; no admin token or join link in any
//    response, nor in the server log when its path is given; a failure inside the join (a trigger in the database) is a 500 without
//    the token, logged without it.
// 7. Secret-link pages (/join, /invite, /verify-email) and the join API: no-store, X-Robots-Tag noindex, Referrer-Policy no-referrer;
//    rendered with Host canontracker.com, /login loads analytics (with the filter) but no secret-link page does.
import { readdirSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const cwd = process.argv[3] ?? ''
const serverLog = process.argv[4] ?? null
const named = Object.fromEntries(String(process.env.NUXT_ADMIN_TOKENS ?? '').split(/[,\n]+/).map(e => e.trim()).filter(Boolean).map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]))
const T = { probe: named.probe ?? '', other: named.other ?? '', shared: process.env.ADMIN_API_TOKEN ?? '' }
if (!base || !cwd || Object.values(T).some(t => t.length < 32))
  throw new Error('Usage: NUXT_ADMIN_TOKENS=probe=<32+>,other=<32+> ADMIN_API_TOKEN=<32+> node scripts/admin-invite-probe.mjs <url> <server cwd> [<server log>]')
const ADMIN = 'site-admin@admin-invite-probe.test'
const PASSWORD = 'correct horse battery staple'
const run = Date.now().toString(36)
const domain = 'admin-invite-probe.test'
const addr = what => `${what}-${run}@${domain}`
const net = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
let host = 1
const freshIp = () => `${net}.${host++}`

let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== '' ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)})` : ''}`)
}
const seen = [] // every response (headers and body), to look for tokens and links
const parse = (text) => { try { return JSON.parse(text) } catch { return text } }
async function ops(path, { method = 'GET', auth = T.probe, body } = {}) {
  const res = await fetch(base + path, { method, headers: { 'x-forwarded-for': freshIp(), ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  seen.push(`${[...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${text}`)
  return { status: res.status, data: parse(text), text }
}
// A browser: its own cookie jar.
function web() {
  let cookie = ''
  const call = async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', 'x-forwarded-for': freshIp(), cookie }, body: body === undefined ? undefined : JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    seen.push(text)
    return { status: res.status, data: parse(text) }
  }
  call.cookie = () => cookie
  call.setCookie = (c) => { cookie = c }
  return call
}
async function mcp(token) {
  const client = new Client({ name: 'admin-invite-probe', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/ops/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': freshIp() } } }))
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args })
    const text = r.content?.[0]?.text ?? ''
    seen.push(text)
    return { error: r.isError === true, data: parse(text) }
  }
  call.client = client
  return call
}
const mailDir = join(cwd, '.data', 'mail')
const invitesTo = to => {
  try {
    return readdirSync(mailDir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(readFileSync(join(mailDir, f), 'utf8'))).filter(m => m.to === to && m.purpose === 'admin-invite')
  } catch { return [] }
}
const tokenOf = m => /\/join\/([A-Za-z0-9_-]+)$/.exec(m?.link ?? '')?.[1] ?? ''
const linkTokens = new Set()
const lastToken = (to) => { const t = tokenOf(invitesTo(to).at(-1)); if (t) linkTokens.add(t); return t }
const db = () => new DatabaseSync(join(cwd, '.data', 'storybible.db'), { timeout: 5000 })
// A page as the browser gets it, with any Host header (node:http lets us send canontracker.com to a local server).
const page = (path, hostHeader) => new Promise((resolve, reject) => {
  const u = new URL(base + path)
  const req = request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: hostHeader ? { host: hostHeader } : {} }, (res) => {
    let body = ''
    res.setEncoding('utf8')
    res.on('data', c => { body += c })
    // The /join/<token> page itself holds its own URL (route and payload): that is the link holder's own page, not an echo.
    res.on('end', () => { if (!u.pathname.startsWith('/join/')) seen.push(body); resolve({ status: res.statusCode, headers: res.headers, body }) })
  })
  req.on('error', reject)
  req.end()
})
const secretHeaders = h => h['cache-control'] === 'no-store' && h['x-robots-tag'] === 'noindex' && h['referrer-policy'] === 'no-referrer'

// ---------- 1. Tokens ----------
for (const [label, auth] of [['no token', ''], ['a wrong token', 'w'.repeat(48)]]) {
  const r = await ops('/api/ops/users', { auth })
  check(`${label}: GET /api/ops/users 401`, r.status === 401, r.status)
}
for (const [label, auth] of [['named token "probe"', T.probe], ['named token "other"', T.other], ['shared ADMIN_API_TOKEN', T.shared]]) {
  const r = await ops('/api/ops/users?limit=1', { auth })
  const w = await ops('/api/ops/waitlist/count', { auth })
  check(`${label}: users 200 and the waitlist too`, r.status === 200 && Array.isArray(r.data.users) && w.status === 200, [r.status, w.status])
}
const wrongMcp = await fetch(`${base}/ops/mcp`, { method: 'POST', headers: { authorization: 'Bearer nope', 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-forwarded-for': freshIp() }, body: '{}' })
check('a wrong token: POST /ops/mcp 401', wrongMcp.status === 401, wrongMcp.status)

const mProbe = await mcp(T.probe)
const mOther = await mcp(T.other)
const mShared = await mcp(T.shared)
const tools = (await mOther.client.listTools()).tools
const byName = Object.fromEntries(tools.map(t => [t.name, t]))
const expected = ['admin_audit', 'disable_user', 'enable_user', 'invite_user', 'list_studio_plans', 'list_users', 'rerun_review', 'rerun_status', 'resend_invite', 'revoke_invite', 'set_studio_plan', 'waitlist_count', 'waitlist_export_csv', 'waitlist_list']
check('tools/list: the waitlist tools, the 7 user tools, the 2 review re-run tools (c139) and the 2 plan tools (c154, scripts/plan-grant-probe.mjs)', tools.map(t => t.name).sort().join() === expected.join(), tools.map(t => t.name))
const ro = ['admin_audit', 'list_studio_plans', 'list_users', 'rerun_status', 'waitlist_count', 'waitlist_export_csv', 'waitlist_list']
check('read-only exactly for list_users, admin_audit, rerun_status, list_studio_plans and the waitlist tools', tools.every(t => (t.annotations?.readOnlyHint === true) === ro.includes(t.name)), tools.map(t => [t.name, t.annotations?.readOnlyHint]))
check('destructive: resend_invite, revoke_invite, disable_user; not invite_user or enable_user', ['resend_invite', 'revoke_invite', 'disable_user'].every(n => byName[n]?.annotations?.destructiveHint === true) && ['invite_user', 'enable_user'].every(n => byName[n]?.annotations?.destructiveHint === false))
check('descriptions carry an example', ['invite_user', 'list_users', 'resend_invite', 'revoke_invite', 'disable_user', 'enable_user', 'admin_audit'].every(n => /Example/.test(byName[n]?.description ?? '')))
check('server instructions mention invites', /invite_user/.test(mOther.client.getInstructions() ?? ''))

// ---------- 2. Sign-up closed; invite with a new studio over REST ----------
const outsider = web()
const closed = await outsider('/api/auth/signup', { method: 'POST', body: { name: 'Nope', email: addr('nope'), password: PASSWORD } })
check('sign-up without an invite: 403 SIGNUP_CLOSED', closed.status === 403 && closed.data.statusMessage === 'SIGNUP_CLOSED', [closed.status, closed.data.statusMessage])

const ownerEmail = addr('owner')
const studioName = `Probe Studio ${run}`
const inv1 = await ops('/api/ops/invites', { method: 'POST', body: { email: ` ${ownerEmail.toUpperCase()} `, name: 'Olive Owner', studio: { new: studioName } } })
check('REST invite (new studio): 200, owner, mail sent, expires in 7 days', inv1.status === 200 && inv1.data.email === ownerEmail && inv1.data.role === 'owner' && inv1.data.studio?.new === true && inv1.data.studio?.name === studioName && inv1.data.mail === 'sent'
  && Math.abs(Date.parse(inv1.data.expires_at) - Date.now() - 7 * 864e5) < 60_000, inv1.data)
check('…the answer has no token or link', !/join|token/i.test(JSON.stringify(Object.keys(inv1.data))) && !inv1.text.includes('/join/'), inv1.text.slice(0, 200))
const ownerMail = invitesTo(ownerEmail).at(-1)
const ownerToken = lastToken(ownerEmail)
check('mail written: subject, the link, greeting, inviter "Probe", new studio, Set your password', ownerMail && ownerMail.subject === 'Probe invited you to CanonTracker' && /^http:\/\/localhost:\d+\/join\/[A-Za-z0-9_-]{40,}$/.test(ownerMail.link)
  && /Hi Olive,/.test(ownerMail.text) && /Probe invited you/.test(ownerMail.text) && ownerMail.text.includes(studioName) && /Set your password/.test(ownerMail.html) && ownerMail.html.includes(ownerMail.link), ownerMail?.text?.slice(0, 300))

const jInfo = await outsider(`/api/auth/join/${ownerToken}`)
check('GET join: 200 with email, name, studio, owner, inviter, valid', jInfo.status === 200 && jInfo.data.email === ownerEmail && jInfo.data.name === 'Olive Owner' && jInfo.data.studio === studioName && jInfo.data.new_studio === true && jInfo.data.role === 'owner' && jInfo.data.inviter === 'Probe' && jInfo.data.status === 'valid', jInfo.data)
check('GET join twice: still 200 (never consumes)', (await outsider(`/api/auth/join/${ownerToken}`)).status === 200)
// Secret-link protections, like /share/**: no-store, noindex (header and meta), no-referrer; no analytics even on the production host.
const joinPage = await page(`/join/${ownerToken}`)
check('/join/<token> page: no-store, X-Robots-Tag noindex, Referrer-Policy no-referrer, robots and referrer meta', joinPage.status === 200 && secretHeaders(joinPage.headers)
  && /<meta name="robots" content="noindex"/.test(joinPage.body) && /<meta name="referrer" content="no-referrer"/.test(joinPage.body), [joinPage.status, joinPage.headers['cache-control'], joinPage.headers['x-robots-tag'], joinPage.headers['referrer-policy']])
const joinApi = await page(`/api/auth/join/${ownerToken}`)
const joinApiGone = await page(`/api/auth/join/${'x'.repeat(43)}`)
check('/api/auth/join/<token>: the same three headers, on 200 and on an error', secretHeaders(joinApi.headers) && joinApiGone.status === 404 && secretHeaders(joinApiGone.headers), [joinApi.headers['cache-control'], joinApiGone.headers['cache-control']])
for (const path of [`/invite/probe-${run}`, `/verify-email?token=probe-${run}`]) {
  const r = await page(path)
  check(`${path.split(/[/?]/)[1]} page: the same three headers`, secretHeaders(r.headers), [r.headers['cache-control'], r.headers['x-robots-tag'], r.headers['referrer-policy']])
}
const prodLogin = await page('/login', 'canontracker.com')
// The tracker itself is injected by app/plugins/analytics.client.ts after the page's load event (c151), never in the HTML; the
// server decides where analytics may run by emitting the inline filter (scripts/analytics-load-probe.mjs drives the browser side).
check('with Host canontracker.com /login carries the analytics filter and no tracker tag in its HTML (so the host check passes locally)', /window\.ctAnalyticsFilter=/.test(prodLogin.body) && !/t\.tektik\.tr/.test(prodLogin.body), prodLogin.status)
for (const path of [`/join/${ownerToken}`, `/invite/probe-${run}`, `/verify-email?token=probe-${run}`, `/share/probe-${run}`]) {
  const r = await page(path, 'canontracker.com')
  check(`with Host canontracker.com ${path.split(/[/?]/)[1]} has no analytics (no filter, so the client never adds the tracker)`, !/t\.tektik\.tr/.test(r.body) && !/ctAnalyticsFilter/.test(r.body) && r.body.length > 500, [r.status, r.body.length])
}

const unknown = await outsider(`/api/auth/join/${'x'.repeat(43)}`)
check('an unknown link: 404', unknown.status === 404, unknown.status)
const owner = web()
const weak = await owner(`/api/auth/join/${ownerToken}`, { method: 'POST', body: { name: 'Olive', password: 'short' } })
check('a short password: 400 WEAK_PASSWORD, link still open', weak.status === 400 && weak.data.statusMessage === 'WEAK_PASSWORD' && (await outsider(`/api/auth/join/${ownerToken}`)).status === 200, weak.status)
const joined = await owner(`/api/auth/join/${ownerToken}`, { method: 'POST', body: { name: 'Olive Owner', password: PASSWORD } })
check('POST join: 200, a new studio, no project yet', joined.status === 200 && joined.data.email === ownerEmail && /^std_/.test(joined.data.studio_id) && joined.data.project_id === null && joined.data.role === 'owner', joined.data)
const ownerMe = (await owner('/api/me')).data
check('signed in: /api/me shows the new studio as owner, e-mail confirmed, no project (onboarding)', ownerMe.user?.email === ownerEmail && ownerMe.user?.email_verified === true && ownerMe.studios?.length === 1 && ownerMe.studios[0].name === studioName && ownerMe.studios[0].role === 'owner' && ownerMe.current === null, ownerMe.user && { s: ownerMe.studios, c: ownerMe.current })
const studioId = joined.data.studio_id
{
  const d = db()
  const u = d.prepare('select last_seen_release, email_verified_at, disabled_at from users where email = ?').get(ownerEmail)
  d.close()
  check('the account row: last_seen_release set, verified, not disabled', !!u?.last_seen_release && !!u?.email_verified_at && u?.disabled_at === null, u)
}
const again = await outsider(`/api/auth/join/${ownerToken}`, { method: 'POST', body: { name: 'Twice', password: PASSWORD } })
const againGet = await outsider(`/api/auth/join/${ownerToken}`)
check('the used link again: 410 INVITE_USED (POST and GET)', again.status === 410 && again.data.statusMessage === 'INVITE_USED' && againGet.status === 410 && againGet.data.statusMessage === 'INVITE_USED', [again.status, againGet.status])
check('the 410 says to ask for a new link', /ask the person who invited you for a new link/i.test(againGet.data.message ?? ''), againGet.data.message)
const login = await web()('/api/auth/login', { method: 'POST', body: { email: ownerEmail, password: PASSWORD } })
check('the new owner can log in', login.status === 200, login.status)

// The owner's project and API token (for the 403 and the studio's landing project).
const project = await owner('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Probe project', studio_id: studioId, medium: 'game' } })
const ownerToken_ = await owner('/api/agent-tokens', { method: 'POST', body: { name: 'probe agent' } })
check('owner makes a project and an sb_ token', project.status === 200 && /^sb_/.test(ownerToken_.data.secret ?? ''), [project.status, ownerToken_.status])
const sb = ownerToken_.data.secret
const asProject = await ops('/api/ops/users', { auth: sb })
check('a live project token on the ops API: 403 NOT_ADMIN', asProject.status === 403 && asProject.data.statusMessage === 'NOT_ADMIN' && /project token/.test(asProject.data.message), [asProject.status, asProject.data.statusMessage])
const asProjectMcp = await fetch(`${base}/ops/mcp`, { method: 'POST', headers: { authorization: `Bearer ${sb}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-forwarded-for': freshIp() }, body: '{}' })
check('…and on /ops/mcp: 403', asProjectMcp.status === 403, asProjectMcp.status)

// ---------- Invite into the existing studio over MCP ----------
const editorEmail = addr('editor')
const noSeat = await mOther('invite_user', { email: editorEmail, name: 'Eddie Editor', studio: { id: studioId }, role: 'editor' })
check('MCP invite into a Free studio with its one seat taken: SEAT_LIMIT', noSeat.error && noSeat.data.error?.code === 'SEAT_LIMIT', noSeat.data)
const admin = web()
const adminIn = await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } })
const seats = await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.free.seats', value: 50 } })
if (adminIn.status !== 200 || seats.status !== 200) console.log(`(the server must list the id of ${ADMIN} in NUXT_SITE_ADMINS; see scripts/check-all.mjs)`)
check('site admin raises plan.free.seats for the rest of the probe', adminIn.status === 200 && seats.status === 200, [adminIn.status, seats.status])
const inv2 = await mOther('invite_user', { email: editorEmail, name: 'Eddie Editor', studio: { id: studioId }, role: 'editor' })
check('MCP invite (existing studio, editor): ok, mail sent', !inv2.error && inv2.data.role === 'editor' && inv2.data.studio?.id === studioId && inv2.data.studio?.name === studioName && inv2.data.mail === 'sent', inv2.data)
const pending = await ops('/api/ops/invites', { method: 'POST', auth: T.shared, body: { email: editorEmail, studio: { id: studioId } } })
check('the same address again: 409 INVITE_PENDING', pending.status === 409 && pending.data.statusMessage === 'INVITE_PENDING', [pending.status, pending.data.statusMessage])
const taken = await mOther('invite_user', { email: ownerEmail, studio: { new: 'Other' } })
check('an address with an account: EMAIL_TAKEN (MCP)', taken.error && taken.data.error?.code === 'EMAIL_TAKEN', taken.data)
const takenRest = await ops('/api/ops/invites', { method: 'POST', body: { email: ADMIN, studio: { new: 'Other' } } })
check('…and over REST: 409 EMAIL_TAKEN', takenRest.status === 409 && takenRest.data.statusMessage === 'EMAIL_TAKEN', takenRest.status)
const editorMail = invitesTo(editorEmail).at(-1)
check('named token: the subject is "<Inviter> invited you to CanonTracker"; the new-studio text says "Your new studio, <name>, is ready." and no "as its owner"', /Your new studio, .+, is ready\./.test(ownerMail?.text ?? '') && ownerMail.text.includes(`Your new studio, ${studioName}, is ready.`) && !/as its owner|Your role/.test(ownerMail.text) && ownerMail.html.includes(`Your new studio, ${studioName}, is ready.`) && !/as its owner/.test(ownerMail.html), ownerMail?.text?.slice(0, 300))
check('editor mail: Other invited you to join the studio, role editor', /Other invited you to join/.test(editorMail?.text ?? '') && editorMail.text.includes(studioName) && /Your role: editor/.test(editorMail.text), editorMail?.text?.slice(0, 200))
const editor = web()
const ej = await editor(`/api/auth/join/${lastToken(editorEmail)}`, { method: 'POST', body: { name: 'Eddie Editor', password: PASSWORD } })
const editorMe = (await editor('/api/me')).data
check('editor joins: /api/me shows the studio with role editor, the studio’s project open, e-mail confirmed', ej.status === 200 && ej.data.project_id === project.data.id && editorMe.studios?.some(s => s.id === studioId && s.role === 'editor')
  && editorMe.current?.project?.id === project.data.id && editorMe.current?.role === 'editor' && editorMe.user?.email_verified === true, { j: ej.data, s: editorMe.studios, c: editorMe.current?.role })
const editorSb = await editor('/api/agent-tokens', { method: 'POST', body: { name: 'editor agent' } })
check('the editor makes an sb_ token', /^sb_/.test(editorSb.data.secret ?? ''), editorSb.status)

// ---------- 3. Expired, resend, revoked, mail cap, race ----------
const expEmail = addr('expired')
const inv3 = await ops('/api/ops/invites', { method: 'POST', auth: T.shared, body: { email: expEmail, studio: { new: `Late ${run}` } } })
const expToken = lastToken(expEmail)
check('shared-token invite: mail from "The CanonTracker team", subject "You’re invited to CanonTracker"', inv3.status === 200 && /The CanonTracker team invited you/.test(invitesTo(expEmail).at(-1)?.text ?? '') && invitesTo(expEmail).at(-1)?.subject === 'You’re invited to CanonTracker', [inv3.status, invitesTo(expEmail).at(-1)?.subject])
{
  const d = db()
  d.prepare('update user_invites set expires_at = ? where email = ?').run(new Date(Date.now() - 60_000).toISOString(), expEmail)
  d.close()
}
const expGet = await outsider(`/api/auth/join/${expToken}`)
const expPost = await outsider(`/api/auth/join/${expToken}`, { method: 'POST', body: { name: 'Late', password: PASSWORD } })
check('an expired link: 410 INVITE_EXPIRED (GET and POST), no account', expGet.status === 410 && expGet.data.statusMessage === 'INVITE_EXPIRED' && expPost.status === 410 && expPost.data.statusMessage === 'INVITE_EXPIRED', [expGet.status, expPost.status])
const listed = await ops(`/api/ops/users?q=${run}`)
const byEmail = Object.fromEntries((listed.data.users ?? []).map(u => [u.email, u]))
check('list_users (REST): owner active (owner of the studio), editor active, expired invite invite_expired', listed.status === 200 && byEmail[ownerEmail]?.status === 'active' && byEmail[ownerEmail].studios.some(s => s.id === studioId && s.role === 'owner')
  && byEmail[editorEmail]?.status === 'active' && byEmail[expEmail]?.status === 'invite_expired' && byEmail[expEmail].studios[0]?.new === true, listed.data.users?.map(u => [u.email, u.status]))
check('list_users: newest first', (listed.data.users ?? []).every((u, i, a) => i === 0 || a[i - 1].created_at >= u.created_at))
const res1 = await mProbe('resend_invite', { email: expEmail })
const expNew = lastToken(expEmail)
check('MCP resend of the expired invite: ok, a new link, 7 more days', !res1.error && res1.data.mail === 'sent' && expNew && expNew !== expToken && Date.parse(res1.data.expires_at) > Date.now() + 6 * 864e5, res1.data)
const oldAfter = await outsider(`/api/auth/join/${expToken}`)
check('…the old link is dead (404)', oldAfter.status === 404, oldAfter.status)
const late = web()
const lateJoin = await late(`/api/auth/join/${expNew}`, { method: 'POST', body: { name: 'Lou Late', password: PASSWORD } })
check('…the new link works: owner of the new studio', lateJoin.status === 200 && lateJoin.data.role === 'owner', lateJoin.data)

const rsEmail = addr('resend')
await ops('/api/ops/invites', { method: 'POST', body: { email: rsEmail, studio: { id: studioId }, role: 'viewer' } })
const rsOld = lastToken(rsEmail)
const rs = await ops('/api/ops/invites/resend', { method: 'POST', auth: T.other, body: { email: rsEmail } })
const rsNew = lastToken(rsEmail)
check('REST resend of an open invite: old link 404, new link 200 (viewer)', rs.status === 200 && (await outsider(`/api/auth/join/${rsOld}`)).status === 404 && (await outsider(`/api/auth/join/${rsNew}`)).data?.role === 'viewer', rs.status)
const rs3 = await ops('/api/ops/invites/resend', { method: 'POST', body: { email: rsEmail } })
const rs4 = await ops('/api/ops/invites/resend', { method: 'POST', body: { email: rsEmail } })
check('3 mails an hour per address: the 4th is 409 TOO_MANY_MAILS', rs3.status === 200 && rs4.status === 409 && rs4.data.statusMessage === 'TOO_MANY_MAILS', [rs3.status, rs4.status])
const rsNone = await ops('/api/ops/invites/resend', { method: 'POST', body: { email: addr('nobody') } })
check('resend with no invite: 404', rsNone.status === 404, rsNone.status)

const revEmail = addr('revoked')
await ops('/api/ops/invites', { method: 'POST', body: { email: revEmail, studio: { new: `Gone ${run}` } } })
const revToken = lastToken(revEmail)
const rv = await ops('/api/ops/invites/revoke', { method: 'POST', auth: T.other, body: { email: revEmail } })
const revGet = await outsider(`/api/auth/join/${revToken}`)
const revPost = await outsider(`/api/auth/join/${revToken}`, { method: 'POST', body: { name: 'Rev', password: PASSWORD } })
check('REST revoke: the link 410 INVITE_REVOKED (GET and POST)', rv.status === 200 && rv.data.revoked === 1 && revGet.status === 410 && revGet.data.statusMessage === 'INVITE_REVOKED' && revPost.status === 410, [rv.status, revGet.status, revPost.status])
const rvAgain = await ops('/api/ops/invites/revoke', { method: 'POST', body: { email: revEmail } })
const rvResend = await ops('/api/ops/invites/resend', { method: 'POST', body: { email: revEmail } })
check('revoke again 404; a revoked invite can’t be resent (404)', rvAgain.status === 404 && rvResend.status === 404, [rvAgain.status, rvResend.status])
const rev2Email = addr('revoked-mcp')
const i5 = await mShared('invite_user', { email: rev2Email, studio: { new: `Gone2 ${run}` } })
const rev2Token = lastToken(rev2Email)
const rv2 = await mShared('revoke_invite', { email: rev2Email })
check('MCP revoke: the link 410', !i5.error && !rv2.error && (await outsider(`/api/auth/join/${rev2Token}`)).status === 410, rv2.data)
const reinvite = await mShared('invite_user', { email: rev2Email, studio: { new: `Gone2 ${run}` } })
check('after a revoke the address can be invited again', !reinvite.error, reinvite.data)

const raceEmail = addr('race')
await ops('/api/ops/invites', { method: 'POST', body: { email: raceEmail, studio: { new: `Race ${run}` } } })
const raceToken = lastToken(raceEmail)
const race = await Promise.all([1, 2, 3].map(i => web()(`/api/auth/join/${raceToken}`, { method: 'POST', body: { name: `Racer ${i}`, password: PASSWORD } })))
{
  const d = db()
  const n = d.prepare('select count(*) n from users where email = ?').get(raceEmail).n
  d.close()
  check('three joins at once on one link: exactly one 200, one account', race.filter(r => r.status === 200).length === 1 && race.filter(r => r.status === 410 || r.status === 409).length === 2 && n === 1, race.map(r => r.status))
}

// A failure inside the join (a trigger in the probe's own database makes the user insert fail): a 500 that names no token, in the
// body or the server log, and the link still unused afterwards.
const failEmail = addr('fails')
await ops('/api/ops/invites', { method: 'POST', body: { email: failEmail, studio: { new: `Fails ${run}` } } })
const failToken = lastToken(failEmail)
{
  const d = db()
  d.exec(`create trigger probe_join_fails before insert on users when new.email = '${failEmail}' begin select raise(abort, 'probe: induced failure'); end`)
  d.close()
}
const failed = await page(`/api/auth/join/${failToken}`) // GET still fine
const failRes = await fetch(`${base}/api/auth/join/${failToken}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': freshIp() }, body: JSON.stringify({ name: 'Fay Fails', password: PASSWORD }) })
const failText = await failRes.text()
seen.push(failText)
{
  const d = db()
  d.exec('drop trigger probe_join_fails')
  d.close()
}
check('a failure inside the join: 500 JOIN_FAILED, generic message, no token or URL in the body, no-store', failed.status === 200 && failRes.status === 500 && JSON.parse(failText).statusMessage === 'JOIN_FAILED'
  && !failText.includes(failToken) && !/\/join\//.test(failText) && !/induced/.test(failText) && failRes.headers.get('cache-control') === 'no-store', [failRes.status, failText.slice(0, 200)])
const afterFail = await web()(`/api/auth/join/${failToken}`, { method: 'POST', body: { name: 'Fay Fails', password: PASSWORD } })
check('…the link was not used up: the next try joins', afterFail.status === 200, afterFail.status)

// ---------- 4. Refusals ----------
const guest = web()
await guest('/api/auth/guest', { method: 'POST' })
const guestStudio = (await guest('/api/me')).data.studios?.[0]?.id
const badStudio = await ops('/api/ops/invites', { method: 'POST', body: { email: addr('g'), studio: { id: guestStudio } } })
check('a guest’s Demo studio: 400 BAD_STUDIO', !!guestStudio && badStudio.status === 400 && badStudio.data.statusMessage === 'BAD_STUDIO', [guestStudio, badStudio.status])
for (const [label, body, status] of [
  ['an unknown studio', { email: addr('u'), studio: { id: 'std_0000000000000000' } }, 404],
  ['no studio', { email: addr('u') }, 400],
  ['both id and new', { email: addr('u'), studio: { id: studioId, new: 'X' } }, 400],
  ['a bad role', { email: addr('u'), studio: { id: studioId }, role: 'boss' }, 400],
  ['a bad e-mail', { email: 'not-an-email', studio: { new: 'X' } }, 400],
]) {
  const r = await ops('/api/ops/invites', { method: 'POST', body })
  check(`${label}: ${status}`, r.status === status, [r.status, r.data.statusMessage])
}
const mBad = await mProbe('invite_user', { email: addr('u'), studio: { id: 'std_0000000000000000' } })
check('MCP: an unknown studio is an error result NOT_FOUND', mBad.error && mBad.data.error?.code === 'NOT_FOUND', mBad.data)
const all = await mProbe('list_users', { limit: 200 })
check('MCP list_users: no guests or template users', !all.error && all.data.users.length > 0 && all.data.users.every(u => !u.email.endsWith('.invalid')), all.data.users?.length)
const page1 = await mProbe('list_users', { q: run, limit: 2 })
const page2 = await mProbe('list_users', { q: run, limit: 2, cursor: page1.data.next_cursor })
check('MCP list_users pages with a cursor', page1.data.users.length === 2 && !!page1.data.next_cursor && page2.data.users.length >= 1 && !page2.data.users.some(u => page1.data.users.some(p => p.email === u.email)), [page1.data.users?.length, page2.data.users?.length])

// ---------- 5. Disable / enable ----------
const editorCookie = editor.cookie()
const dis = await ops('/api/ops/users/disable', { method: 'POST', body: { email: editorEmail } })
check('REST disable: 200 disabled', dis.status === 200 && dis.data.status === 'disabled', dis.data)
const meAfter = (await editor('/api/me')).data
check('…the existing session: /api/me signed out', meAfter.user === null, meAfter.user)
editor.setCookie(editorCookie) // the old cookie again, even though /api/me cleared it
const guarded = await editor('/api/stats')
check('…a guarded route with the old session: 401', guarded.status === 401, [guarded.status, guarded.data.statusMessage])
const disLogin = await web()('/api/auth/login', { method: 'POST', body: { email: editorEmail, password: PASSWORD } })
const disWrong = await web()('/api/auth/login', { method: 'POST', body: { email: editorEmail, password: 'wrong password!' } })
check('…log-in with the right password: refused, "This account is disabled. Contact CanonTracker."', disLogin.status === 403 && disLogin.data.message === 'This account is disabled. Contact CanonTracker.', [disLogin.status, disLogin.data.message])
check('…with a wrong password: the usual 401 (reveals nothing)', disWrong.status === 401 && disWrong.data.statusMessage === 'BAD_CREDENTIALS', disWrong.status)
const disMcp = await fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${editorSb.data.secret}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'p', version: '1' } } }) })
check('…the user’s sb_ token on /mcp: 401', disMcp.status === 401, disMcp.status)
const ownerMcp = await fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${sb}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'p', version: '1' } } }) })
check('…another user’s token still works', ownerMcp.status === 200, ownerMcp.status)
const en = await mShared('enable_user', { email: editorEmail })
const enLogin = await web()('/api/auth/login', { method: 'POST', body: { email: editorEmail, password: PASSWORD } })
check('MCP enable: log-in works again', !en.error && en.data.status === 'active' && enLogin.status === 200, [en.data, enLogin.status])
const dis2 = await mProbe('disable_user', { email: ownerEmail })
const en2 = await ops('/api/ops/users/enable', { method: 'POST', auth: T.other, body: { email: ownerEmail } })
check('MCP disable + REST enable', !dis2.error && dis2.data.status === 'disabled' && en2.status === 200 && en2.data.status === 'active', [dis2.data, en2.status])
const disNone = await ops('/api/ops/users/disable', { method: 'POST', body: { email: addr('nobody') } })
const disGuest = await ops('/api/ops/users/disable', { method: 'POST', body: { email: (await guest('/api/me')).data.user?.email ?? 'x@y.invalid' } })
check('disable an unknown address or a guest: 404', disNone.status === 404 && disGuest.status === 404, [disNone.status, disGuest.status])

// ---------- 6. Audit ----------
const audit = await ops(`/api/ops/audit?limit=200`)
const rows = (audit.data.entries ?? []).filter(e => (e.target_email ?? '').endsWith(`${run}@${domain}`))
const has = (action, actor, via, email) => rows.some(e => e.action === action && e.actor === actor && e.via === via && (!email || e.target_email === email))
check('audit: invite.created by probe via api (mail sent)', rows.some(e => e.action === 'invite.created' && e.actor === 'probe' && e.via === 'api' && e.target_email === ownerEmail && e.detail.mail === 'sent' && e.detail.new_studio === true))
check('audit: invite.created by other via mcp, by admin token via api and via mcp', has('invite.created', 'other', 'mcp', editorEmail) && has('invite.created', 'admin token', 'api', expEmail) && has('invite.created', 'admin token', 'mcp', rev2Email))
check('audit: invite.accepted by the joiner via web', has('invite.accepted', ownerEmail, 'web', ownerEmail) && has('invite.accepted', editorEmail, 'web', editorEmail))
check('audit: invite.resent (mcp, api), invite.revoked (api, mcp)', has('invite.resent', 'probe', 'mcp', expEmail) && has('invite.resent', 'other', 'api', rsEmail) && has('invite.revoked', 'other', 'api', revEmail) && has('invite.revoked', 'admin token', 'mcp', rev2Email))
check('audit: user.disabled / user.enabled with actor and via', has('user.disabled', 'probe', 'api', editorEmail) && has('user.enabled', 'admin token', 'mcp', editorEmail) && has('user.disabled', 'probe', 'mcp', ownerEmail) && has('user.enabled', 'other', 'api', ownerEmail))
check('audit rows carry the caller’s IP', rows.every(e => typeof e.ip === 'string' && e.ip.length > 0))
const mAudit = await mOther('admin_audit', { email: ownerEmail, limit: 50 })
check('MCP admin_audit filtered by e-mail', !mAudit.error && mAudit.data.entries.length >= 4 && mAudit.data.entries.every(e => e.target_email === ownerEmail), mAudit.data.entries?.length)

// ---------- Reset and leaks ----------
const reset = await admin('/api/admin/settings/reset', { method: 'POST', body: { key: 'plan.free.seats' } })
check('plan.free.seats reset', reset.status === 200, reset.status)
for (const m of [mProbe, mOther, mShared]) await m.client.close()

const secrets = [...Object.values(T), ...linkTokens]
const leaks = seen.filter(s => secrets.some(x => s.includes(x)))
check(`no admin token or join link token (${linkTokens.size}) in any response`, leaks.length === 0, leaks.map(s => s.slice(0, 300)))
if (serverLog) {
  const log = readFileSync(serverLog, 'utf8')
  const hits = secrets.filter(x => log.includes(x)).length
  check('no admin token or join link token in the server log', hits === 0 && !/authorization/i.test(log), { hits, length: log.length })
  check('the invite mails were logged with the link redacted', /\[mail:log\] to=owner-/.test(log) && /\/join\/\[(redacted|token)\]/.test(log))
  check('the induced join failure was logged without its token', /\[join\] POST \/api\/auth\/join\/\[token\] failed:.*induced failure/s.test(log) && !log.includes(failToken))
}
console.log(failures ? `\n${failures} check(s) failed` : '\nadmin invite probe: all checks passed')
process.exit(failures ? 1 : 0)
