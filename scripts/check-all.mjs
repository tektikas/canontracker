// Serial, isolated submission gate. No live credentials or developer database are used.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`CanonTracker checks require Node 24 or newer; found ${process.versions.node}. Run mise install or select Node 24.`)
  process.exit(1)
}

const root = fileURLToPath(new URL('..', import.meta.url))
const port = Number(process.env.CHECK_PORT ?? 4650)
if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error('CHECK_PORT must be 1024–65534 (also uses CHECK_PORT+1)')
// CHECK_PART=1…9 runs one part, for a machine whose heavy work is shared in short turns; without it every part runs, in this order:
// 1 typecheck, 2 build, 3 offline checks, 4–7 a quarter each of the ordinary probes, 8 probes with their own servers, 9 probes on
// the recorded AI. Parts 3–9 use the .output that part 2 built from the same commit.
const PARTS = 9
const only = process.env.CHECK_PART ? Number(process.env.CHECK_PART) : 0
if (process.env.CHECK_PART && (!Number.isInteger(only) || only < 1 || only > PARTS)) throw new Error(`CHECK_PART must be 1–${PARTS}`)
const part = n => !only || only === n
const base = `http://localhost:${port}`
const fake = `http://localhost:${port + 1}`
const work = await mkdtemp(join(tmpdir(), 'storybible-check-'))
const logs = join(work, 'logs')
await mkdir(logs)
console.log(`Check logs: ${logs}`)
const env = { ...process.env }
// Do not inherit live provider settings, keys, or developer sessions.
for (const key of Object.keys(env)) if (key.startsWith('NUXT_') || key.startsWith('STRIPE_')) delete env[key]
// The ops/admin tokens (server/utils/ops.ts) are set only for the servers whose probes need them (NUXT_ADMIN_TOKENS went above).
delete env.CANONTRACKER_ADMIN_TOKEN
delete env.ADMIN_API_TOKEN
Object.assign(env, { HOST: 'localhost', NUXT_MODEL_MODE: 'mock', NUXT_SESSION_PASSWORD: randomBytes(24).toString('hex') })
const children = new Set()
const failures = []
let sequence = 0

