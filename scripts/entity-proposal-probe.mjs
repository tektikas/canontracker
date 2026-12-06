// Create entity from a document (c169): the AI proposes one page with facts; grounded, never canon or identity on its own.
// Against scripts/meta-fake.mjs (meta mode), on throwaway accounts:
//   1. a proposal for a new name: the preview lists the verified facts only (an invented quote dropped and counted, a fact about
//      someone else left out), the call is entity-from-doc-v1 on extraction's model with the project's types and names, a
//      model_calls row (target entity_proposal); nothing in facts yet;
//   2. apply "new" (the person keeps one alias and changes nothing else): pending candidates only, subject = the proposed name,
//      origin entity:<id>, quotes verified, audited entity.proposed + candidate.created; no page, no canon; a second apply 409;
//   3. accepting one files the page with the proposal's type and the kept alias (not the unticked one), audited once;
//   4. a second proposal named by that page's hand-typed alias, with its analysis name as an alias: matched by analysis identity
//      only (the alias doesn't match; a separate page refused 409 NAME_TAKEN); the page renamed after the preview → 409
//      PROPOSAL_STALE, the fresh preview applies; apply "match": candidates on the page's analysis name, a fact equal to canon
//      merged, one already pending not doubled, the target's id stored; the page merged into another before the first accept:
//      the kept page gets the ticked alias, the proposal is marked applied there, no duplicate page;
//   5. dismiss; a viewer 403 (run and apply); MCP with a propose token: from_document answers in < 2 s with the id while the
//      model takes 31 s (status "reading", apply refused PROPOSAL_NOT_READY), proposal_status gives the preview, one model
//      request; a failed run is stored with its member wording; proposal_apply / proposal_dismiss; no MCP action accepts,
//      merges or creates a page with it;
//   6. the AI wallet: a refused run stores no proposal and makes no model call;
//   7. hand-typed aliases never match: a name only a page's alias holds can't get a separate page; a page with the name made
//      after a "separate page" preview → 409 PROPOSAL_STALE; apply without match_key (web or MCP) → 400 MATCH_KEY_REQUIRED; a name a page took as its alias after apply → the accept files
//      nothing and puts nothing on that page (entity.proposal_page_skipped);
//   8. a page with 19 aliases takes one more on accept (the rest recorded as over the limit, in the apply answer and the audit);
//      a fact without a quote is counted as dropped;
//   9. the same fact twice in one answer (extraction's identity: same kind, names, predicate, object, value and time, or same
//      statement and time with the same value and object), among the verified facts only, is dropped and counted in the trace's
//      note; an invented-quote twin listed first doesn't push out the verified one; facts with other values are kept.
// The model's answers are the probe's own text in Meta's recorded reply envelope (meta-fake "content"): they test what the app
// does with an answer of that shape, not what a model would say.
//   node scripts/meta-fake.mjs 4931
//   HOST=localhost PORT=4930 NUXT_SESSION_PASSWORD=<32+ chars> NUXT_MODEL_MODE=meta NUXT_META_API_KEY=fixture \
//     NUXT_META_BASE_URL=http://localhost:4931/v1 NUXT_SITE_ADMINS=<site admin id> node .output/server/index.mjs
//   node scripts/entity-proposal-probe.mjs http://localhost:4930 http://localhost:4931 <server cwd>/.data/storybible.db
// It invites a viewer (the Free plan's seat limit must allow it) and section 6 needs a site admin (SITE_ADMIN_EMAIL, default
// site-admin@check-seats.test, password "correct horse battery staple": check-all's startWithSeats); it resets the wallet
// settings it changed. On a recorded-mode server (no fake url) it checks only the 409 MODEL_OFFLINE: `<url> <db>`.
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { DatabaseSync } from 'node:sqlite'

const base = (process.argv[2] ?? 'http://localhost:4930').replace(/\/$/, '')
const dbPath = process.argv.slice(3).find(a => a.endsWith('.db'))
if (!dbPath) throw new Error('Usage: node scripts/entity-proposal-probe.mjs <url> [<fake url>] <db>')
const fake = (process.argv.slice(3).find(a => a !== dbPath) ?? '').replace(/\/$/, '')
const run = Date.now().toString(36)
const PASSWORD = 'correct horse battery staple'
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

const session = () => {
  const jar = { cookie: '' }
  return async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { ...(form ? {} : { 'content-type': 'application/json' }), cookie: jar.cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) jar.cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data }
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
const sql = (q, ...a) => db.prepare(q).all(...a)

