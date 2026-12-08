// Customers never read the operator's detail, whoever triggered the run. node scripts/operator-text-probe.mjs <url> nokey|unpriced|unreachable
//
// A site admin on the web may read why AI is not available (a missing provider key, a model without a price, the provider's own
// error). What they trigger can be STORED where everyone in the project reads it later: the background extraction row and its audit
// event, a conversation's error part, a canon answer's model_error. This probe has a site admin trigger each of them, then checks
// that a viewer, an editor and an editor's MCP token read only the plain line, and that the live answers differ by person:
// the site admin's own failed request carries the detail, a member's and an agent's carry the plain line (same code).
//
// The server runs in live mode and its site admin is listed in NUXT_SITE_ADMINS (check-all starts it; its admin raised plan.free.seats):
//   nokey       NUXT_META_API_KEY empty                      -> 503 MODEL_NOT_CONFIGURED
//   unpriced    key set, wallet on, the text model unpriced  -> 503 MODEL_UNPRICED
//   unreachable key set, the provider's address refuses      -> 503 MODEL_UNAVAILABLE (its socket error is the detail)
// OPERATOR_ADMIN_EMAIL names the site admin (default: check-all's seats admin). Throwaway accounts only; nothing leaves this machine.
import assert from 'node:assert/strict'

const [base, phase] = process.argv.slice(2)
const PHASES = {
  nokey: { code: 'MODEL_NOT_CONFIGURED', detail: /key isn’t set/, plain: /^AI isn’t available right now\. It should be back shortly\.$/ },
  unpriced: { code: 'MODEL_UNPRICED', detail: /Site settings/, plain: /^AI isn’t available right now\. It should be back shortly\.$/ },
  unreachable: { code: 'MODEL_UNAVAILABLE', detail: /could not reach the AI provider/, plain: /the AI service isn’t available right now/ },
}
const want = PHASES[phase]
if (!base || !want) { console.error('usage: node scripts/operator-text-probe.mjs <url> nokey|unpriced|unreachable'); process.exit(2) }
const EMAIL = process.env.OPERATOR_ADMIN_EMAIL ?? 'site-admin@check-seats.test'
const PASSWORD = 'correct horse battery staple'
// Whatever tells a customer how the server is set up, or what the provider answered.
const LEAK = /Site settings|\/admin\/settings|NUXT_|deployment\/README|muse-|AI provider|ECONNREFUSED|localhost|127\.0\.0\.1|isn’t set on this server|operator setting/i

