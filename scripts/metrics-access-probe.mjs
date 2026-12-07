// Metrics is for site admins only (c142). Against a running mock-mode server:
//   node scripts/metrics-access-probe.mjs <url>
// NUXT_SITE_ADMINS lists user ids, never e-mails. The probe logs in as (or signs up) site-admin@metrics-access-probe.test
// (another via SITE_ADMIN_EMAIL); the server must list that account's id (scripts/check-all.mjs signs it up and restarts the
// server with it). It also invites an editor and a viewer into a Free studio, so plan.free.seats must be 2 or more there
// (check-all raises it through the settings API, as an operator would). Checks:
// 1. Owner (not a site admin), editor and viewer of one project: /api/me says site_admin false; the rendered Home page has no
//    /metrics link, no Metrics step, no "Open metrics"; /metrics itself redirects Home (no page); GET /api/eval, POST /api/eval
//    and GET /api/model-calls are each 403 (Agent activity is site-admin only too since c155: agent-activity-access-probe).
// 2. The site admin (its own studio and project with Broken Tide loaded): /api/me says site_admin true; Home has the /metrics
//    link and the Metrics step; /metrics is 200 with its ? help link; GET /api/eval 200; POST /api/eval 200 (a stored run);
//    GET /api/model-calls 200 with rows that carry cost and billing attribution.
// 3. Signed out: the three routes are 401 and /metrics goes to log-in.
// 4. The same site admin as a **viewer** of the owner's project: GET and POST /api/eval and GET /api/model-calls are 200 and
//    /metrics opens (POST /api/eval is the one write a viewer may make, and only for a site admin; another viewer write is still 403).
// 5. The audit log carries `eval.completed` (the run's scores): for the owner, editor, viewer, an MCP token (even the site admin's
//    own) and the audit exports it keeps its row without numbers or the dataset; the site admin sees the detail. The stored
//    row is untouched (the admin's read proves it).
// Creates throwaway accounts (unique emails per run).
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
if (!base) throw new Error('Usage: node scripts/metrics-access-probe.mjs <url>')
const ADMIN = process.env.SITE_ADMIN_EMAIL ?? 'site-admin@metrics-access-probe.test'
const PASSWORD = 'correct horse battery staple'
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }

function client() {
  let cookie = ''
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    // Merge by name: a page response may set one cookie (the session refresh) and must not drop the others.
    const jar = new Map(cookie.split('; ').filter(Boolean).map(c => [c.split('=')[0], c]))
    for (const c of res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))) jar.set(c.split('=')[0], c)
    cookie = [...jar.values()].join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data, headers: res.headers }
  }
  return call
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`); return r.data }
async function account(name) {
  const c = client()
  ok(await c('/api/auth/signup', { method: 'POST', body: { name, email: `${name.toLowerCase()}-${run}@metrics-access.test`, password: PASSWORD } }), `sign up ${name}`)
  return c
}

// What each of the three routes answers, as { 'GET /api/eval': 403, ... }.
const ROUTES = [['GET', '/api/eval'], ['POST', '/api/eval'], ['GET', '/api/model-calls']]
const statuses = async c => Object.fromEntries(await Promise.all(ROUTES.map(async ([m, p]) => [`${m} ${p}`, (await c(p, { method: m })).status])))
const FORBIDDEN = { 'GET /api/eval': 403, 'POST /api/eval': 403, 'GET /api/model-calls': 403 }
// The server-rendered Home: sidebar, the workflow rail and the next step (the command palette is client-only: browser screenshots). A Metrics link anywhere is a leak.
const metricsMarks = html => ({
  link: /href="\/metrics"/.test(html),
  step: /class="rail-label"[^>]*>Metrics</.test(html),
  next: /Open metrics|Measure the run/.test(html),
})

// ---------- The owner's project, an editor and a viewer ----------
const owner = await account('Olga')
const studio = ok(await owner('/api/studios', { method: 'POST', body: { name: 'Metrics Access Studio' } }), 'studio')
ok(await owner('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Metrics Access', studio_id: studio.id } }), 'project')
ok(await owner('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } }), 'load broken-tide')
const join = async (name, role) => {
  const link = ok(await owner('/api/team/invites', { method: 'POST', body: { role, days: 1 } }), `invite ${role}`)
  const c = await account(name)
  ok(await c(`/api/invites/${link.token}/accept`, { method: 'POST' }), `${name} joins as ${role}`)
  return c
}
const editor = await join('Edda', 'editor')
const viewer = await join('Vito', 'viewer')

for (const [role, c] of [['owner', owner], ['editor', editor], ['viewer', viewer]]) {
  const me = ok(await c('/api/me'), `${role} me`)
  check(`${role}: /api/me says site_admin false (and the role is ${role})`, [me.user.site_admin, me.current.role], [false, role])
  check(`${role}: GET /api/eval, POST /api/eval and GET /api/model-calls are each 403`, await statuses(c), FORBIDDEN)
  const body = (await c('/api/eval')).data
  check(`${role}: the 403 carries no rows and says why`, [Array.isArray(body), body.statusMessage, /site admins only/.test(body.message)], [false, 'FORBIDDEN', true])
  const home = await c('/', { headers: { accept: 'text/html' } })
  check(`${role}: Home renders (200)`, home.status, 200)
  check(`${role}: Home has no /metrics link, no Metrics step, no "Open metrics"`, metricsMarks(home.data), { link: false, step: false, next: false })
  check(`${role}: Home still has the other workflow steps`, ['Import', 'Review', 'Canon', 'Conflicts', 'Changes'].every(s => new RegExp(`class="rail-label"[^>]*>${s}<`).test(home.data)), true)
  const page = await c('/metrics', { headers: { accept: 'text/html' } })
  check(`${role}: /metrics redirects Home, no page`, [page.status, page.headers.get('location')], [302, '/'])
  check(`${role}: project counts still answer`, (await c('/api/stats')).status, 200)
}

// ---------- Signed out ----------
const out = client()
check('signed out: the three routes are 401', await statuses(out), { 'GET /api/eval': 401, 'POST /api/eval': 401, 'GET /api/model-calls': 401 })
const outPage = await out('/metrics', { headers: { accept: 'text/html' } })
check('signed out: /metrics goes to log-in', [outPage.status, (outPage.headers.get('location') ?? '').startsWith('/login')], [302, true])

// ---------- The site admin ----------
const admin = client()
const signup = await admin('/api/auth/signup', { method: 'POST', body: { name: 'Site Admin', email: ADMIN, password: PASSWORD } })
if (signup.status !== 200) ok(await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } }), 'admin login')
const adminMe = ok(await admin('/api/me'), 'admin me').user
if (!adminMe.site_admin) {
  console.log(`The probe's admin account is ${adminMe.id}. Start the server with NUXT_SITE_ADMINS=${adminMe.id} and run the probe again.`)
  process.exit(2)
}
const adminStudio = ok(await admin('/api/studios', { method: 'POST', body: { name: 'Metrics Admin Studio' } }), 'admin studio')
ok(await admin('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Metrics Admin', studio_id: adminStudio.id } }), 'admin project')
ok(await admin('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } }), 'admin load broken-tide')
check('admin: /api/me says site_admin true', ok(await admin('/api/me'), 'me').user.site_admin, true)
check('admin: GET /api/eval and GET /api/model-calls are 200', [(await admin('/api/eval')).status, (await admin('/api/model-calls')).status], [200, 200])
const evalRun = ok(await admin('/api/eval', { method: 'POST' }), 'POST /api/eval')
check('admin: POST /api/eval stores a run (gold set scored)', [evalRun.dataset.startsWith('broken-tide'), evalRun.results.length > 0], [true, true])
check('admin: GET /api/eval lists it', ok(await admin('/api/eval'), 'eval').map(r => r.id).includes(evalRun.id), true)
const calls = ok(await admin('/api/model-calls'), 'model-calls')
check('admin: model calls are there and carry cost and billing attribution', [calls.length > 0, calls.every(c => 'cost_usd' in c && 'price_missing' in c && 'user_id' in c && 'studio_id' in c)], [true, true])
const home = await admin('/', { headers: { accept: 'text/html' } })
check('admin: Home has the /metrics link, the Metrics step and 6 steps', [metricsMarks(home.data).link, metricsMarks(home.data).step, (home.data.match(/class="rail-label"/g) ?? []).length], [true, true, 6])
const page = await admin('/metrics', { headers: { accept: 'text/html' } })
const help = page.data.match(/<a [^>]*aria-label="Help for this page"[^>]*>/)?.[0] ?? ''
check('admin: /metrics is 200 with its ? link to /help/metrics', [page.status, help.includes('href="/help/metrics"')], [200, true])

// ---------- 4. The site admin as a viewer of the owner's project ----------
const adminLink = ok(await owner('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), 'invite the site admin as viewer')
ok(await admin(`/api/invites/${adminLink.token}/accept`, { method: 'POST' }), 'site admin joins Olga\'s studio as viewer')
const asViewer = ok(await admin('/api/me'), 'admin me as viewer')
check('admin as viewer: in the owner\'s project with the viewer role, still a site admin', [asViewer.current.project.id === ok(await owner('/api/me'), 'owner me').current.project.id, asViewer.current.role, asViewer.user.site_admin], [true, 'viewer', true])
check('admin as viewer: GET /api/eval and GET /api/model-calls are 200', [(await admin('/api/eval')).status, (await admin('/api/model-calls')).status], [200, 200])
const viewerEval = await admin('/api/eval', { method: 'POST' })
check('admin as viewer: POST /api/eval is 200 and stores a run', [viewerEval.status, viewerEval.data.dataset?.startsWith('broken-tide')], [200, true])
check('admin as viewer: the run is in the owner\'s project (the owner can\'t read it, the admin can)', [(await owner('/api/eval')).status, ok(await admin('/api/eval'), 'eval').some(r => r.id === viewerEval.data.id)], [403, true])
check('admin as viewer: any other viewer write is still 403', (await admin('/api/notes', { method: 'POST', body: { body: 'x' } })).status, 403)
const viewerPage = await admin('/metrics', { headers: { accept: 'text/html' } })
check('admin as viewer: /metrics is 200 and offers Run evaluation', [viewerPage.status, /Run evaluation/.test(viewerPage.data)], [200, true])

// ---------- 5. The audit log never carries the scores to anyone else ----------
const evalRow = rows => rows.filter(e => e.event_type === 'eval.completed')
const SCORES = /broken-tide|"passed"|"failed"/
for (const [role, c] of [['owner', owner], ['editor', editor], ['viewer', viewer]]) {
  const rows = ok(await c('/api/audit'), `${role} audit`)
  const evals = evalRow(rows.items ?? rows)
  check(`${role}: /api/audit keeps the eval.completed row, empty detail`, [evals.length >= 1, evals.every(e => JSON.stringify(e.detail) === '{}')], [true, true])
  const json = ok(await c('/api/audit/export?format=json'), `${role} export json`)
  check(`${role}: audit JSON export: row kept, no scores`, [evalRow(json.events).length >= 1, evalRow(json.events).every(e => JSON.stringify(e.detail) === '{}')], [true, true])
  const md = (await c('/api/audit/export?format=md')).data
  const mdLines = md.split('\n').filter(l => l.includes('eval.completed'))
  check(`${role}: audit Markdown export: row kept, no scores`, [mdLines.length >= 1, mdLines.some(l => SCORES.test(l))], [true, false])
}
const adminAudit = ok(await admin('/api/audit'), 'admin audit')
const adminEvals = evalRow(adminAudit.items ?? adminAudit)
check('site admin: the same rows carry dataset, passed and failed', [adminEvals.length >= 1, adminEvals.every(e => typeof e.detail.passed === 'number' && typeof e.detail.failed === 'number' && e.detail.dataset.startsWith('broken-tide'))], [true, true])
check('site admin: audit JSON export too', evalRow(ok(await admin('/api/audit/export?format=json'), 'admin export').events).every(e => typeof e.detail.passed === 'number'), true)
check('site admin: audit Markdown export too', (await admin('/api/audit/export?format=md')).data.split('\n').filter(l => l.includes('eval.completed')).some(l => SCORES.test(l)), true)

// MCP: no call is a site admin, so even the site admin's own token reads the redacted rows (ct_audit list and export).
async function mcpAudit(c, who) {
  const tok = ok(await c('/api/agent-tokens', { method: 'POST', body: { name: `${who} metrics probe` } }), `${who} token`)
  const client = new Client({ name: 'metrics-access-probe', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${tok.secret}` } } }))
  try {
    const text = async (args) => { const r = await client.callTool({ name: 'ct_audit', arguments: args }); assert.ok(!r.isError, `ct_audit ${args.action}: ${JSON.stringify(r.content).slice(0, 200)}`); return r.content.map(x => x.text).join('') }
    const list = JSON.parse(await text({ action: 'list', limit: 50 }))
    const evals = evalRow(list.events)
    check(`MCP (${who}'s token): ct_audit list keeps the eval.completed row, empty detail`, [evals.length >= 1, evals.every(e => JSON.stringify(e.detail) === '{}')], [true, true])
    const exported = JSON.parse(await text({ action: 'export', format: 'md' })).text
    check(`MCP (${who}'s token): ct_audit export has the row and no scores`, [exported.includes('eval.completed'), exported.split('\n').filter(l => l.includes('eval.completed')).some(l => SCORES.test(l))], [true, false])
  } finally { await client.close() }
}
await mcpAudit(owner, 'owner')
await mcpAudit(admin, 'site admin')

console.log('\nall metrics access checks passed')