function launch(command, args, cwd, extra, log) {
  const stream = createWriteStream(log, { flags: 'a' }) // a server restarted on the same data appends to its log
  const child = spawn(command, args, { cwd, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
  children.add(child)
  child.stdout.pipe(stream, { end: false })
  child.stderr.pipe(stream, { end: false })
  child.done = new Promise(resolve => {
    child.once('error', error => { stream.write(`${error.message}\n`) })
    child.once('close', (code, signal) => {
      children.delete(child)
      stream.end(() => resolve({ code, signal }))
    })
  })
  return child
}
async function stop(child) {
  if (!child || !children.has(child)) return
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
  try { await child.done } finally { clearTimeout(timer) }
}
// Every exit (pass, fail, interrupt) removes the isolated checkouts and databases (~1.5 GB a run) and keeps only logs/; a fully green
// run then removes the run folder too (end of file).
// CHECK_KEEP=1 keeps everything for debugging a failure; remove it by hand afterwards.
async function cleanWork() {
  if (process.env.CHECK_KEEP === '1') return
  for (const name of await readdir(work).catch(() => [])) if (name !== 'logs') await rm(join(work, name), { recursive: true, force: true })
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  for (const child of children) await stop(child)
  await cleanWork()
  process.exit(signal === 'SIGINT' ? 130 : 143)
})
async function free(p) {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(p, 'localhost', resolve) })
  await new Promise(resolve => server.close(resolve))
}
async function run(label, command, args, { fatal = false, env: extra = {} } = {}) {
  const log = join(logs, `${String(++sequence).padStart(2, '0')}-${label}.log`)
  console.log(`Running ${label}`)
  const child = launch(command, args, root, extra, log)
  const timer = setTimeout(() => child.kill('SIGTERM'), 10 * 60_000)
  let result
  try { result = await child.done } finally { clearTimeout(timer) }
  const lines = (await readFile(log, 'utf8')).trimEnd().split('\n')
  console.log(lines.slice(-6).join('\n'))
  if (result.code !== 0) {
    failures.push(label)
    console.error(`FAIL ${label}: ${log}`)
    if (fatal) throw new Error(`${label} failed`)
  } else console.log(`PASS ${label}`)
}
async function start(label, p, mode = 'mock', extra = {}, again = false) {
  await free(p)
  const cwd = join(work, label)
  if (!again) await mkdir(cwd)
  const child = launch(process.execPath, [join(root, '.output/server/index.mjs')], cwd,
    { PORT: String(p), NUXT_MODEL_MODE: mode, ...(mode !== 'mock' ? { NUXT_META_BASE_URL: `${fake}/v1`, NUXT_META_API_KEY: 'contract-fixture-only' } : {}), ...extra }, join(logs, `${label}${again ? '-again' : ''}-server.log`))
  try {
    await ready(child, `http://localhost:${p}/api/health`)
    return { child, cwd }
  } catch (error) { await stop(child); throw error }
}
// NUXT_SITE_ADMINS lists user ids: sign the probe's admin up on a fresh server, then restart it (same data) with that id.
async function startSiteAdmin(label, p, mode = 'mock', email = 'site-admin@admin-settings-probe.test', extra = {}) {
  const first = await start(label, p, mode)
  let id
  try {
    const res = await fetch(`${base}/api/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Site Admin', email, password: 'correct horse battery staple' }) })
    id = (await res.json()).id ?? (await (await fetch(`${base}/api/me`, { headers: { cookie: res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') } })).json()).user?.id
  } finally { await stop(first.child) }
  if (!/^usr_[0-9a-f]{16}$/.test(id ?? '')) throw new Error(`${label}: could not sign up the site admin`)
  return { ...(await start(label, p, mode, { NUXT_SITE_ADMINS: id, ...extra }, true)), id }
}
// Free studios are one person (site setting plan.free.seats, default 1). Probes that invite teammates into a Free studio run on a
// server whose site admin raised that limit through the settings API, the same way an operator would; the shipped code has no bypass.
const SEATS_ADMIN = 'site-admin@check-seats.test'
const INVITING = new Set(['api-probe.mjs', 'authoring-probe.mjs', 'background-import-probe.mjs', 'continuity-probe.mjs', 'conversations-probe.mjs',
  'critic-probe.mjs', 'image-upload-probe.mjs', 'isolation-probe.mjs', 'library-probe.mjs', 'mcp-probe.mjs', 'recheck-probe.mjs', 'research-probe.mjs',
  'review-probe.mjs', 'review-merge-probe.mjs', 'review-view-probe.mjs', 'search-probe.mjs', 'share-probe.mjs', 'tasks-probe.mjs', 'version-supersede-probe.mjs', 'voice-probe.mjs', 'meta-contract-probe.mjs', 'metering-probe.mjs', 'document-role-probe.mjs', 'library-types-probe.mjs', 'library-sidebar-probe.mjs', 'published-lock-probe.mjs', 'published-move-browser-probe.mjs', 'draft-conflicts-view-probe.mjs'])
// settings: more site settings the same admin saves.
async function openFreeSeats(email, settings = {}) {
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'correct horse battery staple' }) })
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  for (const [key, value] of Object.entries({ 'plan.free.seats': 10000, ...settings })) {
    const res = await fetch(`${base}/api/admin/settings`, { method: 'PUT', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ key, value }) })
    if (!login.ok || !res.ok) throw new Error(`could not save ${key} (${login.status}/${res.status})`)
  }
}
async function startWithSeats(label, p, mode = 'mock', email = SEATS_ADMIN, settings = {}, extra = {}) {
  const server = await startSiteAdmin(label, p, mode, email, extra)
  try { await openFreeSeats(email, settings) } catch (error) { await stop(server.child); throw error }
  return server
}
async function ready(child, url) {
  for (let i = 0; i < 200; i++) {
    if (!children.has(child)) throw new Error(`Server exited before ready: ${url}`)
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return } catch {}
    await delay(100)
  }
  throw new Error(`Server did not become ready: ${url}`)
}

try {
  await free(port)
  await free(port + 1)
  for (const tool of ['ffmpeg', 'ffprobe', 'unzip', 'xmllint', 'openssl', 'ss', 'git']) {
    // These probes exercise real file conversion, XML validation and migration history.
    const flag = tool === 'ss' || tool === 'unzip' ? '-h' : tool === 'openssl' ? 'version' : tool === 'git' || tool === 'xmllint' ? '--version' : '-version'
    await run(`prerequisite-${tool}`, tool, [flag], { fatal: true })
  }
  if (part(1)) await run('typecheck', 'pnpm', ['exec', 'nuxi', 'typecheck'], { fatal: true })
  if (part(2)) await run('build', 'pnpm', ['build'], { fatal: true })
  const scripts = (await readdir(join(root, 'scripts'))).sort()
  if (part(3)) for (const script of scripts.filter(s => /-check\.(mjs|ts)$/.test(s))) await run(script, process.execPath, [`scripts/${script}`])
  // Metrics (/api/eval, /api/model-calls) is site-admin only: these probes read a trace or a gold score, so the account they work as is
  // listed in NUXT_SITE_ADMINS (METRICS_ADMIN_EMAIL). Probes that invite use the seats admin (already a site admin there); the others get
  // their own, signed up before a restart with its id.
  const METRICS = new Set(['ashbell-probe.mjs', 'continuity-probe.mjs', 'critic-probe.mjs', 'isolation-probe.mjs', 'merge-probe.mjs', 'samples-probe.mjs', 'sherlock-probe.mjs', 'timelines-probe.mjs', 'versions-keep-work-probe.mjs', 'voice-probe.mjs'])
  const special = new Set(['metrics-access-probe.mjs', 'agent-activity-access-probe.mjs', 'rerun-review-probe.mjs', 'rerun-review-crash-probe.mjs', 'image-fetch-probe.mjs', 'meta-contract-probe.mjs', 'mcp-write-latency-probe.mjs', 'severity-probe.mjs', 'schema-guard-probe.mjs', 'admin-settings-probe.mjs', 'metering-probe.mjs', 'billing-probe.mjs', 'wallet-probe.mjs', 'waitlist-probe.mjs', 'ops-probe.mjs', 'mcp-protocol-probe.mjs', 'admin-invite-probe.mjs', 'admin-invite-realhost-probe.mjs', 'password-reset-probe.mjs', 'project-language-probe.mjs', 'extract-v10-probe.mjs', 'plan-grant-probe.mjs', 'model-catalog-probe.mjs', 'operator-text-probe.mjs', 'session-probe.mjs', 'short-quote-probe.mjs', 'guest-template-reuse-probe.mjs', 'chunk-reload-probe.mjs', 'upload-responsive-probe.mjs', 'research-search-probe.mjs', 'entity-facts-fake-probe.mjs', 'answered-model-probe.mjs', 'entity-dialog-probe.mjs', 'baseline-context-ab-probe.mjs'])
  const dbProbes = new Set(['ashbell-probe.mjs', 'sherlock-probe.mjs', 'recheck-probe.mjs', 'versions-keep-work-probe.mjs', 'mcp-probe.mjs', 'share-probe.mjs', 'guest-clone-probe.mjs', 'whats-new-probe.mjs', 'story-calendar-probe.mjs', 'timelines-probe.mjs', 'calendar-suggest-probe.mjs', 'timeline-calendar-probe.mjs', 'document-role-probe.mjs', 'fact-links-probe.mjs', 'library-types-probe.mjs', 'entity-generation-probe.mjs', 'published-lock-probe.mjs', 'review-merge-probe.mjs'])
  for (const [i, script] of scripts.filter(s => s.endsWith('-probe.mjs') && !special.has(s)).entries()) {
    if (!part(4 + i % 4)) continue
    // Restart for each probe so per-process rate limits cannot leak between suites.
    const metricsAdmin = INVITING.has(script) ? SEATS_ADMIN : `site-admin@${script.replace('.mjs', '')}.test`
    const { child, cwd } = INVITING.has(script) ? await startWithSeats(script, port) : METRICS.has(script) ? await startSiteAdmin(script, port, 'mock', metricsAdmin) : await start(script, port)
    try {
      const args = [`scripts/${script}`, base]
      if (dbProbes.has(script) || script === 'unmerge-probe.mjs') args.push(join(cwd, '.data/storybible.db'))
      if (script === 'docx-probe.mjs' || script === 'email-verify-probe.mjs') args.push(cwd)
      if (script === 'one-type-probe.mjs') args.push(join(logs, 'one-type'))
      if (script === 'isolation-probe.mjs') args.push(join(cwd, '.data'))
      await run(script, process.execPath, args, METRICS.has(script) ? { env: { METRICS_ADMIN_EMAIL: metricsAdmin } } : {})
    } finally { await stop(child) }
  }
  if (part(8)) {
    {
      // Metrics is for site admins only: three members of a Free studio (invites need seats) get no link and a 403, the site admin gets both.
      const email = 'site-admin@metrics-access-probe.test'
      const { child } = await startWithSeats('metrics-access-probe.mjs', port, 'mock', email)
      try { await run('metrics-access-probe.mjs', process.execPath, ['scripts/metrics-access-probe.mjs', base], { env: { SITE_ADMIN_EMAIL: email } }) } finally { await stop(child) }
    }
    {
      // Agent activity is for site admins only too (c155): the same three members plus the site admin as a viewer (4 seats), and a
      // browser phase for the palette, sidebar and the Ask answer's link.
      const email = 'site-admin@agent-activity-access-probe.test'
      const { child } = await startWithSeats('agent-activity-access-probe.mjs', port, 'mock', email)
      try { await run('agent-activity-access-probe.mjs', process.execPath, ['scripts/agent-activity-access-probe.mjs', base], { env: { SITE_ADMIN_EMAIL: email } }) } finally { await stop(child) }
    }
    {
      const { child } = await startSiteAdmin('admin-settings-probe.mjs', port)
      try { await run('admin-settings-probe.mjs', process.execPath, ['scripts/admin-settings-probe.mjs', base]) } finally { await stop(child) }
    }
    {
      // Sign-up closed (production's setting): the site admin signs up while the server is still open, then it restarts closed.
      const { child, cwd } = await startSiteAdmin('waitlist-probe.mjs', port, 'mock', 'site-admin@waitlist-probe.test', { NUXT_SIGNUP_OPEN: 'false' })
      try { await run('waitlist-probe.mjs', process.execPath, ['scripts/waitlist-probe.mjs', base, cwd]) } finally { await stop(child) }
    }
    {
      // The ops surface (server/utils/ops.ts): 404 everywhere without a token or with one under 32 characters, then the full
      // probe with a throwaway token (it also reads that server's log for the token).
      for (const [name, extra] of [['unset', {}], ['short', { CANONTRACKER_ADMIN_TOKEN: 'x'.repeat(31) }]]) {
        const { child } = await start(`ops-probe.mjs-${name}`, port, 'mock', extra)
        try { await run(`ops-probe.mjs-${name}`, process.execPath, ['scripts/ops-probe.mjs', base, '--no-token']) } finally { await stop(child) }
      }
      const opsToken = randomBytes(24).toString('hex')
      const { child } = await start('ops-probe.mjs', port, 'mock', { CANONTRACKER_ADMIN_TOKEN: opsToken })
      try { await run('ops-probe.mjs', process.execPath, ['scripts/ops-probe.mjs', base, join(logs, 'ops-probe.mjs-server.log')], { env: { CANONTRACKER_ADMIN_TOKEN: opsToken } }) } finally { await stop(child) }
    }
    {
      // MCP protocol versions (c144): /mcp and /ops/mcp for a 2026-07-28 client (raw HTTP and the SDK client) and for 2025-era clients
      // (2025-11-25, 2025-06-18, 2024-11-05); the probe signs up its own account and uses the ops token for /ops/mcp.
      const opsToken = randomBytes(24).toString('hex')
      const { child } = await start('mcp-protocol-probe.mjs', port, 'mock', { CANONTRACKER_ADMIN_TOKEN: opsToken })
      try { await run('mcp-protocol-probe.mjs', process.execPath, ['scripts/mcp-protocol-probe.mjs', base], { env: { CANONTRACKER_ADMIN_TOKEN: opsToken } }) } finally { await stop(child) }
    }
    {
      // Admin invites (server/utils/admin-users.ts) with sign-up closed: two named tokens and a shared one, throwaway values. Its site
      // admin signs up while the server is still open (it raises plan.free.seats after the SEAT_LIMIT check); the probe reads the
      // mails in <cwd>/.data/mail/ and the server log for tokens and links.
      const t = () => randomBytes(24).toString('hex')
      const tokens = { NUXT_ADMIN_TOKENS: `probe=${t()},other=${t()}`, ADMIN_API_TOKEN: t() }
      const { child, cwd } = await startSiteAdmin('admin-invite-probe.mjs', port, 'mock', 'site-admin@admin-invite-probe.test', { NUXT_SIGNUP_OPEN: 'false', ...tokens })
      try { await run('admin-invite-probe.mjs', process.execPath, ['scripts/admin-invite-probe.mjs', base, cwd, join(logs, 'admin-invite-probe.mjs-again-server.log')], { env: tokens }) } finally { await stop(child) }
    }
    {
      // Review re-run (c139): the owner on the web and the operator's admin token (ops REST + MCP, a throwaway probe= token both
      // sides know). It invites an editor and a viewer into a Free studio, so its site admin raises plan.free.seats first.
      const tokens = { NUXT_ADMIN_TOKENS: `probe=${randomBytes(24).toString('hex')}` }
      const hold = { CANONTRACKER_PROBE_RERUN_HOLD: join(work, 'rerun-review-hold'), CANONTRACKER_PROBE: '1' }
      const { child } = await startSiteAdmin('rerun-review-probe.mjs', port, 'mock', SEATS_ADMIN, { ...tokens, ...hold })
      try {
        await openFreeSeats(SEATS_ADMIN)
        await run('rerun-review-probe.mjs', process.execPath, ['scripts/rerun-review-probe.mjs', base], { env: { ...tokens, ...hold } })
      } finally { await stop(child) }
    }
    {
      // Plans CanonTracker provides (c154): an ops token and Stripe webhooks signed with a throwaway secret; the probe runs the Stripe
      // stand-in the server reads subscriptions from on port+1 (no real Stripe call can leave this machine). Its site admin checks that
      // a site admin's session is no way into the ops API; the probe reads <cwd>/.data for the guest template's studio.
      const opsToken = randomBytes(24).toString('hex')
      const secret = randomBytes(24).toString('hex')
      await free(port + 1)
      const { child, cwd } = await startSiteAdmin('plan-grant-probe.mjs', port, 'mock', 'site-admin@plan-grant-probe.test', { CANONTRACKER_ADMIN_TOKEN: opsToken,
        NUXT_STRIPE_SECRET_KEY: 'sk_test_plan_grant_probe_unused', NUXT_STRIPE_WEBHOOK_SECRET: secret, NUXT_STRIPE_NAMESPACE: 'plan_grant_probe', NUXT_STRIPE_API_BASE: fake })
      try { await run('plan-grant-probe.mjs', process.execPath, ['scripts/plan-grant-probe.mjs', base, String(port + 1), cwd], { env: { CANONTRACKER_ADMIN_TOKEN: opsToken, STRIPE_WEBHOOK_SECRET: secret } }) } finally { await stop(child) }
    }
    {
      // Log mode on a real host (NUXT_SITE_URL not local): nothing is sent, so an admin invite answers mail "none", never "sent".
      const adminToken = randomBytes(24).toString('hex')
      const { child, cwd } = await start('admin-invite-realhost-probe.mjs', port, 'mock', { NUXT_SITE_URL: 'https://canontracker.example', ADMIN_API_TOKEN: adminToken })
      try { await run('admin-invite-realhost-probe.mjs', process.execPath, ['scripts/admin-invite-realhost-probe.mjs', base, cwd], { env: { ADMIN_API_TOKEN: adminToken } }) } finally { await stop(child) }
    }
    const { child, cwd } = await start('merge-fuzz', port)
    try { await run('merge-fuzz', process.execPath, ['scripts/merge-fuzz.mjs', base, join(cwd, '.data/storybible.db'), '74', '100']) } finally { await stop(child) }
    for (const [script, mode] of [['severity-probe.mjs', 'migrate'], ['severity-probe.mjs', 'explicit'], ['image-upload-probe.mjs', 'migrate'], ['entity-types-probe.mjs', 'migrate']]) {
      await free(port + 1)
      await run(`${script}-${mode}`, process.execPath, [`scripts/${script}`, mode, String(port + 1)])
    }
    // Rollback safety: a newer, unmigratable or foreign database is refused unchanged (health 503); an empty one is created.
    await free(port + 1)
    await run('schema-guard-probe.mjs', process.execPath, ['scripts/schema-guard-probe.mjs', String(port + 1)])
    // Billing starts its own server (with a throwaway webhook secret) and a Stripe stand-in on port+1.
    await free(port)
    await free(port + 1)
    await run('billing-probe.mjs', process.execPath, ['scripts/billing-probe.mjs', String(port)])
    // c204's context A/B harness starts its own meta-fake (port+1), the build in live mode (port) and its replay (port+2).
    for (const p of [port, port + 1, port + 2]) await free(p)
    await run('baseline-context-ab-probe.mjs', process.execPath, ['scripts/baseline-context-ab-probe.mjs', String(port)])
    // Sign-ins outlive the browser, a restart and idle days (starts its own server, restarts it with the same and another password).
    await free(port)
    await run('session-probe.mjs', process.execPath, ['scripts/session-probe.mjs', String(port)])
    // Password reset by e-mail (task #804): throwaway log-mode server on port and local slow/failing SMTP stand-in on port+1.
    await free(port)
    await free(port + 1)
    await run('password-reset-probe.mjs', process.execPath, ['scripts/password-reset-probe.mjs', String(port)])
    // The matcher rechecks blocked pending evidence when a deploy reopens the database.
    await free(port)
    await run('short-quote-probe.mjs', process.execPath, ['scripts/short-quote-probe.mjs', String(port)])
    // The guest demo's template is reused across restarts while nothing it is made of changed (starts its own server, six boots).
    await free(port)
    await run('guest-template-reuse-probe.mjs', process.execPath, ['scripts/guest-template-reuse-probe.mjs', String(port)])
    // Stale-bundle chunk errors outside navigation (lazy components, dynamic imports, CSS preloads) reload once and never loop (c216).
    await free(port)
    await run('chunk-reload-probe.mjs', process.execPath, ['scripts/chunk-reload-probe.mjs', String(port)])
    // One large upload must not stop everyone else: other requests keep answering and memory stays flat (starts its own server).
    await free(port)
    await run('upload-responsive-probe.mjs', process.execPath, ['scripts/upload-responsive-probe.mjs', String(port)])
    await run('image-fetch-probe.mjs', process.execPath, ['scripts/image-fetch-probe.mjs'])
  }
  if (part(9)) {
    await free(port + 1)
    const fixture = launch(process.execPath, ['scripts/meta-fake.mjs', String(port + 1)], root, {}, join(logs, 'meta-fake.log'))
    try {
      await ready(fixture, `${fake}/_requests`)
      // c195: this server alone keeps live's old name `meta` (staging and production kv still set it), so the alias stays checked:
      // the probe asserts /api/health says "live", and below its log holds the boot line exactly once.
      const app = await startWithSeats('meta-contract', port, 'meta', SEATS_ADMIN, {}, { CANONTRACKER_PROBE: '1', CANONTRACKER_PROBE_VOICE_RETRY_MS: '50,50,50' })
      try {
        await run('meta-contract-probe.mjs', process.execPath, ['scripts/meta-contract-probe.mjs', base, fake], { env: { METRICS_ADMIN_EMAIL: SEATS_ADMIN } })
        // 4 Dec 2026: an agent's 1.7 KB MCP write must answer in < 2 s while the model takes 31 s (extraction is queued).
        await run('mcp-write-latency-probe.mjs', process.execPath, ['scripts/mcp-write-latency-probe.mjs', base, fake])
        // c168: a background extraction that a switch to reference overtakes stores nothing; a reference first document claims no
        // calendar suggestion. Its recorded-mode half runs in the probe loop above.
        await run('document-role-probe.mjs-meta', process.execPath, ['scripts/document-role-probe.mjs', base, join(app.cwd, '.data/storybible.db'), fake])
        // c168r: a switch back whose queued job a restart cuts; after the restart, setting it as a canon source again reads it.
        await run('document-role-probe.mjs-restart-a', process.execPath, ['scripts/document-role-probe.mjs', base, join(app.cwd, '.data/storybible.db'), fake, 'restart-a'])
      } finally { await stop(app.child) }
      const aliasLines = (await readFile(join(logs, 'meta-contract-again-server.log'), 'utf8')).split('\n').filter(l => l === '[model] NUXT_MODEL_MODE=meta is read as live').length
      if (aliasLines !== 1) { failures.push('model-mode-alias'); console.error(`FAIL model-mode-alias: ${aliasLines} boot lines, expected 1`) } else console.log('PASS model-mode-alias')
      const appAgain = await start('meta-contract', port, 'meta', { NUXT_SITE_ADMINS: app.id }, true)
      try { await run('document-role-probe.mjs-restart-b', process.execPath, ['scripts/document-role-probe.mjs', base, join(app.cwd, '.data/storybible.db'), fake, 'restart-b']) } finally { await stop(appAgain.child) }
      // Project language (c138): detection on the first import, the language rule in each request, re-phrase and confirmed canon
      // wording, expect_project, the editor language route (it invites an editor and a viewer, so seats are raised).
      const lang = await startWithSeats('project-language', port, 'live')
      try {
        await run('project-language-probe.mjs', process.execPath, ['scripts/project-language-probe.mjs', base, fake, join(lang.cwd, '.data/storybible.db')])
        // Published canon lock live half (point 5): translating a locked canon fact stores the translation beside the published original.
        await run('published-lock-probe.mjs-live', process.execPath, ['scripts/published-lock-probe.mjs', base, join(lang.cwd, '.data/storybible.db'), fake])
      } finally { await stop(lang.child) }
      // extract-v10 (c171): the names list from pages and canon only, the cap of 20, the critic's keep no bulk filter, recorded
      // replays at their own version. The critic is off so every model request it counts is an extraction.
      const v10 = await start('extract-v10', port, 'live', { NUXT_CRITIC_EFFORT: 'off' })
      try { await run('extract-v10-probe.mjs', process.execPath, ['scripts/extract-v10-probe.mjs', base, fake, join(v10.cwd, '.data/storybible.db')]) } finally { await stop(v10.child) }
      // Calendar suggestion (c145): on the first import the AI suggests the story calendar, grounded in verified quotes; a person
      // uses or ignores it (it invites a viewer, so seats are raised; its site admin turns the wallet on and resets it). Its
      // recorded-mode half (no call, no suggestion) runs in the probe loop above.
      const cal = await startWithSeats('calendar-suggest', port, 'live', SEATS_ADMIN)
      try { await run('calendar-suggest-probe.mjs-meta', process.execPath, ['scripts/calendar-suggest-probe.mjs', base, fake, join(cal.cwd, '.data/storybible.db')]) } finally { await stop(cal.child) }
      // Entity generation (c182, replaces c169's Create entity): names tick-list, same-person question, pages before facts, the
      // instruction narrows and never adds, update mode's classes, zero duplicates on a second run, MCP, a viewer and the wallet (it
      // invites a viewer, so seats are raised; its site admin turns the wallet on and resets it). Its recorded-mode half (409
      // MODEL_OFFLINE) runs in the probe loop above.
      const ent = await startWithSeats('entity-generation', port, 'live', SEATS_ADMIN)
      try { await run('entity-generation-probe.mjs-meta', process.execPath, ['scripts/entity-generation-probe.mjs', base, fake, join(ent.cwd, '.data/storybible.db')]) } finally { await stop(ent.child) }
      // The Create entity dialog and Review of what it made (c192), in a headless browser at 1280×800 and 390×844: nothing ticked by
      // default, the result's wording from the run's own data (a missing name, an unsupported instruction, suggestions left out),
      // Review filtered by the run and the reader marking the quote's own characters. A SKIP line without Playwright/Chromium.
      const dlg = await start('entity-dialog', port, 'live')
      try { await run('entity-dialog-probe.mjs-meta', process.execPath, ['scripts/entity-dialog-probe.mjs', base, fake, join(dlg.cwd, '.data/storybible.db')]) } finally { await stop(dlg.child) }
      // Site settings on live calls: the saved model and prompt override reach the API, and the trace says +o<hash8>.
      const admin = await startSiteAdmin('admin-settings-live', port, 'live')
      try { await run('admin-settings-probe.mjs-live', process.execPath, ['scripts/admin-settings-probe.mjs', base, fake]) } finally { await stop(admin.child) }
      // Research's web search through aiproxy's POST /v1/search (c177b): NUXT_SEARCH_API=aiproxy, the search connection pointed at a
      // closed port so a run that used it would fail; the fake carries the real search reply. open_page (c177d): the test seam sends the
      // server's page fetches to the fake's /_pages, where the probe puts its own page.
      const rs = await start('research-search', port, 'live', { NUXT_SEARCH_API: 'aiproxy', NUXT_SEARCH_BASE_URL: 'http://localhost:9/v1', NUXT_SEARCH_API_KEY: 'search-key-unused',
        CANONTRACKER_PROBE_PAGES: `${fake}/_pages`, CANONTRACKER_PROBE: '1' })
      try { await run('research-search-probe.mjs', process.execPath, ['scripts/research-search-probe.mjs', base, fake]) } finally { await stop(rs.child) }
      await run('research-replay', process.execPath, ['scripts/research-replay.mjs', fake])
      // Per-entity extraction (c184): an answer repeating the instruction on an unrelated quote is refused by the grounding.
      await run('entity-facts-fake-probe.mjs', process.execPath, ['scripts/entity-facts-fake-probe.mjs', fake])
      // Review re-run crash window (c139): it starts its own live-mode server on the app port, kills it while the critic's reply is
      // held, restarts it on the same database and resumes; counts written with the candidates survive.
      await free(port)
      await run('rerun-review-crash-probe.mjs', process.execPath, ['scripts/rerun-review-crash-probe.mjs', String(port), fake])
      // Metering: each model path's row carries studio, person, usage and the cost the saved prices give (prices need a site admin).
      const meter = await startWithSeats('metering', port, 'live', 'site-admin@metering-probe.test')
      try { await run('metering-probe.mjs', process.execPath, ['scripts/metering-probe.mjs', base, fake, join(meter.cwd, '.data/storybible.db')]) } finally { await stop(meter.child) }
      const answered = await startSiteAdmin('answered-model', port, 'live', 'site-admin@answered-model-probe.test')
      try { await run('answered-model-probe.mjs', process.execPath, ['scripts/answered-model-probe.mjs', base, fake, join(answered.cwd, '.data/storybible.db')]) } finally { await stop(answered.child) }
      // The AI wallet (off by default; the probe prices the text model and turns it on as a site admin): live calls that cost something, a signed top-up webhook (throwaway secret; the Stripe API base points at a
      // closed port, so no Stripe call can leave this machine), e-mail confirmation read from the server's mail log.
      const secret = randomBytes(24).toString('hex')
      const wallet = await startSiteAdmin('wallet', port, 'live', 'site-admin@wallet-probe.test', {
        NUXT_STRIPE_SECRET_KEY: 'sk_test_wallet_probe_unused', NUXT_STRIPE_WEBHOOK_SECRET: secret, NUXT_STRIPE_NAMESPACE: 'wallet_probe', NUXT_STRIPE_API_BASE: 'http://localhost:9' })
      try { await run('wallet-probe.mjs', process.execPath, ['scripts/wallet-probe.mjs', base, fake, join(wallet.cwd, '.data/storybible.db')], { env: { STRIPE_WEBHOOK_SECRET: secret } }) } finally { await stop(wallet.child) }
      // The model catalog (c163): prices from the AI connection's /models with no price.* row (wallet on), the Test call, a model
      // the connection allows after the last check priced on its first call; then a restart while the fake's /models answers 500:
      // still priced from the persisted list; an override field by field; an image price the connection sends later used on the
      // first image call; Meta's plain list leaves the model unpriced (MODEL_UNPRICED with the wallet on, price_missing with it off).
      const catalog = await startSiteAdmin('model-catalog', port, 'live', 'site-admin@model-catalog-probe.test')
      const catalogDb = join(catalog.cwd, '.data/storybible.db')
      try { await run('model-catalog-probe.mjs', process.execPath, ['scripts/model-catalog-probe.mjs', base, fake, catalogDb]) } finally { await stop(catalog.child) }
      const restarted = await start('model-catalog', port, 'live', { NUXT_SITE_ADMINS: catalog.id }, true)
      try { await run('model-catalog-probe.mjs-after-restart', process.execPath, ['scripts/model-catalog-probe.mjs', base, fake, catalogDb, 'after-restart']) } finally { await stop(restarted.child) }
      // Customers never read the operator's detail (c153): a site admin triggers the AI failures that get stored (background extraction,
      // conversation errors, an Ask answer) and live requests; a viewer, an editor and an editor's MCP token read only the plain line.
      // Three ways AI can be unavailable: no provider key, a model without a price (wallet on), a provider that can't be reached.
      for (const [phase, extra] of [['nokey', { NUXT_META_API_KEY: '' }], ['unpriced', {}], ['unreachable', { NUXT_META_BASE_URL: 'http://localhost:9/v1' }]]) {
        const server = await startWithSeats(`operator-text-${phase}`, port, 'live', SEATS_ADMIN, {}, extra)
        try { await run(`operator-text-probe.mjs-${phase}`, process.execPath, ['scripts/operator-text-probe.mjs', base, phase], { env: { OPERATOR_ADMIN_EMAIL: SEATS_ADMIN } }) } finally { await stop(server.child) }
      }
    } finally { await stop(fixture) }
  }
} catch (error) {
  console.error(error.message)
  if (!failures.length) failures.push(error.message)
} finally {
  for (const child of children) await stop(child)
}
await cleanWork()
if (failures.length) {
  console.error(`Checks failed: ${failures.join(', ')}. Logs: ${logs}${process.env.CHECK_KEEP === '1' ? ` (isolated data kept in ${work})` : ' (CHECK_KEEP=1 keeps the isolated data)'}`)
  process.exitCode = 1
} else if (process.env.CHECK_KEEP === '1') {
  console.log(`All checks passed. Logs: ${logs} (CHECK_KEEP=1: isolated data kept in ${work})`)
} else {
  await rm(work, { recursive: true, force: true }) // a green run leaves nothing in the temp dir; a failed one keeps logs/
  console.log(`${only ? `Part ${only} of ${PARTS}: a` : 'A'}ll checks passed (run folder removed).`)
}
