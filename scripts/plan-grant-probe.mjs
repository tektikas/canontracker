// Plans CanonTracker provides without Stripe (card c154, server/utils/plan-grants.ts), against a running server:
//   CANONTRACKER_ADMIN_TOKEN=<t> STRIPE_WEBHOOK_SECRET=<s> node scripts/plan-grant-probe.mjs <url> <stand-in port> <server cwd>
// The server runs (mock mode) with the same CANONTRACKER_ADMIN_TOKEN and NUXT_STRIPE_WEBHOOK_SECRET, NUXT_STRIPE_SECRET_KEY=<any
// sk_test_…>, NUXT_STRIPE_NAMESPACE=plan_grant_probe and NUXT_STRIPE_API_BASE=http://localhost:<stand-in port>: the probe runs a
// small Stripe stand-in there (GET /v1/subscriptions/<id>, the only call the webhook makes) and signs events as Stripe does. No
// real Stripe account, key or network is used. Its site admin site-admin@plan-grant-probe.test (password "correct horse battery
// staple") is listed in NUXT_SITE_ADMINS: sign it up first (the probe prints its id when it isn't listed). <server cwd> is read
// (read-only) for the guest template's studio id. scripts/check-all.mjs sets all of it up with throwaway values.
// 1. Free studio: plan free, one seat, inviting refused (SEAT_LIMIT).
// 2. Ops auth: no / wrong token 401, a site admin's session cookie 401, a project token (sb_…) 403 NOT_ADMIN; the project /mcp
//    has no plan tool.
// 3. Refusals: missing reason, unknown plan, a past or impossible ends_at 400; unknown studio 404; a demo studio 400 BAD_STUDIO;
//    the guest template's studio 400 BAD_STUDIO; free without a grant 409 NO_GRANT. Nothing changed by them.
// 4. Grant Team (REST, until a date): /api/billing plan team, source grant, provided { plan, until }, seats 5; /api/me says team;
//    inviting a 2nd member works and they join. Checkout for Team and for Individual, and a 2x add-on (c166): 409 PLAN_PROVIDED.
// 5. Webhook replay: a Stripe Individual subscription arrives (checkout.session.completed), goes past_due, is deleted, an event is
//    delivered twice: the subscriptions row follows Stripe, the grant row (id, plan, ends_at) never moves, the plan stays Team.
// 6. MCP: list_studio_plans, set_studio_plan team (replaces the grant, open-ended), then free: back to Free; the member stays,
//    inviting is refused again. A Stripe Team subscription beats an Individual grant (source stripe), and set_studio_plan and
//    list_studio_plans warn that Stripe still charges for it. A grant that runs out
//    (ends_at a few seconds ahead) gives the plan back by itself; ending it afterwards is NO_GRANT.
// 7. Audit: admin_audit plan.granted / plan.grant_ended with studio, plan, reason, ends_at, previous plan (via api and mcp);
//    the studio's history has billing.plan_granted / billing.plan_grant_ended by "CanonTracker", without the reason.
import { createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const standInPort = Number(process.argv[3])
const cwd = process.argv[4] ?? ''
const token = process.env.CANONTRACKER_ADMIN_TOKEN ?? ''
const secret = process.env.STRIPE_WEBHOOK_SECRET ?? ''
if (!base || !Number.isInteger(standInPort) || token.length < 32 || !secret || !cwd)
  throw new Error('Usage: CANONTRACKER_ADMIN_TOKEN=<32+ chars> STRIPE_WEBHOOK_SECRET=<server\'s> node scripts/plan-grant-probe.mjs <url> <stand-in port> <server cwd>')
const SITE_ADMIN = 'site-admin@plan-grant-probe.test'
const sqlOne = (q, ...a) => { const d = new DatabaseSync(join(cwd, '.data', 'storybible.db'), { readOnly: true, timeout: 5000 }); try { return d.prepare(q).get(...a) } finally { d.close() } }
const NS = 'plan_grant_probe'
const run = Date.now().toString(36)
const AUTH = `Bearer ${token}`

let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== '' ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)})` : ''}`)
  return ok
}
const net = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
let host = 1
const freshIp = () => `${net}.${host++}`
async function parse(res) {
  const text = await res.text()
  try { return JSON.parse(text) } catch { return text }
}
function client() {
  let cookie = ''
  const ip = freshIp()
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie, 'x-forwarded-for': ip }, body: body === undefined ? undefined : JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    return { status: res.status, data: await parse(res) }
  }
}
const ops = async (path, { method = 'GET', body, auth = AUTH } = {}) => {
  const res = await fetch(base + path, { method, headers: { 'x-forwarded-for': freshIp(), ...(auth ? { authorization: auth } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, data: await parse(res) }
}
const code = r => r.data?.statusMessage ?? r.data?.data?.code
async function account(name, studioName) {
  const c = client()
  const s = await c('/api/auth/signup', { method: 'POST', body: { name, email: `${name.toLowerCase()}-${run}@plan-grant-probe.test`, password: 'correct horse battery' } })
  if (s.status !== 200) throw new Error(`signup ${name}: ${s.status} ${JSON.stringify(s.data)}`)
  let studio = null
  if (studioName) {
    studio = (await c('/api/studios', { method: 'POST', body: { name: studioName } })).data
    const p = await c('/api/projects', { method: 'POST', body: { auto_extract: true, name: `${studioName} project`, studio_id: studio.id, medium: 'game' } })
    if (p.status !== 200) throw new Error(`project for ${name}: ${p.status}`)
  }
  c.studio = studio
  return c
}

// ---------- Stripe stand-in: the subscriptions the webhook reads back ----------
const subs = new Map()
const stripeCalls = []
const unix = () => Math.floor(Date.now() / 1000)
const standIn = createServer((req, res) => {
  stripeCalls.push(`${req.method} ${req.url}`)
  const m = /^\/v1\/subscriptions\/([^/?]+)/.exec(req.url ?? '')
  const s = m && req.method === 'GET' ? subs.get(decodeURIComponent(m[1])) : undefined
  res.setHeader('content-type', 'application/json')
  if (!s) { res.statusCode = 404; res.end(JSON.stringify({ error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such object' } })); return }
  res.end(JSON.stringify({ id: s.id, object: 'subscription', customer: s.customer, status: s.status, cancel_at_period_end: false, canceled_at: s.status === 'canceled' ? unix() : null,
    ended_at: s.status === 'canceled' ? unix() : null, metadata: s.metadata,
    items: { data: [{ price: { id: `price_${s.plan}`, lookup_key: `canontracker_${NS}_${s.plan}_monthly`, product: `canontracker_${NS}_${s.plan}` }, current_period_start: s.start, current_period_end: s.end }] } }))
})
await new Promise((resolve, reject) => { standIn.once('error', reject); standIn.listen(standInPort, 'localhost', resolve) })
let evSeq = 0
async function deliver(type, object, id = `evt_pg_${run}_${++evSeq}`) {
  const body = JSON.stringify({ id, object: 'event', type, created: unix(), livemode: false, data: { object } })
  const t = unix()
  const res = await fetch(`${base}/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}` }, body })
  return { status: res.status, data: await parse(res), id }
}
const subObject = s => ({ id: s.id, object: 'subscription', customer: s.customer, status: s.status, metadata: s.metadata })

const clients = []
async function mcpAt(path, secretToken) {
  const c = new Client({ name: 'plan-grant-probe', version: '1' })
  clients.push(c)
  await c.connect(new StreamableHTTPClientTransport(new URL(base + path), { requestInit: { headers: { authorization: `Bearer ${secretToken}`, 'x-forwarded-for': freshIp() } } }))
  return c
}
const tool = async (c, name, args) => {
  const r = await c.callTool({ name, arguments: args })
  const text = r.content?.[0]?.text ?? ''
  let data
  try { data = JSON.parse(text) } catch { data = text }
  return { error: r.isError === true, data }
}

try {
  // ---------- 1. Free ----------
  const ada = await account('Ada', `Grant Studio ${run}`)
  const ben = await account('Ben')
  const studioId = ada.studio.id
  const b0 = (await ada('/api/billing')).data
  check('Free studio: plan free, source free, nothing provided, one seat', b0.plan === 'free' && b0.source === 'free' && b0.provided === null && b0.subscription === null && b0.seats?.limit === 1, { plan: b0.plan, source: b0.source, provided: b0.provided, seats: b0.seats })
  const inv0 = await ada('/api/team/invites', { method: 'POST', body: { role: 'editor', days: 7 } })
  check('Free: inviting a second member is refused (SEAT_LIMIT)', inv0.status === 409 && code(inv0) === 'SEAT_LIMIT', [inv0.status, code(inv0)])

  // ---------- 2. Ops auth; the project /mcp ----------
  const body = { studio_id: studioId, plan: 'team', reason: 'probe' }
  check('no token: 401', (await ops('/api/ops/studios/plan', { method: 'POST', body, auth: null })).status === 401)
  check('wrong token: 401', (await ops('/api/ops/studios/plan', { auth: `Bearer ${'z'.repeat(40)}` })).status === 401)
  const admin = client()
  let signedIn = await admin('/api/auth/login', { method: 'POST', body: { email: SITE_ADMIN, password: 'correct horse battery staple' } })
  if (signedIn.status !== 200) signedIn = await admin('/api/auth/signup', { method: 'POST', body: { name: 'Site Admin', email: SITE_ADMIN, password: 'correct horse battery staple' } })
  const adminMe = (await admin('/api/me')).data
  if (!check('the probe\'s site admin is listed in NUXT_SITE_ADMINS', adminMe?.user?.site_admin === true, `list ${adminMe?.user?.id} and restart the server`)) throw new Error('site admin not listed')
  for (const [method, b] of [['GET', undefined], ['POST', body]]) {
    const r = await admin('/api/ops/studios/plan', { method, body: b })
    check(`a site admin's session cookie: ${method} 401`, r.status === 401, [r.status, code(r)])
  }
  const sb = (await ada('/api/agent-tokens', { method: 'POST', body: { name: 'probe agent', level: 'full' } })).data
  const sbSecret = sb.secret ?? sb.token
  const asProject = await ops('/api/ops/studios/plan', { method: 'POST', body, auth: `Bearer ${sbSecret}` })
  check('a project token (sb_…): 403 NOT_ADMIN on the ops API', asProject.status === 403 && code(asProject) === 'NOT_ADMIN', [asProject.status, code(asProject)])
  const projectMcp = await mcpAt('/mcp', sbSecret)
  const projectTools = (await projectMcp.listTools()).tools.map(t => t.name)
  check('the project /mcp has no plan tool', projectTools.length > 30 && !projectTools.some(n => /plan|grant/i.test(n)), projectTools.filter(n => /plan|grant/i.test(n)))
  check('…and set_studio_plan is not callable there', (await projectMcp.callTool({ name: 'set_studio_plan', arguments: body }).catch(e => ({ isError: true, e }))).isError === true)
  check('…the plan is still Free', (await ada('/api/billing')).data.plan === 'free')

  // ---------- 3. Refusals ----------
  const year = new Date().getUTCFullYear()
  for (const [label, b, status, c] of [
    ['no reason', { studio_id: studioId, plan: 'team' }, 400, 'BAD_INPUT'],
    ['a blank reason', { studio_id: studioId, plan: 'team', reason: '   ' }, 400, 'BAD_INPUT'],
    ['an unknown plan', { studio_id: studioId, plan: 'enterprise', reason: 'x' }, 400, 'BAD_INPUT'],
    ['ends_at in the past', { studio_id: studioId, plan: 'team', reason: 'x', ends_at: '2020-01-01' }, 400, 'BAD_INPUT'],
    ['ends_at not a real date', { studio_id: studioId, plan: 'team', reason: 'x', ends_at: `${year + 1}-02-30` }, 400, 'BAD_INPUT'],
    ['ends_at not a date', { studio_id: studioId, plan: 'team', reason: 'x', ends_at: 'next year' }, 400, 'BAD_INPUT'],
    ['free with ends_at', { studio_id: studioId, plan: 'free', reason: 'x', ends_at: `${year + 1}-01-01` }, 400, 'BAD_INPUT'],
    ['an unknown studio', { studio_id: 'std_0000000000000000', plan: 'team', reason: 'x' }, 404, 'NOT_FOUND'],
    ['free with no grant', { studio_id: studioId, plan: 'free', reason: 'x' }, 409, 'NO_GRANT'],
  ]) {
    const r = await ops('/api/ops/studios/plan', { method: 'POST', body: b })
    check(`refused: ${label} → ${status} ${c}`, r.status === status && code(r) === c, [r.status, code(r), r.data?.message])
  }
  const guest = client()
  const g = await guest('/api/auth/guest', { method: 'POST' })
  const guestStudio = (await guest('/api/me')).data?.current?.studio?.id
  const gr = await ops('/api/ops/studios/plan', { method: 'POST', body: { studio_id: guestStudio, plan: 'team', reason: 'x' } })
  check('a demo (guest) studio: 400 BAD_STUDIO', g.status === 200 && !!guestStudio && gr.status === 400 && code(gr) === 'BAD_STUDIO', [g.status, guestStudio, gr.status, code(gr)])
  const listGuest = await ops(`/api/ops/studios/plan?studio_id=${guestStudio}`)
  check('list_studio_plans leaves demo studios out', listGuest.status === 200 && listGuest.data.studios.length === 0, listGuest.data)
  // The guest template (built once per process; the guest above waited for it): its own studio, created by a template-…@demo.invalid user.
  const templateStudio = sqlOne(`select s.id from studios s join users u on u.id = s.created_by where u.email like 'template-%@demo.invalid' order by s.created_at desc limit 1`)?.id
  const tr = await ops('/api/ops/studios/plan', { method: 'POST', body: { studio_id: templateStudio, plan: 'team', reason: 'x' } })
  check('the guest template\'s studio: 400 BAD_STUDIO', !!templateStudio && tr.status === 400 && code(tr) === 'BAD_STUDIO', [templateStudio, tr.status, code(tr)])
  check('…and no grant row for it', sqlOne('select count(*) n from plan_grants where studio_id = ?', templateStudio ?? '')?.n === 0)
  check('the refusals changed nothing', (await ada('/api/billing')).data.plan === 'free')

  // ---------- 4. Grant Team over REST ----------
  const until = `${year + 1}-06-30`
  const granted = await ops('/api/ops/studios/plan', { method: 'POST', body: { studio_id: studioId, plan: 'team', reason: 'Internal studio', ends_at: until } })
  const grant1 = granted.data?.grant
  check('grant Team: 200, plan team from the grant, until the given day', granted.status === 200 && granted.data.plan === 'team' && granted.data.source === 'grant' && grant1?.plan === 'team'
    && grant1?.until === until && grant1?.ends_at === `${year + 1}-07-01T00:00:00.000Z` && grant1?.granted_by === 'admin token' && grant1?.via === 'api' && granted.data.previous?.plan === 'free', granted.data)
  const b1 = (await ada('/api/billing')).data
  check('/api/billing: team, source grant, provided { team, until }, no subscription, 5 seats', b1.plan === 'team' && b1.source === 'grant' && b1.provided?.plan === 'team' && b1.provided?.until === until
    && b1.subscription === null && b1.status === null && b1.seats?.limit === 5, { plan: b1.plan, source: b1.source, provided: b1.provided, seats: b1.seats })
  check('/api/me: billing.plan team', (await ada('/api/me')).data?.current?.billing?.plan === 'team')
  const inv1 = await ada('/api/team/invites', { method: 'POST', body: { role: 'editor', days: 7 } })
  const joined = inv1.status === 200 ? await ben(`/api/invites/${inv1.data.token}/accept`, { method: 'POST' }) : inv1
  check('Team by grant: inviting a second member works and they join', inv1.status === 200 && joined.status === 200, [inv1.status, joined.status, code(joined)])
  check('…two members now', (await ada('/api/billing')).data.seats?.members === 2)
  for (const plan of ['team', 'individual']) {
    const co = await ada('/api/billing/checkout', { method: 'POST', body: { plan } })
    check(`Checkout for ${plan} under a Team grant: 409 PLAN_PROVIDED`, co.status === 409 && code(co) === 'PLAN_PROVIDED' && /provides this studio’s Team plan/.test(co.data?.message ?? ''), [co.status, code(co), co.data?.message])
  }
  // c166: Team's 2x / 5x add-on is a second item on a Stripe subscription; a granted plan has none, so none is offered or sold.
  const addonTry = await ada('/api/billing/addon', { method: 'POST', body: { multiplier: 2 } })
  check('A 2x add-on under a Team grant: 409 PLAN_PROVIDED', addonTry.status === 409 && code(addonTry) === 'PLAN_PROVIDED', [addonTry.status, code(addonTry)])
  const grantWallet = (await ada('/api/billing/wallet')).data
  check('…no add-on on /api/billing or the wallet (multiplier 1, not offered)', (await ada('/api/billing')).data.addon === null && grantWallet.multiplier === 1 && grantWallet.addon_offered === false, [(await ada('/api/billing')).data.addon, grantWallet.multiplier, grantWallet.addon_offered])
  check('…and Stripe was never called', stripeCalls.length === 0, stripeCalls)

  // ---------- 5. Webhook replay never touches the grant ----------
  const grantRow = async () => (await ops(`/api/ops/studios/plan?studio_id=${studioId}`)).data?.studios?.[0]
  const before = await grantRow()
  const meta = { app: 'canontracker', ns: NS, studio_id: studioId, plan: 'individual' }
  const s1 = { id: `sub_pg_${run}_1`, customer: `cus_pg_${run}`, status: 'active', plan: 'individual', start: unix(), end: unix() + 30 * 86400, metadata: meta }
  subs.set(s1.id, s1)
  const completed = await deliver('checkout.session.completed', { id: `cs_pg_${run}`, object: 'checkout.session', mode: 'subscription', customer: s1.customer, subscription: s1.id, metadata: meta, client_reference_id: studioId })
  const r1 = await grantRow()
  const b2 = (await ada('/api/billing')).data
  check('webhook: a Stripe Individual subscription is recorded', completed.status === 200 && completed.data?.result === 'individual active' && r1?.subscription?.plan === 'individual' && r1?.subscription?.status === 'active', [completed.status, completed.data, r1?.subscription])
  check('…a better grant over Stripe Individual: no warning', r1 && !('warning' in r1), r1?.warning)
  check('…the grant row is unchanged (id, plan, ends_at) and the plan stays Team, provided', JSON.stringify(r1?.grant) === JSON.stringify(before?.grant) && r1?.plan === 'team' && r1?.source === 'grant'
    && b2.plan === 'team' && b2.provided?.plan === 'team' && b2.subscription?.plan === 'individual', { grant: r1?.grant, before: before?.grant, plan: b2.plan, sub: b2.subscription })
  const again = await deliver('checkout.session.completed', { id: `cs_pg_${run}`, object: 'checkout.session', mode: 'subscription', customer: s1.customer, subscription: s1.id, metadata: meta }, completed.id)
  check('the same event again: a duplicate, grant unchanged', again.status === 200 && again.data?.duplicate === true && JSON.stringify((await grantRow())?.grant) === JSON.stringify(before?.grant), again.data)
  s1.status = 'past_due'
  const due = await deliver('customer.subscription.updated', subObject(s1))
  const b3 = (await ada('/api/billing')).data
  check('webhook: past_due recorded; still Team by grant, grant unchanged', due.status === 200 && b3.subscription?.status === 'past_due' && b3.plan === 'team' && b3.source === 'grant' && JSON.stringify((await grantRow())?.grant) === JSON.stringify(before?.grant), [due.data, b3.subscription, b3.plan])
  s1.status = 'canceled'
  const del = await deliver('customer.subscription.deleted', subObject(s1))
  const r3 = await grantRow()
  check('webhook: deleted → no Stripe subscription; the grant still gives Team', del.status === 200 && r3?.subscription === null && r3?.plan === 'team' && JSON.stringify(r3?.grant) === JSON.stringify(before?.grant), [del.data, r3])
  check('the stand-in was only ever read (GET /v1/subscriptions/…)', stripeCalls.length > 0 && stripeCalls.every(c => c.startsWith(`GET /v1/subscriptions/${s1.id}`)), stripeCalls)

  // ---------- 6. Ops MCP ----------
  const opsMcp = await mcpAt('/ops/mcp', token)
  const tools = (await opsMcp.listTools()).tools
  const byName = Object.fromEntries(tools.map(t => [t.name, t]))
  check('ops MCP lists set_studio_plan (a write) and list_studio_plans (read-only)', byName.set_studio_plan?.annotations?.readOnlyHint === false && byName.list_studio_plans?.annotations?.readOnlyHint === true
    && /Example/.test(byName.set_studio_plan?.description ?? '') && /set_studio_plan/.test(opsMcp.getInstructions() ?? ''), tools.map(t => t.name))
  const listed = await tool(opsMcp, 'list_studio_plans', { q: `grant studio ${run}` })
  const entry = listed.data?.studios?.[0]
  check('list_studio_plans by name: this studio, Team from the grant, its owner, seats', !listed.error && listed.data.studios.length === 1 && entry.id === studioId && entry.plan === 'team' && entry.source === 'grant'
    && entry.grant?.reason === 'Internal studio' && entry.owners?.[0] === `ada-${run}@plan-grant-probe.test` && entry.seats?.members === 2 && entry.seats?.limit === 5, listed.data)
  const byOwner = await tool(opsMcp, 'list_studio_plans', { q: `ada-${run}@` })
  check('list_studio_plans by owner e-mail finds it', byOwner.data?.studios?.some(s => s.id === studioId), byOwner.data?.studios?.map(s => s.name))
  const badMcp = await tool(opsMcp, 'set_studio_plan', { studio_id: studioId, plan: 'team', reason: '' })
  check('set_studio_plan without a reason: BAD_INPUT error result', badMcp.error && badMcp.data?.error?.code === 'BAD_INPUT', badMcp.data)
  const replaced = await tool(opsMcp, 'set_studio_plan', { studio_id: studioId, plan: 'team', reason: 'Internal studio, open-ended' })
  check('set_studio_plan team again: a new open-ended grant replaces the old one', !replaced.error && replaced.data.plan === 'team' && replaced.data.grant?.id !== grant1?.id && replaced.data.grant?.ends_at === null && replaced.data.grant?.via === 'mcp', replaced.data)
  check('…/api/billing: provided, no end date', (await ada('/api/billing')).data.provided?.until === null)
  const endedR = await tool(opsMcp, 'set_studio_plan', { studio_id: studioId, plan: 'free', reason: 'Probe done' })
  check('set_studio_plan free: the grant ends, the studio is on Free', !endedR.error && endedR.data.plan === 'free' && endedR.data.source === 'free' && endedR.data.grant === null && endedR.data.ended?.id === replaced.data.grant?.id, endedR.data)
  const b4 = (await ada('/api/billing')).data
  check('/api/billing: free, nothing provided, 1 seat, both members kept', b4.plan === 'free' && b4.provided === null && b4.seats?.limit === 1 && b4.seats?.members === 2, { plan: b4.plan, provided: b4.provided, seats: b4.seats })
  check('the member still belongs to the studio', (await ben('/api/me')).data?.studios?.some(s => s.id === studioId))
  const inv2 = await ada('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 7 } })
  check('inviting is refused again (SEAT_LIMIT)', inv2.status === 409 && code(inv2) === 'SEAT_LIMIT', [inv2.status, code(inv2)])
  const noGrant = await tool(opsMcp, 'set_studio_plan', { studio_id: studioId, plan: 'free', reason: 'again' })
  check('ending it again: NO_GRANT', noGrant.error && noGrant.data?.error?.code === 'NO_GRANT', noGrant.data)

  // A better Stripe plan wins over a grant; the grant is still there underneath.
  const s2 = { id: `sub_pg_${run}_2`, customer: s1.customer, status: 'active', plan: 'team', start: unix(), end: unix() + 30 * 86400, metadata: { ...meta, plan: 'team' } }
  subs.set(s2.id, s2)
  await deliver('customer.subscription.created', subObject(s2))
  const ind = await ops('/api/ops/studios/plan', { method: 'POST', body: { studio_id: studioId, plan: 'individual', reason: 'Beta tester' } })
  const b5 = (await ada('/api/billing')).data
  check('Individual grant under a Stripe Team subscription: plan team from Stripe, nothing shown as provided', ind.status === 200 && ind.data.source === 'stripe' && ind.data.grant?.plan === 'individual' && b5.plan === 'team' && b5.source === 'stripe' && b5.provided === null, [ind.data, b5.plan, b5.source])
  const charged = 'Stripe still charges this studio for Team; the grant doesn\'t cancel it.'
  const listedInd = await tool(opsMcp, 'list_studio_plans', { studio_id: studioId })
  check('…set_studio_plan and list_studio_plans warn that Stripe still charges for Team', ind.data.warning === charged && listedInd.data?.studios?.[0]?.warning === charged, [ind.data.warning, listedInd.data?.studios?.[0]?.warning])
  const coInd = await ada('/api/billing/checkout', { method: 'POST', body: { plan: 'individual' } })
  check('…Checkout for Individual: PLAN_PROVIDED', coInd.status === 409 && code(coInd) === 'PLAN_PROVIDED', [coInd.status, code(coInd)])
  s2.status = 'canceled'
  await deliver('customer.subscription.deleted', subObject(s2))
  const b6 = (await ada('/api/billing')).data
  check('Stripe Team ends: the Individual grant gives the plan', b6.plan === 'individual' && b6.source === 'grant' && b6.provided?.plan === 'individual', [b6.plan, b6.source])
  await ops('/api/ops/studios/plan', { method: 'POST', body: { studio_id: studioId, plan: 'free', reason: 'Beta over' } })

  // A grant that runs out by itself.
  const soon = new Date(Date.now() + 3000).toISOString()
  const short = await ops('/api/ops/studios/plan', { method: 'POST', body: { studio_id: studioId, plan: 'team', reason: 'Three seconds', ends_at: soon } })
  check('a grant ending in 3 s: Team now', short.status === 200 && (await ada('/api/billing')).data.plan === 'team', short.data)
  await delay(3500)
  const b7 = (await ada('/api/billing')).data
  check('…after it ran out: Free again, without anyone ending it', b7.plan === 'free' && b7.provided === null && b7.seats?.limit === 1, [b7.plan, b7.provided])
  const late = await ops('/api/ops/studios/plan', { method: 'POST', body: { studio_id: studioId, plan: 'free', reason: 'late' } })
  check('…ending a grant that ran out: NO_GRANT', late.status === 409 && code(late) === 'NO_GRANT', [late.status, code(late)])

  // ---------- 7. Audit ----------
  const audit = (await ops('/api/ops/audit?limit=50')).data?.entries?.filter(e => e.detail?.studio_id === studioId) ?? []
  const firstGrant = audit.find(e => e.action === 'plan.granted' && e.detail.grant_id === grant1?.id)
  check('admin_audit plan.granted: actor, via api, studio, plan, reason, ends_at, previous plan', !!firstGrant && firstGrant.actor === 'admin token' && firstGrant.via === 'api' && firstGrant.detail.studio_name === `Grant Studio ${run}`
    && firstGrant.detail.granted_plan === 'team' && firstGrant.detail.reason === 'Internal studio' && firstGrant.detail.ends_at === grant1?.ends_at && firstGrant.detail.previous_plan === 'free' && firstGrant.target_email === null, firstGrant)
  const replacedA = audit.find(e => e.action === 'plan.granted' && e.via === 'mcp')
  check('admin_audit: the MCP grant names the grant it replaced', replacedA?.detail?.replaced_grant === grant1?.id && replacedA?.detail?.previous_plan === 'team', replacedA?.detail)
  const endedA = audit.find(e => e.action === 'plan.grant_ended' && e.via === 'mcp')
  check('admin_audit plan.grant_ended: reason, ended plan, previous plan, the plan after', endedA?.detail?.reason === 'Probe done' && endedA?.detail?.ended_plan === 'team' && endedA?.detail?.previous_plan === 'team' && endedA?.detail?.plan === 'free', endedA?.detail)
  check('admin_audit: 4 grants and 2 ends for this studio (refusals and the run-out grant’s expiry wrote nothing)', audit.filter(e => e.action === 'plan.granted').length === 4 && audit.filter(e => e.action === 'plan.grant_ended').length === 2, audit.map(e => e.action))
  const trail = (await ada('/api/audit')).data
  const studioEvents = Array.isArray(trail) ? trail.filter(e => e.event_type.startsWith('billing.plan_')) : []
  check('the studio’s history: billing.plan_granted ×4 and billing.plan_grant_ended ×2, by CanonTracker', studioEvents.filter(e => e.event_type === 'billing.plan_granted').length === 4
    && studioEvents.filter(e => e.event_type === 'billing.plan_grant_ended').length === 2 && studioEvents.every(e => e.actor === 'system' && e.actor_name === 'CanonTracker'), studioEvents.map(e => [e.event_type, e.actor]))
  const firstEvent = studioEvents.find(e => e.event_type === 'billing.plan_granted' && e.detail?.until === until)
  check('…with plan, until and the plan before, never the reason or the token', firstEvent?.detail?.plan === 'team' && firstEvent?.detail?.until === until && firstEvent?.detail?.was === 'free'
    && !studioEvents.some(e => /Internal studio|Probe done|Beta|admin token/.test(JSON.stringify(e.detail))), firstEvent?.detail)
  check('the member sees the same history (every member reads it)', ((await ben('/api/audit')).data ?? []).filter?.(e => e.event_type.startsWith('billing.plan_')).length === 6)
} finally {
  for (const c of clients) await c.close().catch(() => {})
  standIn.close()
}

console.log(failures ? `\n${failures} check(s) failed` : '\nplan-grant probe: all checks passed')
process.exit(failures ? 1 : 0)