let failed = 0
const check = (label, ok, shown) => {
  if (ok) console.log(`ok   ${label}`)
  else { failed++; console.error(`FAIL ${label}${shown === undefined ? '' : `: ${typeof shown === 'string' ? shown : JSON.stringify(shown)}`}`) }
}
function client() {
  let cookie = ''
  return async (path, { method = 'GET', body, form } = {}) => {
    const headers = form ? { cookie } : { 'content-type': 'application/json', cookie }
    const res = await fetch(base + path, { method, headers, body: form ?? (body && JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const upload = (name, text) => { const f = new FormData(); f.append('files', new Blob([text], { type: 'text/markdown' }), name); f.append('background', '1'); return { form: f, method: 'POST' } }
async function settle(c, id) {
  for (let i = 0; i < 300; i++) {
    const row = (await c('/api/extractions')).data.find?.(r => r.document_id === id)
    if (row && (row.status === 'done' || row.status === 'failed')) return row
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('the extraction did not settle')
}
const run = Date.now().toString(36)

// ---------- People: a site admin, an editor (with an agent token) and a viewer in one studio ----------
const admin = client()
const login = await admin('/api/auth/login', { method: 'POST', body: { email: EMAIL, password: PASSWORD } })
assert.equal(login.status, 200, `the site admin ${EMAIL} could not sign in (${login.status})`)
assert.equal((await admin('/api/me')).data.user.site_admin, true, 'the probe’s admin must be listed in NUXT_SITE_ADMINS')
const studio = (await admin('/api/studios', { method: 'POST', body: { name: `Operator text ${run}` } })).data
const project = await admin('/api/projects', { method: 'POST', body: { auto_extract: true, name: `Operator text ${run}`, studio_id: studio.id, medium: 'game' } })
assert.equal(project.status, 200, `project: ${project.status} ${JSON.stringify(project.data)}`)
const put = (key, value) => admin('/api/admin/settings', { method: 'PUT', body: { key, value } })
if (phase === 'unpriced') {
  // The wallet refuses to switch on while a text model has no price: price it, switch on, then clear the price.
  const model = 'muse-spark-1.3'
  assert.equal((await put(`price.${model}`, { input_per_m: 1, output_per_m: 4, per_image: null, per_audio_min: null })).status, 200)
  assert.equal((await put('wallet.enforced', true)).status, 200)
  assert.equal((await admin('/api/admin/settings/reset', { method: 'POST', body: { key: `price.${model}` } })).status, 200)
}
async function member(role) {
  const c = client()
  const email = `${role}-${run}@operator-text-probe.test`
  assert.equal((await c('/api/auth/signup', { method: 'POST', body: { name: role, email, password: PASSWORD } })).status, 200)
  const invite = await admin('/api/team/invites', { method: 'POST', body: { role, days: 1 } })
  assert.equal(invite.status, 200, `invite ${role}: ${invite.status}`)
  assert.equal((await c(`/api/invites/${invite.data.token}/accept`, { method: 'POST' })).status, 200)
  assert.equal((await c('/api/me')).data.user.site_admin, false, `${role} is not a site admin`)
  return c
}
const editor = await member('editor')
const viewer = await member('viewer')
const token = (await editor('/api/agent-tokens', { method: 'POST', body: { name: 'Editor agent' } })).data.secret
async function mcp(name, args) {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const text = await res.text()
  const out = JSON.parse(text).result?.content?.[0]?.text ?? text
  try { return JSON.parse(out) } catch { return out }
}
const plainLine = s => typeof s === 'string' && want.plain.test(s) && !LEAK.test(s)

// ---------- 1. A live request: the site admin reads the detail, a member and an agent the plain line (same code, same status) ----------
console.log(`\n== ${phase}: ${want.code} ==`)
const question = 'How fast does a galleon sail with a full crew?'
const live = await admin('/api/research', { method: 'POST', body: { question } })
check('site admin, web: 503 with the detail', live.status === 503 && live.data.statusMessage === want.code && want.detail.test(live.data.message), live.data)
const asMember = await editor('/api/research', { method: 'POST', body: { question } })
check('editor, web: the same 503 and code, one plain line', asMember.status === 503 && asMember.data.statusMessage === want.code && plainLine(asMember.data.message), asMember.data)
check('editor: nothing but the code and the plain line comes back', !LEAK.test(JSON.stringify({ ...asMember.data, url: undefined })), asMember.data) // (h3 adds the request url)
const asAgent = await mcp('ct_research', { action: 'run', question })
check(`editor's MCP token: a tool error with the code ${want.code} (not INTERNAL) and the plain line`, asAgent?.error?.code === want.code && plainLine(asAgent.error.message), asAgent)

// ---------- 2. Stored: a site admin's background extraction, read by everyone ----------
const sent = (await admin('/api/documents', upload(`admin-${run}.md`, `# Admin ${run}\n\nOdo waits at the Salt Gate for the night bell.`))).data.results[0]
const row = await settle(admin, sent.document_id)
check('the extraction failed', row.status === 'failed', row)
for (const [who, c] of [['site admin', admin], ['editor', editor], ['viewer', viewer]]) {
  const r = (await c('/api/extractions')).data.find(x => x.document_id === sent.document_id)
  check(`${who} reads the plain line in /api/extractions`, plainLine(r?.error), r)
  const events = (await c('/api/audit')).data.filter(e => e.event_type === 'job.failed' && e.target_id === sent.document_id)
  check(`${who} reads the plain line in the audit trail (job.failed)`, events.length > 0 && events.every(e => plainLine(e.detail.error)), events.map(e => e.detail))
}
const viaMcp = await mcp('ct_document', { action: 'status', document: sent.document_id })
check('editor’s MCP token reads the plain line from ct_document status', !LEAK.test(JSON.stringify(viaMcp)) && JSON.stringify(viaMcp).includes(row.error), viaMcp)

// ---------- 3. Stored: conversation errors (Research mode) and a canon answer's model_error (Ask) ----------
const doc = (await admin(`/api/documents/${sent.document_id}`)).data
const passage = doc.passages.find(p => p.text.includes('Odo waits at the Salt Gate'))
const fact = await admin('/api/facts', { method: 'POST', body: { to: 'canon', document_id: sent.document_id, passage_id: passage.id, quote: 'Odo waits at the Salt Gate', kind: 'event',
  subject: 'Odo', predicate: 'located_at', object: 'Salt Gate', precision: 'exact', statement: 'Odo waits at the Salt Gate.' } })
assert.equal(fact.status, 200, `canon fact: ${fact.status} ${JSON.stringify(fact.data)}`)
const research = await admin('/api/conversations', { method: 'POST', body: { text: 'How long does a horse take to cross a mountain pass?', mode: 'research' } })
const canon = await admin('/api/conversations', { method: 'POST', body: { text: 'Where does Odo wait?', mode: 'canon' } })
check('the site admin’s own reply carries the plain line too (it is stored)', [research, canon].every(r => r.status === 200), [research.status, canon.status])
const partsOf = async (c, id) => (await c(`/api/conversations/${id}`)).data.messages.at(-1).parts
for (const [who, c] of [['site admin', admin], ['editor', editor], ['viewer', viewer]]) {
  const r = await partsOf(c, research.data.conversation.id)
  const err = r.find(p => p.type === 'error')
  check(`${who} reads the plain line in the Research conversation`, plainLine(err?.text) && err?.code === want.code, r)
  const k = (await partsOf(c, canon.data.conversation.id)).find(p => p.type === 'canon')
  check(`${who} reads the plain line as the Ask answer's model_error`, k?.model_error_code === want.code && plainLine(k?.model_error), k)
}
const asked = await mcp('ct_ask', { question: 'Where does Odo wait?' })
check('editor’s MCP token: ct_ask carries only the plain line', asked?.status === 'source_only' && plainLine(asked.model_error) && !LEAK.test(JSON.stringify(asked)), asked)
if (phase === 'unpriced') await put('wallet.enforced', false)
if (failed) { console.error(`\noperator-text-probe ${phase}: ${failed} failed`); process.exit(1) }
console.log(`\noperator-text-probe ${phase}: all passed`)
