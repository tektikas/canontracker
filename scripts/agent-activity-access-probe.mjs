// Agent activity is for site admins only (c155, the same pattern as Metrics in c142). Against a running mock-mode server:
//   node scripts/agent-activity-access-probe.mjs <url>
// NUXT_SITE_ADMINS lists user ids, never e-mails. The probe logs in as (or signs up) site-admin@agent-activity-access-probe.test
// (another via SITE_ADMIN_EMAIL); the server must list that account's id (scripts/check-all.mjs signs it up and restarts the
// server with it). It invites an editor, a viewer and the site admin into a Free studio, so plan.free.seats must be 3 or more
// there (check-all raises it through the settings API, as an operator would). Checks:
// 1. Owner (not a site admin), editor and viewer of one project (Lantern Row loaded, a canon question asked in Ask):
//    /api/me says site_admin false; GET /api/agents/runs (plain, ?purpose=, ?run=) is 403 saying why, with no rows; the server-
//    rendered Home, Review, Research, Ask, Plan and Library pages hold no /agents/runs link anywhere and no "Agent activity"
//    nav entry (the Ask conversation and its answers render in the browser: phase 6); /agents/runs itself redirects Home (no page); Metrics is still refused too.
// 2. Signed out: the route is 401 and the page goes to log-in.
// 3. The site admin, a viewer of the owner's project: /api/me says site_admin true; GET /api/agents/runs is 200 with the
//    project's runs (cost in dollars on every one), also filtered and by id; Home carries the /agents/runs link;
//    /agents/runs is 200 with its ? link to /help/agent-activity.
//    A private draft's continuity check (the owner's, replayed from server/assets/continuity/recorded.json in mock mode) stays
//    the author's even for a site admin who is not its author: not in the runs list, `[]` by ?run=<id>, no row in
//    /api/model-calls, 404 on /api/continuity/<id> (this moved here from continuity-probe / meta-contract-probe, c155).
// 4. MCP: no tool lists AI runs (ct_agent_runs is gone from tools/list; calling it is refused), for the owner's token and for
//    the site admin's own (an MCP call is never a site admin); ct_metrics offers stats only.
// 5. Help: /help/agent-activity is public and says site admins only.
// 6. Browser (headless Chromium; a SKIP line when Playwright or Chromium is not found): as the owner the Ask answer has no
//    "How was this made?" link and the palette (Ctrl+K, "agent") offers no "Go to Agent activity"; the sidebar link is absent
//    at 1280x800 and 390x844; as the site admin all three are there.
// Creates throwaway accounts (unique emails per run).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
if (!base) throw new Error('Usage: node scripts/agent-activity-access-probe.mjs <url>')
const ADMIN = process.env.SITE_ADMIN_EMAIL ?? 'site-admin@agent-activity-access-probe.test'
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
  ok(await c('/api/auth/signup', { method: 'POST', body: { name, email: `${name.toLowerCase()}-${run}@agent-activity-access.test`, password: PASSWORD } }), `sign up ${name}`)
  return c
}
const html = { headers: { accept: 'text/html' } }
// A link to Agent activity, or its name in the nav, anywhere in a rendered page is a leak (the command palette is client-only: browser phase).
const leaks = page => ({ href: /\/agents\/runs/.test(page), nav: />Agent activity</.test(page), how: /How was this made\?/.test(page) })
const CLEAN = { href: false, nav: false, how: false }