const owner = session()
ok(await owner('/api/auth/signup', { method: 'POST', body: { name: 'Ent Ity', email: `owner-${run}@entity-proposal-probe.test`, password: PASSWORD } }), 'signup')
const studio = ok(await owner('/api/studios', { method: 'POST', body: { name: 'Entity Studio' } }), 'studio')
const newProject = async (as, studioId, name) => {
  const p = ok(await as('/api/projects', { method: 'POST', body: { name: `${name} (probe)`, studio_id: studioId, medium: 'prose' } }), name)
  // A person's calendar first, so the first import asks no calendar suggestion (it would add a model request).
  const cur = ok(await as(`/api/projects/${p.id}`), 'project').project
  ok(await as(`/api/projects/${p.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' }, calendar_version: cur.calendar_version } }), 'story days')
  return p
}
const upload = async (as, filename, text) => {
  const form = new FormData()
  form.append('files', new Blob([text], { type: 'text/markdown' }), filename)
  form.append('keep_whole', '1')
  const r = ok(await as('/api/documents', { method: 'POST', form }), `import ${filename}`).results[0]
  assert.equal(r.status, 'imported', JSON.stringify(r))
  return r
}
const health = await (await fetch(`${base}/api/health`)).json()

const FERRY = `# The Ferryman

Odo Brand keeps the night ferry across the Saltgate channel.

The river folk call him the Lamplighter.

Odo was born in Harrowmere.

On Day 3 at 06:00 Odo sails to Harrowmere.

Mara lives in Harrowmere.
`

// ---------- Recorded mode: refused, nothing stored ----------
if (health.model !== 'meta') {
  const p = await newProject(owner, studio.id, 'Recorded')
  const doc = await upload(owner, 'ferry.md', FERRY)
  const r = await owner(`/api/documents/${doc.document_id}/entity-proposal`, { method: 'POST', body: {} })
  check('recorded mode: 409 MODEL_OFFLINE', [r.status, r.data.statusMessage], [409, 'MODEL_OFFLINE'])
  check('…no proposal, no call', [sql('select count(*) n from entity_proposals where project_id = ?', p.id)[0].n, sql(`select count(*) n from model_calls where project_id = ? and target_type = 'entity_proposal'`, p.id)[0].n], [0, 0])
  console.log('entity-proposal-probe (recorded mode): all checks passed')
  process.exit(0)
}

if (!fake) throw new Error('Meta mode: pass the meta-fake url (see the header).')
const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
const reply = content => ({ fixture: 'chat-json-schema', content: JSON.stringify(content) })
async function sent(label, n) {
  const { requests, queued } = await fetch(`${fake}/_requests`).then(r => r.json())
  check(`${label}: ${n} model request(s), queue drained`, [requests.length, queued], [n, []])
  return requests.map(r => ({ system: r.body.messages?.find(m => m.role === 'system')?.content ?? '', user: r.body.messages?.find(m => m.role === 'user')?.content ?? '', model: r.body.model }))
}
await fetch(`${fake}/_requests`)
await fetch(`${fake}/_queue`, { method: 'DELETE' })

// ---------- 1. A proposal for a new name ----------
const project = await newProject(owner, studio.id, 'Ferry')
await queue([reply({ document_kind: 'story', candidates: [] })])
const ferry = await upload(owner, 'ferry.md', FERRY)
const [extract] = await sent('the import: extraction only', 1)
const types = ok(await owner('/api/entity-types'), 'types').map(t => t.key)
const fact = (subject, predicate, statement, quote, extra = {}) => ({ kind: 'character', subject, predicate, object: null, object_type: null, value: null, statement, quote, ...extra })
await queue([reply({
  name: 'Odo Brand', type: 'character', aliases: ['the Lamplighter', 'Odo'], summary: 'Keeper of the night ferry.',
  facts: [
    fact('Odo Brand', 'keeps', 'Odo Brand keeps the night ferry.', 'Odo Brand keeps the night ferry across the Saltgate channel.', { object: 'night ferry', object_type: 'item' }),
    fact('Odo', 'birthplace_is', 'Odo was born in Harrowmere.', 'Odo was born in Harrowmere.', { value: 'Harrowmere' }),
    fact('Odo', 'located_at', 'Odo sails to Harrowmere.', 'Odo sails to Harrowmere.', { kind: 'event', object: 'Harrowmere', object_type: 'location', time: { from: 'D3 06:00', precision: 'exact' } }),
    fact('Odo', 'fears', 'Odo fears the sea.', 'Odo has always feared the sea.', { object: 'the sea', object_type: 'none' }), // invented quote
    fact('Mara', 'lives_in', 'Mara lives in Harrowmere.', 'Mara lives in Harrowmere.', { object: 'Harrowmere', object_type: 'location' }), // about someone else
  ],
})])
const p1 = ok(await owner(`/api/documents/${ferry.document_id}/entity-proposal`, { method: 'POST', body: {} }), 'propose')
const [call1] = await sent('the proposal: one model request', 1)
check('the call: its own prompt, the project\'s language rule, types and the document, on extraction\'s model',
  [call1.system.startsWith('You read one source document of a story world'), call1.system.includes('Write "summary" and every fact\'s "statement" in English'), call1.user.includes('Entity types (key: label):\ncharacter: '), call1.user.includes('Odo Brand keeps the night ferry'), call1.model === extract.model],
  [true, true, true, true, true])
check('preview: name, type, aliases, summary', [p1.status, p1.name, p1.type, p1.aliases, p1.summary, p1.match], ['proposed', 'Odo Brand', 'character', ['the Lamplighter', 'Odo'], 'Keeper of the night ferry.', null])
check('…only the verified facts; an invented quote dropped and counted, a fact about someone else left out',
  [p1.facts.map(f => f.statement), p1.counts], [['Odo Brand keeps the night ferry.', 'Odo was born in Harrowmere.', 'Odo sails to Harrowmere.'], { verified: 3, dropped: 1, off_topic: 1 }])
check('…each with the document\'s words, its line and its story time (time raw + time_text)', [p1.facts[2].quote, p1.facts[2].line, p1.facts[2].time, typeof p1.facts[2].time_text], ['Odo sails to Harrowmere.', 9, 'D3 06:00', 'string'])
check('model_calls: entity-from-doc-v1, target entity_proposal, purpose extract',
  sql(`select prompt_version, purpose, status from model_calls where project_id = ? and target_type = 'entity_proposal' and target_id = ?`, project.id, p1.id).map(r => [r.prompt_version, r.purpose, r.status]), [['entity-from-doc-v1', 'extract', 'ok']])
check('…nothing in facts yet', sql(`select count(*) n from facts where project_id = ?`, project.id)[0].n, 0)

// ---------- 2. Apply "new" ----------
const badAlias = await owner(`/api/entity-proposals/${p1.id}/apply`, { method: 'POST', body: { target: 'new', aliases: ['Somebody Else'] } })
check('an alias the proposal doesn\'t list: 400', [badAlias.status, badAlias.data.statusMessage], [400, 'BAD_ALIASES'])
const a1 = ok(await owner(`/api/entity-proposals/${p1.id}/apply`, { method: 'POST', body: { target: 'new', match_key: null, aliases: ['the Lamplighter'] } }), 'apply new')
check('apply new: 3 pending candidates', [a1.created, a1.merged, a1.proposal.status, a1.proposal.target_name], [3, 0, 'applied', 'Odo Brand'])
const pending = ok(await owner('/api/facts?status=pending'), 'pending')
check('…on the proposed name, typed as the page type, origin entity:<id>, quotes verified',
  pending.map(f => [f.subject, f.subject_type, f.origin, f.evidence.every(e => e.verified === 1 && e.document_id === ferry.document_id)]),
  [['Odo Brand', 'character', `entity:${p1.id}`, true], ['Odo Brand', 'character', `entity:${p1.id}`, true], ['Odo Brand', 'character', `entity:${p1.id}`, true]])
check('…Review knows where they came from', [pending[0].entity_proposal?.name, pending[0].entity_proposal?.document_title], ['Odo Brand', 'The Ferryman'])
const ents = async () => ok(await owner('/api/entities'), 'entities')
const entityNames = async () => (await ents()).map(e => e.name).filter(n => /Odo|Lamplighter/.test(n))
check('…no page, no canon', [await entityNames(), sql(`select count(*) n from facts where project_id = ? and status = 'canon'`, project.id)[0].n], [[], 0])
const audit = async type => ok(await owner('/api/audit'), 'audit').filter(e => e.event_type === type)
check('audited entity.proposed and candidate.created for each', [(await audit('entity.proposed')).map(e => [e.target_id, e.detail.created, e.detail.target]), (await audit('candidate.created')).filter(e => e.detail.entity_proposal_id === p1.id).length], [[[p1.id, 3, 'new']], 3])
const again = await owner(`/api/entity-proposals/${p1.id}/apply`, { method: 'POST', body: { target: 'new' } })
check('a second apply: 409 PROPOSAL_CLOSED', [again.status, again.data.statusMessage], [409, 'PROPOSAL_CLOSED'])

// ---------- 3. Accept one: the page gets the proposal's type and the kept alias ----------
const keeps = pending.find(f => f.statement === 'Odo Brand keeps the night ferry.')
ok(await owner(`/api/facts/${keeps.id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept')
let page = (await ents()).find(e => e.name === 'Odo Brand')
check('the page is filed: proposed type, the kept alias only', [page?.kind, page?.aliases], ['character', ['the Lamplighter']])
const sails = pending.find(f => f.statement === 'Odo sails to Harrowmere.')
ok(await owner(`/api/facts/${sails.id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept a second')
check('…applied once (entity.proposal_page_applied)', (await audit('entity.proposal_page_applied')).map(e => [e.target_id, e.detail.proposal_id, e.detail.created, e.detail.aliases_added]), [[page.id, p1.id, true, ['the Lamplighter']]])

// ---------- 4. A second proposal named by the page's hand-typed alias; renamed, then merged ----------
const NIGHT = `# Night crossing

The Lamplighter rows the ferry at night.

Odo Brand keeps the night ferry across the Saltgate channel.

Odo was born in Harrowmere.
`
await queue([reply({ document_kind: 'story', candidates: [] })])
const night = await upload(owner, 'night.md', NIGHT)
await sent('the second import', 1)
await queue([reply({
  name: 'the Lamplighter', type: types.includes('faction') ? 'faction' : 'character', aliases: ['Odo Brand', 'Night Rower'],
  facts: [
    fact('the Lamplighter', 'rows', 'The Lamplighter rows the ferry at night.', 'The Lamplighter rows the ferry at night.', { object: 'ferry', object_type: 'item' }),
    fact('the Lamplighter', 'keeps', 'Odo Brand keeps the night ferry.', 'Odo Brand keeps the night ferry across the Saltgate channel.', { object: 'night ferry', object_type: 'item' }),
    fact('the Lamplighter', 'birthplace_is', 'Odo was born in Harrowmere.', 'Odo was born in Harrowmere.', { value: 'Harrowmere' }),
  ],
})])
const p2 = ok(await owner(`/api/documents/${night.document_id}/entity-proposal`, { method: 'POST', body: {} }), 'propose 2')
await sent('the second proposal', 1)
check('the match is by analysis identity: the proposal\'s alias is the page\'s analysis name (its hand-typed alias "the Lamplighter" doesn\'t match)',
  [p2.match?.id, p2.match?.name, p2.match?.by, p2.match?.on, p2.name_held_by], [page.id, 'Odo Brand', 'alias', 'Odo Brand', 'Odo Brand'])
const sep = await owner(`/api/entity-proposals/${p2.id}/apply`, { method: 'POST', body: { target: 'new', match_key: p2.match.key } })
check('…a separate page under a name the page holds as an alias: 409 NAME_TAKEN', [sep.status, sep.data.statusMessage], [409, 'NAME_TAKEN'])
ok(await owner(`/api/entities/${page.id}`, { method: 'PATCH', body: { name: 'Odo the Ferryman' } }), 'rename the page')
const stale = await owner(`/api/entity-proposals/${p2.id}/apply`, { method: 'POST', body: { target: 'match', match_key: p2.match.key, aliases: ['Night Rower'] } })
check('the page renamed after the preview: 409 PROPOSAL_STALE, nothing sent', [stale.status, stale.data.statusMessage, sql('select count(*) n from facts where origin = ?', `entity:${p2.id}`)[0].n], [409, 'PROPOSAL_STALE', 0])
const keyless = await owner(`/api/entity-proposals/${p2.id}/apply`, { method: 'POST', body: { target: 'match', aliases: ['Night Rower'] } })
check('…and without match_key (c169r2: never the match stored at proposal time): 400 MATCH_KEY_REQUIRED, nothing sent', [keyless.status, keyless.data.statusMessage, sql('select count(*) n from facts where origin = ?', `entity:${p2.id}`)[0].n], [400, 'MATCH_KEY_REQUIRED', 0])
const p2b = ok(await owner(`/api/entity-proposals/${p2.id}`), 'the fresh preview')
check('…the fresh preview names the page as it is now', [p2b.status, p2b.match?.id, p2b.match?.name, p2b.match.key !== p2.match.key], ['proposed', page.id, 'Odo the Ferryman', true])
const a2 = ok(await owner(`/api/entity-proposals/${p2.id}/apply`, { method: 'POST', body: { target: 'match', match_key: p2b.match.key, aliases: ['Night Rower'] } }), 'apply match')
check('apply match: one new, one equal to canon merged, one already pending not doubled; the chosen page\'s id stored', [a2.created, a2.merged, a2.skipped_by_status.pending, a2.proposal.target_entity_id, a2.proposal.target_name], [1, 1, 1, page.id, 'Odo Brand'])
const rows = ok(await owner('/api/facts?status=pending'), 'pending 2').filter(f => f.origin === `entity:${p2.id}`)
check('…the candidate names the page\'s analysis name, not the alias', rows.map(f => [f.statement, f.subject, f.subject_type]), [['The Lamplighter rows the ferry at night.', 'Odo Brand', 'character']])
check('…"Odo was born in Harrowmere." is once in the project', sql(`select count(*) n from facts where project_id = ? and statement = 'Odo was born in Harrowmere.'`, project.id)[0].n, 1)
// A merge between apply and the first accept: the stored target is followed to the page it was merged into.
const kept = ok(await owner('/api/entities', { method: 'POST', body: { name: 'Kept Ferryman', kind: 'character' } }), 'the page to keep')
ok(await owner(`/api/entities/${page.id}/merge`, { method: 'POST', body: { into: kept.id } }), 'merge the page into Kept Ferryman')
check('…the merge re-pointed the pending candidate', sql('select subject from facts where id = ?', rows[0].id)[0].subject, 'Kept Ferryman')
ok(await owner(`/api/facts/${rows[0].id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept the matched one')
const keptPage = (await ents()).find(e => e.id === kept.id)
const p2c = ok(await owner(`/api/entity-proposals/${p2.id}`), 'proposal after accept')
check('the kept page gets the ticked alias; the proposal is applied there', [keptPage.aliases.includes('Night Rower'), p2c.page?.id, sql('select page_applied_at is not null a from entity_proposals where id = ?', p2.id)[0].a], [true, kept.id, 1])
check('…audited with the page it was merged from', (await audit('entity.proposal_page_applied')).filter(e => e.detail.proposal_id === p2.id).map(e => [e.target_id, e.detail.aliases_added, e.detail.merged_from]), [[kept.id, ['Night Rower'], page.id]])
check('no duplicate page', (await ents()).map(e => e.name).filter(n => /Odo|Lamplighter|Ferryman|Night Rower/.test(n)), ['Kept Ferryman'])

// ---------- 5. Dismiss, a viewer, MCP ----------
await queue([reply({ name: 'Mara', type: 'character', aliases: [], facts: [fact('Mara', 'lives_in', 'Mara lives in Harrowmere.', 'Mara lives in Harrowmere.', { object: 'Harrowmere', object_type: 'location' })] })])
const p3 = ok(await owner(`/api/documents/${ferry.document_id}/entity-proposal`, { method: 'POST', body: {} }), 'propose 3')
await sent('the third proposal', 1)
const viewer = session()
const link = ok(await owner('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), 'viewer invite')
ok(await viewer('/api/auth/signup', { method: 'POST', body: { name: 'Vi Ewer', email: `viewer-${run}@entity-proposal-probe.test`, password: PASSWORD } }), 'viewer signup')
ok(await viewer(`/api/invites/${link.token}/accept`, { method: 'POST' }), 'viewer joins')
const vRun = await viewer(`/api/documents/${ferry.document_id}/entity-proposal`, { method: 'POST', body: {} })
const vApply = await viewer(`/api/entity-proposals/${p3.id}/apply`, { method: 'POST', body: { target: 'new' } })
const vDismiss = await viewer(`/api/entity-proposals/${p3.id}/dismiss`, { method: 'POST', body: {} })
check('a viewer: 403 on run, apply and dismiss', [vRun.status, vApply.status, vDismiss.status], [403, 403, 403])
await sent('…no model request for the viewer', 0)
const d3 = ok(await owner(`/api/entity-proposals/${p3.id}/dismiss`, { method: 'POST', body: {} }), 'dismiss')
const after = await owner(`/api/entity-proposals/${p3.id}/apply`, { method: 'POST', body: { target: 'new' } })
check('dismissed: nothing sent, apply 409', [d3.status, after.status, sql(`select count(*) n from facts where origin = ?`, `entity:${p3.id}`)[0].n], ['dismissed', 409, 0])
check('…audited entity.proposal_dismissed', (await audit('entity.proposal_dismissed')).map(e => e.target_id), [p3.id])

const refusedCode = r => r.data.error?.code
const token = ok(await owner('/api/agent-tokens', { method: 'POST', body: { name: 'Divan', level: 'propose' } }), 'propose token')
const client = new Client({ name: 'entity-proposal-probe', version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
const mcp = async (name, args) => { const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 30_000 }); return { isError: !!r.isError, data: JSON.parse(r.content[0].text) } }
const settled = async (id) => {
  for (let i = 0; i < 120; i++) { const r = await mcp('ct_entity', { action: 'proposal_status', proposal: id }); if (r.data.status !== 'reading') return r; await sleep(500) }
  throw new Error(`proposal ${id} still reading after 60 s`)
}
const actions = (await client.listTools()).tools.find(t => t.name === 'ct_entity').inputSchema.properties.action.enum
check('ct_entity lists the four proposal actions and no merge', [['from_document', 'proposal_status', 'proposal_apply', 'proposal_dismiss'].every(a => actions.includes(a)), actions.includes('merge')], [true, false])
// The model takes 31 s, past an agent's 30 s tool limit: the call answers with the id at once and the run goes on.
await queue([{ ...reply({ name: 'Mara', type: 'character', aliases: [], facts: [fact('Mara', 'lives_in', 'Mara lives in Harrowmere.', 'Mara lives in Harrowmere.', { object: 'Harrowmere', object_type: 'location' })] }), delay_ms: 31_000 }])
const t0 = Date.now()
const m0 = await mcp('ct_entity', { action: 'from_document', document: 'ferry.md' })
const took = Date.now() - t0
check('MCP from_document with a 31 s model: answers in < 2 s with the id, status reading', [m0.isError, took < 2000, typeof m0.data.id, m0.data.status], [false, true, 'string', 'reading'])
const early = await mcp('ct_entity', { action: 'proposal_apply', proposal: m0.data.id, target: 'new', match_key: null })
check('…apply while it reads: refused, reason PROPOSAL_NOT_READY', [early.isError, early.data.error?.reason], [true, 'PROPOSAL_NOT_READY'])
const m1 = await settled(m0.data.id)
check('proposal_status: the preview once ready, time raw + time_text', [m1.isError, m1.data.id, m1.data.name, m1.data.status, m1.data.facts.length, 'time' in m1.data.facts[0], 'time_text' in m1.data.facts[0]], [false, m0.data.id, 'Mara', 'proposed', 1, true, true])
await sent('…one model request for it, no second', 1)
await queue([reply({ name: '', type: 'character', aliases: [], facts: [] })])
const mf = await mcp('ct_entity', { action: 'from_document', document: 'ferry.md' })
const failed = await settled(mf.data.id)
check('a run that proposes nothing: stored failed with its member wording and code', [failed.data.status, failed.data.error_code, failed.data.error], ['failed', 'NO_ENTITY', 'The AI found no entity to propose in this document. Nothing was stored.'])
await sent('…one model request', 1)
const m2k = await mcp('ct_entity', { action: 'proposal_apply', proposal: m1.data.id, target: 'new' })
check('MCP proposal_apply without match_key: refused MATCH_KEY_REQUIRED, nothing sent', [m2k.isError, m2k.data.error?.reason, sql('select count(*) n from facts where origin = ?', `entity:${m1.data.id}`)[0].n], [true, 'MATCH_KEY_REQUIRED', 0])
const m2 = await mcp('ct_entity', { action: 'proposal_apply', proposal: m1.data.id, target: 'new', match_key: m1.data.match?.key ?? null })
const viaAgent = ok(await owner('/api/facts?status=pending'), 'pending 3').filter(f => f.origin === `entity:${m1.data.id}`)
check('MCP proposal_apply: a pending candidate, marked as the agent\'s', [m2.isError, m2.data.created, viaAgent.map(f => [f.status, f.agent_name])], [false, 1, [['pending', 'Divan']]])
check('…audited via mcp', (await audit('entity.proposed')).filter(e => e.target_id === m1.data.id).map(e => [e.detail.via, e.detail.token_name]), [['mcp', 'Divan']])
const accept = await mcp('ct_review', { action: 'accept', fact_id: viaAgent[0].id })
const merge = await mcp('ct_entity', { action: 'merge', entity: 'Odo Brand', into: 'Odo Brand' })
const create = await mcp('ct_entity', { action: 'create', name: 'Mara', type: 'character' })
check('nothing over MCP accepts, merges or (with a propose token) creates a page', [refusedCode(accept), refusedCode(merge), refusedCode(create)], ['FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN'])
check('…the candidate is still pending, no page for Mara', [sql('select status from facts where id = ?', viaAgent[0].id)[0].status, (await ents()).some(e => e.name === 'Mara')], ['pending', false])
await queue([reply({ name: 'Mara', type: 'character', aliases: [], facts: [] })])
const m3 = await settled((await mcp('ct_entity', { action: 'from_document', document: 'ferry.md' })).data.id)
await sent('MCP from_document again', 1)
const m4 = await mcp('ct_entity', { action: 'proposal_dismiss', proposal: m3.data.id })
check('MCP proposal_dismiss', [m4.isError, m4.data.status], [false, 'dismissed'])
await client.close()

// ---------- 7. Hand-typed aliases never match; a page made or a name taken after the preview ----------
const HARBOR = `# Harbor notes

Wren keeps the lighthouse.

Saltgate guards the channel mouth.

Tidewatch rings at dawn.

Capstan turns the winch.

Capstan hauls the chain.
`
await queue([reply({ document_kind: 'story', candidates: [] })])
const harbor = await upload(owner, 'harbor.md', HARBOR)
await sent('the harbor import', 1)
const propose = async (content) => {
  await queue([reply(content)])
  const r = ok(await owner(`/api/documents/${harbor.document_id}/entity-proposal`, { method: 'POST', body: {} }), `propose ${content.name}`)
  await sent(`the ${content.name} proposal`, 1)
  return r
}
const apply = (id, body) => owner(`/api/entity-proposals/${id}/apply`, { method: 'POST', body })
const rowan = ok(await owner('/api/entities', { method: 'POST', body: { name: 'Rowan', kind: 'character' } }), 'Rowan')
ok(await owner(`/api/entities/${rowan.id}`, { method: 'PATCH', body: { aliases: ['Wren'] } }), 'Rowan known as Wren (hand-typed)')
const pw = await propose({ name: 'Wren', type: 'character', aliases: [], facts: [fact('Wren', 'keeps', 'Wren keeps the lighthouse.', 'Wren keeps the lighthouse.', { object: 'lighthouse', object_type: 'location' })] })
check('a name only a hand-typed alias holds: no match, the holder named', [pw.match, pw.name_held_by], [null, 'Rowan'])
const aw = await apply(pw.id, { target: 'new', match_key: null })
check('…a separate page under it: 409 NAME_TAKEN, nothing sent', [aw.status, aw.data.statusMessage, sql('select count(*) n from facts where origin = ?', `entity:${pw.id}`)[0].n], [409, 'NAME_TAKEN', 0])
const pt = await propose({ name: 'Tidewatch', type: 'item', aliases: [], facts: [fact('Tidewatch', 'rings', 'Tidewatch rings at dawn.', 'Tidewatch rings at dawn.')] })
check('a new name: no match', [pt.match, pt.name_held_by], [null, null])
const tide = ok(await owner('/api/entities', { method: 'POST', body: { name: 'Tidewatch', kind: 'item' } }), 'a Tidewatch page made after the preview')
const at = await apply(pt.id, { target: 'new', match_key: null })
check('…"Create a separate page" after a page took the name: 409 PROPOSAL_STALE', [at.status, at.data.statusMessage], [409, 'PROPOSAL_STALE'])
const pt2 = ok(await owner(`/api/entity-proposals/${pt.id}`), 'Tidewatch fresh preview')
const at2 = ok(await apply(pt.id, { target: 'match', match_key: pt2.match.key }), 'Tidewatch apply match')
check('…the fresh preview offers that page; applied to it', [pt2.match.id, pt2.match.by, at2.created, at2.proposal.target_entity_id], [tide.id, 'name', 1, tide.id])
const ps = await propose({ name: 'Saltgate', type: 'location', aliases: ['Channel Keeper'], facts: [fact('Saltgate', 'guards', 'Saltgate guards the channel mouth.', 'Saltgate guards the channel mouth.', { kind: 'location', object: 'channel mouth', object_type: 'location' })] })
const as = ok(await apply(ps.id, { target: 'new', match_key: null }), 'Saltgate apply new')
const iris = ok(await owner('/api/entities', { method: 'POST', body: { name: 'Iris', kind: 'character' } }), 'Iris')
ok(await owner(`/api/entities/${iris.id}`, { method: 'PATCH', body: { aliases: ['Saltgate'] } }), 'Iris takes "Saltgate" as a hand-typed alias after the apply')
ok(await owner(`/api/facts/${as.created_ids[0]}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept Saltgate')
const irisAfter = (await ents()).find(e => e.id === iris.id)
check('…Iris gets nothing of the proposal; no Saltgate page; recorded as skipped', [irisAfter.aliases, irisAfter.kind, (await ents()).some(e => e.name === 'Saltgate'), ok(await owner(`/api/entity-proposals/${ps.id}`), 'Saltgate after').page,
  (await audit('entity.proposal_page_skipped')).filter(e => e.target_id === ps.id).map(e => e.detail.held_by)], [['Saltgate'], 'character', false, null, ['Iris']])

// ---------- 8. The alias cap; a fact without a quote counted ----------
const capstan = ok(await owner('/api/entities', { method: 'POST', body: { name: 'Capstan', kind: 'item' } }), 'Capstan')
const nineteen = Array.from({ length: 19 }, (_, i) => `Mark ${String.fromCharCode(65 + i)}`)
ok(await owner(`/api/entities/${capstan.id}`, { method: 'PATCH', body: { aliases: nineteen } }), 'Capstan with 19 aliases')
const pc = await propose({ name: 'Capstan', type: 'item', aliases: ['Old Turner', 'The Winch'], facts: [
  fact('Capstan', 'turns', 'Capstan turns the winch.', 'Capstan turns the winch.'),
  fact('Capstan', 'hauls', 'Capstan hauls the chain.', ''), // no quote
] })
check('a fact without a quote: counted as dropped', [pc.counts, pc.facts.length, pc.match?.id], [{ verified: 1, dropped: 1, off_topic: 0 }, 1, capstan.id])
const ac = ok(await apply(pc.id, { target: 'match', match_key: pc.match.key }), 'Capstan apply')
check('…apply says which kept alias the page has no room for', ac.aliases_left_out, ['The Winch'])
ok(await owner(`/api/facts/${ac.created_ids[0]}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept Capstan')
const capAfter = (await ents()).find(e => e.id === capstan.id)
check('…the page keeps 20 aliases: the first that fits, the rest recorded', [capAfter.aliases.length, capAfter.aliases.includes('Old Turner'), capAfter.aliases.includes('The Winch'),
  (await audit('entity.proposal_page_applied')).filter(e => e.detail.proposal_id === pc.id).map(e => [e.detail.aliases_added, e.detail.aliases_over_limit])], [20, true, false, [[['Old Turner'], ['The Winch']]]])

// ---------- 9. The same fact twice in one answer: dropped by extraction's identity only, among verified facts, counted in the trace ----------
const pr = await propose({ name: 'Capstan', type: 'item', aliases: [], facts: [
  fact('Capstan', 'turns', 'Capstan turns the winch.', 'Capstan turns the winch.', { object: 'winch', object_type: 'item' }),
  fact('Capstan', 'turns', 'capstan turns the winch', 'Capstan turns the winch.', { object: 'winch', object_type: 'item' }), // same statement, value and object
  fact('Capstan', 'turns', 'The capstan is what turns the winch.', 'Capstan turns the winch.', { object: 'winch', object_type: 'item' }), // same kind, names, predicate, object, value, time
  fact('Capstan', 'turns', 'Capstan turns the winch each tide.', 'Capstan turns the winch.', { object: 'winch', object_type: 'item', value: 'each tide' }), // another value: kept
  fact('Capstan', 'hauls', 'Capstan hauls the chain.', 'Capstan hauls the heavy iron chain.', { object: 'chain', object_type: 'item' }), // invented quote, first
  fact('Capstan', 'hauls', 'Capstan hauls the chain.', 'Capstan hauls the chain.', { object: 'chain', object_type: 'item' }), // its verbatim twin: kept
  fact('Capstan', 'load_is', 'Capstan hauls a load.', 'Capstan hauls the chain.', { value: 'chain' }),
  fact('Capstan', 'load_is', 'Capstan hauls a load', 'Capstan hauls the chain.', { value: 'anchor' }), // same words once normalised, another value: kept
] })
check('repeats in one answer: the first verified one kept, two dropped; an unverified twin never wins; other values kept', pr.facts.map(f => [f.statement, f.value]),
  [['Capstan turns the winch.', null], ['Capstan turns the winch each tide.', 'each tide'], ['Capstan hauls the chain.', null], ['Capstan hauls a load.', 'chain'], ['Capstan hauls a load', 'anchor']])
check('…the invented quote counted as dropped, the repeats in the trace\'s dropped note', [pr.counts, sql(`select output_summary from model_calls where target_type = 'entity_proposal' and target_id = ?`, pr.id).map(r => r.output_summary)],
  [{ verified: 5, dropped: 1, off_topic: 0 }, ['proposed item "Capstan" with 8 facts (dropped: 2 repeating another fact)']])

// ---------- 6. The AI wallet: a refusal stores nothing ----------
const ADMIN = process.env.SITE_ADMIN_EMAIL ?? 'site-admin@check-seats.test'
const admin = session()
ok(await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } }), 'site admin login')
const view = ok(await admin('/api/admin/settings'), 'site settings')
const TEXT = view.models.find(m => m.purpose === 'extract').model.value
const setting = async (key, value) => ok(await admin('/api/admin/settings', { method: 'PUT', body: { key, value } }), key)
try {
  await setting(`price.${TEXT}`, { input_per_m: 1, output_per_m: 4, per_image: null, per_audio_min: null })
  await setting('wallet.enforced', true)
  const payer = session()
  ok(await payer('/api/auth/signup', { method: 'POST', body: { name: 'Wallet Writer', email: `wallet-${run}@entity-proposal-probe.test`, password: PASSWORD } }), 'wallet owner signup')
  const payerStudio = ok(await payer('/api/studios', { method: 'POST', body: { name: 'Wallet studio' } }), 'wallet studio')
  const payerProject = await newProject(payer, payerStudio.id, 'Wallet')
  const form = new FormData()
  form.append('files', new Blob([FERRY], { type: 'text/markdown' }), 'ferry.md')
  form.append('keep_whole', '1')
  const wdoc = ok(await payer('/api/documents', { method: 'POST', form }), 'wallet import').results[0]
  await sent('wallet on, e-mail not confirmed: the import makes no request', 0)
  const w = await payer(`/api/documents/${wdoc.document_id}/entity-proposal`, { method: 'POST', body: {} })
  check('a wallet refusal: 402 AI_TRIAL_NEEDS_EMAIL', [w.status, w.data.statusMessage], [402, 'AI_TRIAL_NEEDS_EMAIL'])
  await sent('…no model request', 0)
  check('…no proposal row, no model_calls row', [sql('select count(*) n from entity_proposals where project_id = ?', payerProject.id)[0].n, sql(`select count(*) n from model_calls where project_id = ? and target_type = 'entity_proposal'`, payerProject.id)[0].n], [0, 0])
} finally {
  for (const key of ['wallet.enforced', `price.${TEXT}`]) await admin('/api/admin/settings/reset', { method: 'POST', body: { key } })
}

db.close()
console.log('entity-proposal-probe: all checks passed')