// ---------- The owner's project, an editor and a viewer ----------
const owner = await account('Olga')
const studio = ok(await owner('/api/studios', { method: 'POST', body: { name: 'Agent Activity Access Studio' } }), 'studio')
const project = ok(await owner('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Agent Activity Access', studio_id: studio.id } }), 'project')
ok(await owner('/api/demo/load', { method: 'POST', body: { set: 'lantern-row' } }), 'load lantern-row')
// An answer in Ask carries a "How was this made?" link (trace_id) for a site admin: the page must not hold it for anyone else.
const asked = ok(await owner('/api/conversations', { method: 'POST', body: { text: 'Where is Ines at 20:30 on Day 1?' } }), 'ask')
const convId = asked.conversation.id
// A private draft check by the owner: a recorded run replays its tool calls against this project's canon (mock mode).
const recorded = JSON.parse(readFileSync(new URL('../server/assets/continuity/recorded.json', import.meta.url), 'utf8'))
const DRAFT = recorded.find(r => r.text.includes('Saltgate')).text
const draftRun = ok(await owner('/api/continuity', { method: 'POST', body: { text: DRAFT } }), 'owner checks a draft')
check('owner: the draft check is a draft run the author can read back', [draftRun.source, (await owner(`/api/continuity/${draftRun.id}`)).status], ['draft', 200])
const joinAs = async (name, role) => {
  const link = ok(await owner('/api/team/invites', { method: 'POST', body: { role, days: 1 } }), `invite ${role}`)
  const c = await account(name)
  ok(await c(`/api/invites/${link.token}/accept`, { method: 'POST' }), `${name} joins as ${role}`)
  return c
}
const editor = await joinAs('Edda', 'editor')
const viewer = await joinAs('Vito', 'viewer')

for (const [role, c] of [['owner', owner], ['editor', editor], ['viewer', viewer]]) {
  const me = ok(await c('/api/me'), `${role} me`)
  check(`${role}: /api/me says site_admin false (and the role is ${role})`, [me.user.site_admin, me.current.role], [false, role])
  const paths = ['/api/agents/runs', '/api/agents/runs?purpose=extract', '/api/agents/runs?run=anything']
  check(`${role}: GET /api/agents/runs (plain, ?purpose=, ?run=) is 403`, await Promise.all(paths.map(async p => (await c(p)).status)), [403, 403, 403])
  const body = (await c('/api/agents/runs')).data
  check(`${role}: the 403 carries no rows and says why`, [Array.isArray(body), body.statusMessage, /Agent activity is available to site admins only/.test(body.message)], [false, 'FORBIDDEN', true])
  check(`${role}: Metrics is still refused`, (await c('/api/eval')).status, 403)
  for (const path of ['/', '/review', '/research', `/ask?c=${convId}`, '/settings/plan', '/library']) {
    const page = await c(path, html)
    check(`${role}: ${path} renders (200) with no /agents/runs link, no "Agent activity" nav entry, no "How was this made?"`, [page.status, leaks(page.data)], [200, CLEAN])
  }
  const page = await c('/agents/runs', html)
  check(`${role}: /agents/runs redirects Home, no page`, [page.status, page.headers.get('location')], [302, '/'])
  check(`${role}: the Ask conversation itself still answers`, (await c(`/api/conversations/${convId}`)).status, 200)
}

// ---------- Signed out ----------
const out = client()
check('signed out: /api/agents/runs is 401', (await out('/api/agents/runs')).status, 401)
const outPage = await out('/agents/runs', html)
check('signed out: /agents/runs goes to log-in', [outPage.status, (outPage.headers.get('location') ?? '').startsWith('/login')], [302, true])

// ---------- The site admin, a viewer of the owner's project ----------
const admin = client()
const signup = await admin('/api/auth/signup', { method: 'POST', body: { name: 'Site Admin', email: ADMIN, password: PASSWORD } })
if (signup.status !== 200) ok(await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } }), 'admin login')
const adminMe = ok(await admin('/api/me'), 'admin me').user
if (!adminMe.site_admin) {
  console.log(`The probe's admin account is ${adminMe.id}. Start the server with NUXT_SITE_ADMINS=${adminMe.id} and run the probe again.`)
  process.exit(2)
}
const adminLink = ok(await owner('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), 'invite the site admin as viewer')
ok(await admin(`/api/invites/${adminLink.token}/accept`, { method: 'POST' }), 'site admin joins Olga\'s studio as viewer')
const asViewer = ok(await admin('/api/me'), 'admin me as viewer')
check('admin: in the owner\'s project with the viewer role, a site admin', [asViewer.current.project.id === project.id, asViewer.current.role, asViewer.user.site_admin], [true, 'viewer', true])
const runs = ok(await admin('/api/agents/runs'), 'admin runs')
check('admin: GET /api/agents/runs is 200 with the project\'s runs, each with its cost in dollars', [runs.length > 0, runs.every(r => r.cost && 'usd' in r.cost && r.steps.every(s => s.cost))], [true, true])
check('admin: ?purpose= filters', ok(await admin('/api/agents/runs?purpose=extract'), 'extract runs').every(r => r.purpose === 'extract'), true)
const first = runs[0]
check('admin: ?run=<id> returns that run', ok(await admin(`/api/agents/runs?run=${encodeURIComponent(first.target_id)}`), 'one run').map(r => r.id).includes(first.id), true)
// The owner's draft check is private to its author: the site admin (a viewer, not the author) sees none of it.
check('admin: the owner\'s draft check is private (404 on /api/continuity/<id>)', (await admin(`/api/continuity/${draftRun.id}`)).status, 404)
const adminContinuity = ok(await admin('/api/agents/runs?purpose=continuity'), 'admin continuity runs')
check('admin: the draft check is not in the runs list (by purpose or in the whole list)', [adminContinuity.some(r => r.target_id === draftRun.id), runs.some(r => r.target_id === draftRun.id)], [false, false])
check('admin: ?run=<draft id> is 200 with no run', [(await admin(`/api/agents/runs?run=${draftRun.id}`)).status, ok(await admin(`/api/agents/runs?run=${draftRun.id}`), 'draft run by id')], [200, []])
const adminCalls = await admin('/api/model-calls')
check('admin: /api/model-calls is 200 with no row for the draft check, nor its text', [adminCalls.status, Array.isArray(adminCalls.data) && adminCalls.data.some(c => c.target_id === draftRun.id), JSON.stringify(adminCalls.data).includes(JSON.stringify(DRAFT.slice(0, 60)).slice(1, -1))], [200, false, false])
const adminHome = await admin('/', html)
check('admin: Home has the /agents/runs link and the "Agent activity" nav entry', [adminHome.status, leaks(adminHome.data).href, leaks(adminHome.data).nav], [200, true, true])
const page = await admin('/agents/runs', html)
const help = page.data.match(/<a [^>]*aria-label="Help for this page"[^>]*>/)?.[0] ?? ''
check('admin: /agents/runs is 200 with its ? link to /help/agent-activity', [page.status, help.includes('href="/help/agent-activity"')], [200, true])

// ---------- MCP: no tool lists AI runs ----------
async function mcp(c, who) {
  const tok = ok(await c('/api/agent-tokens', { method: 'POST', body: { name: `${who} agent activity probe` } }), `${who} token`)
  const mc = new Client({ name: 'agent-activity-access-probe', version: '1.0.0' })
  await mc.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${tok.secret}` } } }))
  try {
    const names = (await mc.listTools()).tools.map(t => t.name)
    check(`MCP (${who}'s token): no tool lists AI runs (ct_agent_runs is gone; ${names.length} tools)`, [names.includes('ct_agent_runs'), names.some(n => /agent_runs|agent-runs/.test(n))], [false, false])
    const gone = await mc.callTool({ name: 'ct_agent_runs', arguments: { action: 'list' } }).catch(e => ({ isError: true, content: [{ text: String(e.message) }] }))
    check(`MCP (${who}'s token): calling ct_agent_runs is refused`, gone.isError, true)
    const metrics = await mc.callTool({ name: 'ct_metrics', arguments: { action: 'runs' } })
    check(`MCP (${who}'s token): ct_metrics has no runs action either`, metrics.isError, true)
  } finally { await mc.close() }
}
await mcp(owner, 'owner')
await mcp(admin, 'site admin')

// ---------- Help ----------
const helpPage = await client()('/help/agent-activity', html)
check('help: /help/agent-activity is public and says site admins only', [helpPage.status, /Site admins only/.test(helpPage.data)], [200, true])

// ---------- Browser: the client-rendered parts (palette, drawer-less sidebar, the Ask answer) ----------
function findPlaywright() {
  const tries = [() => createRequire(import.meta.url)('playwright-core'), () => createRequire(import.meta.url)('playwright')]
  if (process.env.PLAYWRIGHT_MODULE) tries.push(() => createRequire(join(process.env.PLAYWRIGHT_MODULE, 'x.js'))('playwright-core'))
  tries.push(() => {
    const bin = execFileSync('which', ['playwright-cli'], { encoding: 'utf8' }).trim()
    return createRequire(join(dirname(bin), '..', 'lib', 'node_modules', '@playwright', 'cli', 'x.js'))('playwright-core')
  })
  for (const t of tries) { try { return t() } catch { /* next */ } }
}
const pw = findPlaywright()
let browser
if (pw) {
  try { browser = await pw.chromium.launch() } catch (e) { console.log(`SKIP browser phase: no Chromium to launch (${String(e.message).split('\n')[0]})`) }
} else console.log('SKIP browser phase: Playwright (playwright-core) not found; set PLAYWRIGHT_MODULE to its directory')
if (browser) {
  const SCREENS = [{ name: 'desktop', viewport: { width: 1280, height: 800 } }, { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]
  const shotDir = process.argv[3]
  async function look(who, email, screen) {
    const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
    try {
      const login = await context.request.post('/api/auth/login', { data: { email, password: PASSWORD } })
      assert.ok(login.ok(), `${who} login: ${login.status()}`)
      const page = await context.newPage()
      await page.goto(`/ask?c=${convId}`)
      await page.waitForSelector('.answer-text, .from.canon', { timeout: 15000 })
      await page.waitForLoadState('networkidle')
      const seen = await page.evaluate(() => ({
        nav: document.querySelectorAll('a[href="/agents/runs"]').length,
        how: [...document.querySelectorAll('a')].filter(a => a.textContent?.includes('How was this made?')).length,
      }))
      let palette = null
      if (!screen.isMobile) {
        await page.keyboard.press('Control+k')
        await page.fill('.palette-input', 'agent')
        await page.waitForTimeout(400)
        palette = await page.evaluate(() => [...document.querySelectorAll('.palette-list [role="option"]')].map(o => o.textContent?.trim()))
        await page.keyboard.press('Escape')
      }
      if (shotDir) await page.screenshot({ path: join(shotDir, `agent-activity-sidebar-${who}-${screen.name}.png`) })
      return { seen, palette }
    } finally { await context.close() }
  }
  const OWNER_EMAIL = `olga-${run}@agent-activity-access.test`
  try {
    for (const screen of SCREENS) {
      const m = await look('member', OWNER_EMAIL, screen)
      check(`browser ${screen.name}: member has no sidebar link and no "How was this made?" on the Ask answer`, m.seen, { nav: 0, how: 0 })
      if (m.palette) check('browser desktop: member\'s palette has no Agent activity entry', m.palette.some(t => /Agent activity/.test(t)), false)
      const a = await look('admin', ADMIN, screen)
      check(`browser ${screen.name}: site admin has the sidebar link and "How was this made?"`, [a.seen.nav >= 1, a.seen.how >= 1], [true, true])
      if (a.palette) check('browser desktop: site admin\'s palette offers "Go to Agent activity"', a.palette.some(t => /Go to Agent activity/.test(t)), true)
    }
  } finally { await browser.close() }
}

console.log('\nall agent activity access checks passed')
