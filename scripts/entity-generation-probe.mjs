// Entity generation (c182, v1.1.0 B1), against meta-fake with throwaway accounts and real HTTP/MCP transport.
// A–B: names, aliases, the same-person question, unnamed entities, scope and validation before extraction.
// C–G: c184 attributes/sentences/claims, verified source versions, mapped dropped counts, entity links, human gate,
// rerun dedupe, rejected suggestions, instruction-only facts dropped, and new/changed/conflicting updates.
// H–J: viewer refusals, retired routes, MCP background work/provenance, and wallet refusals.
// L1–L7 preserve the first review's regression coverage: scoped names, unsupported values, inverse duplicates, immutable
// canon links, failed extraction cleanup, failed/stale runs, starter/completer attribution, dialog and baseline routing.
// L8–L12 reproduce round-2 failures on 5900e10 (raw output in .orka-evidence/c182/attempt3-old-confirm):
// exact full names/titles/aliases beat suffix matches (two exact matches ask); every other participant is in the quote or
// its paragraph; distinct red/blue facts survive reruns; failed entity calls fail baseline traces; every explicit empty-box
// tick makes a page on web or MCP after success, while a filled scope answer with no facts makes none.
// L13–L18 reproduce the attempt-4 delta on fb7d17d: local claim subjects, a quote about the selected entity (pronouns and
// subject-dropping allowed), distinct values despite the AI's same, Review provenance and Turkish update instructions.
// L19–L22 reproduce attempt-5 failures on 6afab57: capitalised Spanish/Turkish verbs are not names; a neighbouring sentence
// cannot supply the entity. Other names are recognised by sentence position, project identities (including stubs), or a
// capitalised mid-sentence mention elsewhere in the document. L13–L18 remain unchanged.
// S1-S7 (c206): a sentence found for several entities is stored once (kept-page rules, links on both pages, counts once,
// a twin of a pending candidate, a rerun, one decision for every page, Edit & accept, merge and unmerge).
// S8 (c211): applying a change, reverting it, or confirming a translation keeps linked_from (kept_on / also_on / Linked from).
// Queued replies use c184's actual attributes/sentences/claims wire format, in meta-fake's recorded provider envelope.
// These are controlled provider replies, not live model verification. ENTITY_RAW_DIR writes each step's JSON.
// Usage: node scripts/entity-generation-probe.mjs <url> <fake url> <isolated server cwd>/.data/storybible.db
// Meta mode: extraction model configured, wallet initially off, seats raised, SITE_ADMIN_EMAIL defaults to
// site-admin@check-seats.test (password correct horse battery staple). The probe restores wallet settings.
// Recorded mode: <url> <db> checks MODEL_OFFLINE only.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { DatabaseSync } from 'node:sqlite'

const base = (process.argv[2] ?? 'http://localhost:4382').replace(/\/$/, '')
const dbPath = process.argv.slice(3).find(a => a.endsWith('.db'))
if (!dbPath) throw new Error('Usage: node scripts/entity-generation-probe.mjs <url> [<fake url>] <db>')
const fake = (process.argv.slice(3).find(a => a !== dbPath) ?? '').replace(/\/$/, '')
const RAW = process.env.ENTITY_RAW_DIR
if (RAW) mkdirSync(RAW, { recursive: true })
const raw = (name, data) => { if (RAW) writeFileSync(join(RAW, `${name}.json`), JSON.stringify(data, null, 2)) }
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
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 600)}`); return r.data }
const code = r => r.data?.data?.code ?? r.data?.statusMessage
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
const sql = (q, ...a) => db.prepare(q).all(...a)
const one = (q, ...a) => sql(q, ...a)[0]

const owner = session()
ok(await owner('/api/auth/signup', { method: 'POST', body: { name: 'Gen Erator', email: `owner-${run}@entity-generation-probe.test`, password: PASSWORD } }), 'signup')
const studio = ok(await owner('/api/studios', { method: 'POST', body: { name: 'Generation Studio' } }), 'studio')
const newProject = async (as, studioId, name) => {
  const p = ok(await as('/api/projects', { method: 'POST', body: { name: `${name} (probe)`, studio_id: studioId, medium: 'prose' } }), name)
  // A person's calendar first, so the first import asks no calendar suggestion (it would add a model request).
  const cur = ok(await as(`/api/projects/${p.id}`), 'project').project
  ok(await as(`/api/projects/${p.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' }, calendar_version: cur.calendar_version } }), 'story days')
  return p
}
// Reference documents: no automatic extraction (a model request) on upload; Create entity is a person's explicit act and reads them.
const upload = async (as, filename, text) => {
  const form = new FormData()
  form.append('files', new Blob([text], { type: 'text/markdown' }), filename)
  form.append('keep_whole', '1')
  form.append('role', 'reference')
  const r = ok(await as('/api/documents', { method: 'POST', form }), `import ${filename}`).results[0]
  assert.equal(r.status, 'imported', JSON.stringify(r))
  return r
}
const health = await (await fetch(`${base}/api/health`)).json()

const LORE = `# The Old Scientist

An old scientist lives alone at the top of Ember Hill.

The old scientist built the signal tower in his youth.

Thomas Brandt visits him every winter.

Alternatif Thomas never visits.
`

// ---------- Recorded mode: refused, nothing stored ----------
if (health.model !== 'live') {
  const p = await newProject(owner, studio.id, 'Recorded')
  const doc = await upload(owner, 'lore.md', LORE)
  const r = await owner(`/api/documents/${doc.document_id}/entities`, { method: 'POST', body: {} })
  check('recorded mode: 409 MODEL_OFFLINE', [r.status, code(r)], [409, 'MODEL_OFFLINE'])
  check('…no run, no call', [one('select count(*) n from entity_runs where project_id = ?', p.id).n, one(`select count(*) n from model_calls where project_id = ? and target_type = 'entity_run'`, p.id).n], [0, 0])
  console.log('entity-generation-probe (recorded mode): all checks passed')
  process.exit(0)
}

if (!fake) throw new Error('Meta mode: pass the meta-fake url (see the header).')
const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
// The queue receives c184's real wire shape. `facts` below is only the fixture grouping shorthand used by older L blocks.
const reply = content => ({ fixture: 'chat-json-schema', content: JSON.stringify(content.facts ? {
  attributes: content.facts.filter(f => f.attribute), sentences: content.facts.filter(f => !f.attribute), claims: [],
} : content) })
async function sent(label, n) {
  const { requests, queued } = await fetch(`${fake}/_requests`).then(r => r.json())
  check(`${label}: ${n} model request(s), queue drained`, [requests.length, queued], [n, []])
  return requests.map(r => ({ system: r.body.messages?.find(m => m.role === 'system')?.content ?? '', user: r.body.messages?.find(m => m.role === 'user')?.content ?? '', model: r.body.model }))
}
await fetch(`${fake}/_requests`)
await fetch(`${fake}/_queue`, { method: 'DELETE' })

const project = await newProject(owner, studio.id, 'Ember')
const lore = await upload(owner, 'lore.md', LORE)
await sent('the reference import: no request', 0)
const brandt = ok(await owner('/api/entities', { method: 'POST', body: { name: 'Thomas Brandt', kind: 'character' } }), 'a page for Thomas Brandt')
const pages = () => sql('select id, name, analysis_name, kind, origin, aliases from entities where project_id = ? order by rowid', project.id)
const facts = () => sql('select * from facts where project_id = ? order by rowid', project.id)
const audits = type => sql('select rowid, target_id, detail from audit_events where project_id = ? and event_type = ? order by rowid', project.id, type).map(a => ({ ...a, detail: JSON.parse(a.detail) }))
const f = (subject, predicate, statement, quote, extra = {}) => {
  const attribute = ({ residence_is: 'location_at', lives_in: 'location_at', age_is: 'age_at', role_is: 'role' })[predicate]
  const compare = extra.compares ? { existing_id: extra.compares.fact_id, status: extra.compares.relation } : undefined
  return { subject, statement, quote, ...(extra.time && { time: extra.time }), ...(compare && { compare }),
    ...(attribute ? { attribute, value: extra.value ?? extra.object } : { about: extra.object && extra.object_type !== 'none' ? [extra.object] : [] }) }
}
const nm = (name, quote, extra = {}) => ({ name, type: 'character', aliases: [], unnamed: false, quote, same_as: [], ...extra })

// ---------- A. Box empty: the names tick-list ----------
const NAMES = { intent: 'create', names: [
  nm('Thomas Brandt', 'Thomas Brandt visits him every winter.'),
  nm('Alternatif Thomas', 'Alternatif Thomas never visits.'),
  nm('old scientist', 'An old scientist lives alone at the top of Ember Hill.', { unnamed: true }),
  nm('Ember Hill', 'An old scientist lives alone at the top of Ember Hill.', { type: 'location' }),
  nm('Captain Vell', 'Captain Vell sails at dawn.'), // the mention isn't in the text
  nm('Mara', 'The old scientist built the signal tower in his youth.'), // a real sentence that doesn't hold the name
  { name: '', quote: 'x' }, // malformed
] }
await queue([reply(NAMES)])
const a = ok(await owner(`/api/documents/${lore.document_id}/entities`, { method: 'POST', body: {} }), 'names step')
raw('A-names', a)
const [namesCall] = await sent('the names step', 1)
check('the call: the names prompt, no instruction, the project\'s page names, the document',
  [namesCall.system.includes('list the entities it mentions'), namesCall.system.includes('Language: this project\'s language'), namesCall.user.includes('No instruction: list only the entities the story carries.'), namesCall.user.includes('Thomas Brandt'), namesCall.user.includes('Alternatif Thomas never visits.')], [true, true, true, true, true])
check('model_calls: entity-names-v2, purpose extract, target entity_run', sql(`select prompt_version, purpose, target_id from model_calls where project_id = ? and target_type = 'entity_run'`, project.id).map(r => [r.prompt_version, r.purpose, r.target_id]), [['entity-names-v2', 'extract', a.id]])
check('mode names, offered, the instruction empty', [a.mode, a.status, a.instruction], ['names', 'offered', null])
check('the tick-list: four names (the unnamed one titled), dropped what the text doesn\'t hold',
  [a.names.map(n => [n.name, n.title, n.type]), a.dropped_names.map(d => [d.name, d.reason])],
  [[['Thomas Brandt', 'Thomas Brandt', 'character'], ['Alternatif Thomas', 'Alternatif Thomas', 'character'], ['old scientist', 'old scientist (unnamed)', 'character'], ['Ember Hill', 'Ember Hill', 'location']],
    [['', 'malformed'], ['Captain Vell', 'not_in_text'], ['Mara', 'not_in_text']]])
const byName = (v, n) => v.names.find(x => x.name === n)
check('Thomas Brandt matches its page by identity, no question', [byName(a, 'Thomas Brandt').match?.id, byName(a, 'Thomas Brandt').match?.by, byName(a, 'Thomas Brandt').question], [brandt.id, 'identity', null])
check('"Alternatif Thomas" asks one same-person question: Thomas Brandt or a new entity',
  [byName(a, 'Alternatif Thomas').match, byName(a, 'Alternatif Thomas').question], [null, { text: 'Is “Alternatif Thomas” the same as “Thomas Brandt”?', options: [{ value: brandt.id, label: 'Thomas Brandt', kind: 'entity' }, { value: 'new', label: 'A new entity', kind: 'new' }] }])
check('the old scientist and Ember Hill: no page, no question', [byName(a, 'old scientist').match, byName(a, 'old scientist').question, byName(a, 'Ember Hill').match], [null, null, null])
check('…each name\'s mention is the text\'s own words with its line', a.names.map(n => [n.quote, typeof n.line]), [['Thomas Brandt visits him every winter.', 'number'], ['Alternatif Thomas never visits.', 'number'], ['An old scientist lives alone at the top of Ember Hill.', 'number'], ['An old scientist lives alone at the top of Ember Hill.', 'number']])
check('nothing in facts, no page made yet', [facts().length, pages().length], [0, 1])
check('stored: the run row with its document version and prompt versions', [one('select status, mode, version, prompt_versions from entity_runs where id = ?', a.id)].map(r => [r.status, r.mode, r.version, JSON.parse(r.prompt_versions)]), [['offered', 'names', 1, { names: 'entity-names-v2', facts: 'entity-facts-v1' }]])

// ---------- B. Extraction refuses before any request ----------
const ext = (as, doc, body) => as(`/api/documents/${doc}/entities/extract`, { method: 'POST', body })
const bad = [
  await ext(owner, lore.document_id, { names: ['Thomas Brandt'] }),
  await ext(owner, lore.document_id, { run: a.id, names: ['Nobody'] }),
  await ext(owner, lore.document_id, { run: a.id, names: [] }),
  await ext(owner, lore.document_id, { run: a.id, names: ['Alternatif Thomas'] }),
  await ext(owner, lore.document_id, { run: a.id, names: ['Alternatif Thomas'], answers: { 'Alternatif Thomas': 'ent_0000000000000000' } }),
]
check('no run 400, an unknown name 400, nothing ticked 400, an unanswered question 400 (with the question), a made-up answer 400',
  [...bad.map(r => [r.status, code(r)]), bad[3].data.data?.question?.text], [[400, 'RUN_REQUIRED'], [400, 'BAD_NAMES'], [400, 'NOTHING_TICKED'], [400, 'ANSWER_NEEDED'], [400, 'BAD_ANSWER'], 'Is “Alternatif Thomas” the same as “Thomas Brandt”?'])
await sent('…no model request', 0)
check('…the run still offered, no page, no fact', [one('select status from entity_runs where id = ?', a.id).status, pages().length, facts().length], ['offered', 1, 0])

// ---------- C–G. c184's actual attributes / sentences / claims replies, through the orchestration ----------
const sentence = (subject, statement, quote, about = [], extra = {}) => ({ subject, statement, quote, about, ...extra })
const attribute = (subject, attribute, value, statement, quote, extra = {}) => ({ subject, attribute, value, statement, quote, ...extra })
const read = (as, doc, instruction = '') => as(`/api/documents/${doc}/entities`, { method: 'POST', body: { instruction } })
const VISIT = sentence('Thomas Brandt', 'Thomas Brandt visits every winter.', 'Thomas Brandt visits him every winter.')
const BUILT = sentence('old scientist', 'The old scientist built the signal tower in his youth.', 'The old scientist built the signal tower in his youth.')
const NEVER = sentence('Alternatif Thomas', 'Alternatif Thomas never visits.', 'Alternatif Thomas never visits.')
const ALL = { attributes: [], sentences: [VISIT, BUILT, NEVER, { ...BUILT },
  sentence('old scientist', 'The old scientist is 90.', 'The old scientist is 90.'),
  sentence('old scientist', 'The old scientist hums.', '')], claims: [] }
await queue([reply(ALL), reply(ALL), reply(ALL)])
const c = ok(await ext(owner, lore.document_id, { run: a.id, names: ['Thomas Brandt', 'Alternatif Thomas', 'old scientist'], answers: { 'Alternatif Thomas': 'new' } }), 'extract')
raw('C-extract', c)
await sent('one request per entity', 3)
const runFacts = facts().filter(x => x.origin === `entity-run:${a.id}`)
check('three distinct c184 sentences, all pending and linked', [c.status, runFacts.length, runFacts.every(x => x.kind === 'sentence' && x.status === 'pending'), one(`select count(*) n from facts f where f.origin = ? and not exists (select 1 from fact_entities fe where fe.fact_id = f.id)`, `entity-run:${a.id}`).n], ['done', 3, true, 0])
check('quotes verified against their stored passages', sql(`select e.verified, instr(p.text, e.quote) > 0 inside from evidence e join passages p on p.id = e.passage_id join facts f on f.id = e.fact_id where f.origin = ?`, `entity-run:${a.id}`).map(r => [r.verified, r.inside]), [[1, 1], [1, 1], [1, 1]])
const created = audits('entity.created').filter(e => e.detail.entity_run_id === a.id)
const cands = audits('candidate.created').filter(e => e.detail.entity_run_id === a.id)
check('new pages audited before their pending candidates', [created.length, Math.max(...created.map(e => e.rowid)) < Math.min(...cands.map(e => e.rowid))], [2, true])
check('c184 dropped counters mapped without the old bad_times crash', c.results.find(r => r.name === 'old scientist').dropped, { quote_not_found: 2, unquoted: 0, not_in_text: 0, malformed: 0, repeats: 1, off_topic: 2 })
await queue([reply(NAMES)])
const d = ok(await read(owner, lore.document_id), 'names again')
await queue([reply(ALL), reply(ALL), reply(ALL)])
const d2 = ok(await ext(owner, lore.document_id, { run: d.id, names: ['Thomas Brandt', 'Alternatif Thomas', 'old scientist'] }), 'extract again')
raw('D-rerun', d2)
check('unchanged document adds zero duplicate facts', [d2.results.flatMap(r => r.created_ids).length, facts().length], [0, 3])
const built = runFacts.find(x => x.statement === BUILT.statement)
ok(await owner(`/api/facts/${built.id}/review`, { method: 'POST', body: { decision: 'reject', rationale: 'Not this tower.' } }), 'reject')
await queue([reply({ intent: 'create', names: [nm('old scientist', 'An old scientist lives alone at the top of Ember Hill.', { unnamed: true })] }), reply({ sentences: [BUILT] })])
const rejected = ok(await read(owner, lore.document_id, "Create the old scientist's entity"), 'rejected rerun')
check('a rejected candidate stays rejected and is never made canon', [rejected.results[0].created_ids, rejected.results[0].skipped, one('select status from facts where id = ?', built.id).status], [[], { rejected: 1 }, 'rejected'])
const INSTR = "Create Thomas Brandt's entity. Thomas Brandt is 40 and a spy."
await queue([reply(NAMES), reply({ attributes: [
  attribute('Thomas Brandt', 'age_at', '40', 'Thomas Brandt is 40.', VISIT.quote),
  attribute('Thomas Brandt', 'role', 'spy', 'Thomas Brandt is a spy.', VISIT.quote),
], sentences: [VISIT, NEVER] })])
const narrowed = ok(await read(owner, lore.document_id, INSTR), 'scoped instruction')
raw('F-instruction', narrowed)
check('filled box only selects Thomas Brandt and cannot supply 40 or spy', [narrowed.names.map(n => n.name), narrowed.results[0].dropped.not_in_text, narrowed.results[0].created_ids], [['Thomas Brandt'], 2, []])

const origin = await upload(owner, 'brandt.md', '# Brandt\n\nThomas Brandt is a guard.\n\nOn Day 3 at 08:00 Thomas Brandt is at the Signal Tower.\n')
await queue([reply({ intent: 'create', names: [nm('Thomas Brandt', 'Thomas Brandt is a guard.')] }), reply({ attributes: [
  attribute('Thomas Brandt', 'role', 'guard', 'Thomas Brandt is a guard.', 'Thomas Brandt is a guard.'),
  attribute('Thomas Brandt', 'location_at', 'Signal Tower', 'Thomas Brandt is at the Signal Tower.', 'On Day 3 at 08:00 Thomas Brandt is at the Signal Tower.', { time: { from: 'D3 08:00', precision: 'exact' } }),
] })])
const g0 = ok(await read(owner, origin.document_id, 'Update Thomas Brandt'), 'current facts')
const canonIds = g0.results[0].created_ids
for (const id of canonIds) ok(await owner(`/api/facts/${id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'human accepts')
check('a person accepted two current facts', canonIds.length, 2)
const note = await upload(owner, 'winter.md', '# Winter\n\nThomas Brandt is a sailor.\n\nOn Day 3 at 08:00 Thomas Brandt is in Kessel.\n\nThomas Brandt keeps a dog named Rook.\n')
await queue([reply({ intent: 'update', names: [nm('Thomas Brandt', 'Thomas Brandt is a sailor.')] }), reply({ attributes: [
  attribute('Thomas Brandt', 'role', 'sailor', 'Thomas Brandt is a sailor.', 'Thomas Brandt is a sailor.', { compare: { status: 'changed', existing_id: canonIds[0] } }),
  attribute('Thomas Brandt', 'location_at', 'Kessel', 'Thomas Brandt is in Kessel.', 'On Day 3 at 08:00 Thomas Brandt is in Kessel.', { time: { from: 'D3 08:00', precision: 'exact' } }),
], sentences: [sentence('Thomas Brandt', 'Thomas Brandt keeps a dog named Rook.', 'Thomas Brandt keeps a dog named Rook.', ['Rook'])],
claims: [{ speaker: 'Thomas Brandt', about: 'Thomas Brandt', statement: 'Thomas Brandt keeps a dog named Rook.', quote: 'Thomas Brandt keeps a dog named Rook.' }] })])
const upd = ok(await read(owner, note.document_id, 'Update Thomas Brandt'), 'update')
raw('G-update', upd)
check('update classes use c184 compare and the existing canon', upd.results[0].facts.map(f => f.class).sort(), ['changed', 'conflicting', 'new', 'new'].sort())
check('claims preserve speaker; sentences preserve participants and links', sql(`select f.kind, f.speaker, f.participants from facts f where f.origin = ? and f.kind in ('sentence','claim') order by f.rowid`, `entity-run:${upd.id}`).map(f => [f.kind, f.speaker, JSON.parse(f.participants)]), [['sentence', null, ['Rook']], ['claim', 'Thomas Brandt', []]])
const { missingLinks } = await import('../server/utils/fact-links-core.ts')
check('all c184 roles are linked, including the claim speaker and sentence participants', missingLinks(db, project.id), [])
check('canon remains untouched', canonIds.map(id => one('select status from facts where id = ?', id).status), ['canon', 'canon'])
await fetch(`${fake}/_requests`)
check('closed run refuses another extraction', code(await ext(owner, lore.document_id, { run: a.id, names: ['Thomas Brandt'] })), 'RUN_CLOSED')

// ---------- H. A viewer; the retired c169 routes ----------
const viewer = session()
const link = ok(await owner('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), 'viewer invite')
ok(await viewer('/api/auth/signup', { method: 'POST', body: { name: 'Vi Ewer', email: `viewer-${run}@entity-generation-probe.test`, password: PASSWORD } }), 'viewer signup')
ok(await viewer(`/api/invites/${link.token}/accept`, { method: 'POST' }), 'viewer joins')
const vNames = await viewer(`/api/documents/${lore.document_id}/entities`, { method: 'POST', body: {} })
const vExt = await ext(viewer, lore.document_id, { run: d.id, names: ['Thomas Brandt'] })
check('a viewer: 403 on both steps, reads the run', [vNames.status, vExt.status, (await viewer(`/api/entity-runs/${a.id}`)).status, ok(await viewer(`/api/entity-runs?document=${lore.document_id}`), 'runs').length >= 4], [403, 403, 200, true])
const old1 = await owner(`/api/documents/${lore.document_id}/entity-proposal`, { method: 'POST', body: {} })
const old2 = await owner('/api/entity-proposals/eprop_0000000000000000/apply', { method: 'POST', body: { target: 'new', match_key: null } })
check('c169\'s routes retired: 410 USE_ENTITY_GENERATION', [[old1.status, code(old1)], [old2.status, code(old2)]], [[410, 'USE_ENTITY_GENERATION'], [410, 'USE_ENTITY_GENERATION']])
await sent('…no request', 0)

// ---------- I. MCP: one door, in the background ----------
const token = ok(await owner('/api/agent-tokens', { method: 'POST', body: { name: 'Foton', level: 'propose' } }), 'propose token')
const client = new Client({ name: 'entity-generation-probe', version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
const mcp = async (name, args) => { const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 30_000 }); return { isError: !!r.isError, data: JSON.parse(r.content[0].text) } }
const until = async (id, done) => {
  for (let i = 0; i < 120; i++) { const r = await mcp('ct_entity', { action: 'generate_status', run: id }); if (done(r.data.status)) return r; await sleep(500) }
  throw new Error(`run ${id} not settled after 60 s`)
}
const actions = (await client.listTools()).tools.find(t => t.name === 'ct_entity').inputSchema.properties.action.enum
check('ct_entity: generate and generate_status, the c169 actions gone', [actions.includes('generate'), actions.includes('generate_status'), actions.some(x => x.startsWith('proposal_') || x === 'from_document')], [true, true, false])
const rook = await upload(owner, 'rook.md', `# Rook

Rook the dog sleeps by the fire.
`)
await queue([{ ...reply({ intent: 'create', names: [nm('Rook', 'Rook the dog sleeps by the fire.')] }), delay_ms: 31_000 }])
const t0 = Date.now()
const m0 = await mcp('ct_entity', { action: 'generate', document: 'rook.md' })
check('MCP generate with a 31 s model: answers in < 2 s, the run reading', [m0.isError, Date.now() - t0 < 2000, m0.data.status, m0.data.via], [false, true, 'reading', 'mcp'])
const early = await mcp('ct_entity', { action: 'generate', document: 'rook.md', run: m0.data.id, names: ['Rook'] })
check('…step 2 while it reads: refused RUN_NOT_READY', [early.isError, early.data.error?.reason ?? early.data.error?.code], [true, 'RUN_NOT_READY'])
const m1 = await until(m0.data.id, s => s !== 'reading')
check('generate_status: offered, Rook a new name', [m1.data.status, m1.data.names.map(n => [n.name, n.match?.name ?? null, n.question])], ['offered', [['Rook', null, null]]])
await sent('…one model request', 1)
await queue([reply({ facts: [f('Rook', 'sleeps_by', 'Rook sleeps by the fire.', 'Rook the dog sleeps by the fire.', { object: 'fire', object_type: 'none' })] })])
const m2 = await mcp('ct_entity', { action: 'generate', document: 'rook.md', run: m0.data.id, names: ['Rook'] })
check('step 2 over MCP: answers at once, extracting', [m2.isError, m2.data.status], [false, 'extracting'])
const m3 = await until(m0.data.id, s => s === 'done' || s === 'failed')
raw('I-mcp', m3.data)
await sent('…one more request', 1)
const viaAgent = facts().filter(x => x.origin === `entity-run:${m0.data.id}`)
check('the page first (Rook, generated), one pending candidate marked as the agent\'s, linked', [m3.data.status, m3.data.results.map(r => [r.entity.name, r.entity.created]), viaAgent.map(x => [x.status, !!x.proposed_by_token]), one('select count(*) n from fact_entities where fact_id = ?', viaAgent[0].id).n],
  ['done', [['Rook', true]], [['pending', true]], 1])
check('…the run says it came over MCP; the audit too', [m3.data.via, audits('entity.run_started').filter(x => x.target_id === m0.data.id).map(x => [x.detail.via, x.detail.token_name])], ['mcp', [['mcp', 'Foton']]])
const accept = await mcp('ct_review', { action: 'accept', fact_id: viaAgent[0].id })
check('accepting over MCP is refused (a person decides canon)', [accept.isError, accept.data.error?.code, one('select status from facts where id = ?', viaAgent[0].id).status], [true, 'FORBIDDEN', 'pending'])

// ---------- L. Review c182r (attempt 2): each block reproduces one finding; a failing block is reported and the rest still run ----------
const failures = []
async function block(name, fn) {
  try { await fn() } catch (e) { failures.push(name); console.log(`FAIL ${name}: ${(e.message ?? String(e)).split('\n').slice(0, 6).join(' | ')}`) }
  finally { await fetch(`${fake}/_queue`, { method: 'DELETE' }); await fetch(`${fake}/_requests`) }
}
const runRow = id => one('select * from entity_runs where id = ?', id)
// A second owner and project, so the owner's 20 runs per 10 minutes aren't used up and nothing here touches the lore project.
const harbourOwner = session()
ok(await harbourOwner('/api/auth/signup', { method: 'POST', body: { name: 'Harbour Owner', email: `harbour-${run}@entity-generation-probe.test`, password: PASSWORD } }), 'harbour signup')
const harbourStudio = ok(await harbourOwner('/api/studios', { method: 'POST', body: { name: 'Harbour Studio' } }), 'harbour studio')
const harbour = await newProject(harbourOwner, harbourStudio.id, 'Harbour')
const hpages = () => sql('select id, name from entities where project_id = ? order by rowid', harbour.id)
const hfacts = () => sql('select * from facts where project_id = ? order by rowid', harbour.id)
const hstart = (doc, body) => harbourOwner(`/api/documents/${doc}/entities`, { method: 'POST', body })

// L1. A full name selects that entity only; a word that fits more than one asks which, before anything is extracted.
await block('L1 a full name selects one entity', async () => {
  const BOTH = { intent: 'update', names: [nm('Thomas Brandt', 'Thomas Brandt visits him every winter.'), nm('Alternatif Thomas', 'Alternatif Thomas never visits.')] }
  await queue([reply(BOTH), reply({ facts: [] })])
  const full = ok(await owner(`/api/documents/${lore.document_id}/entities`, { method: 'POST', body: { instruction: 'Update Thomas Brandt' } }), 'Update Thomas Brandt')
  raw('L1-full', full)
  await sent('"Update Thomas Brandt": names + one entity', 2)
  check('"Update Thomas Brandt": Thomas Brandt only, Alternatif Thomas out of scope', [full.names.map(n => n.name), full.dropped_names.map(x => [x.name, x.reason]), full.results.map(r => r.name)],
    [['Thomas Brandt'], [['Alternatif Thomas', 'out_of_scope']], ['Thomas Brandt']])
  await queue([reply(BOTH)])
  const part = ok(await owner(`/api/documents/${lore.document_id}/entities`, { method: 'POST', body: { instruction: 'Update Thomas' } }), 'Update Thomas')
  raw('L1-partial', part)
  await sent('"Update Thomas": the names step only', 1)
  check('"Update Thomas" fits both: one question, nothing extracted yet', [part.status, part.names.map(n => n.name), part.scope_question?.names, part.results],
    ['offered', ['Thomas Brandt', 'Alternatif Thomas'], ['Thomas Brandt', 'Alternatif Thomas'], []])
  check('…the question names the word', /“Thomas”/.test(part.scope_question?.text ?? ''), true)
  await queue([reply({ facts: [] })])
  const picked = ok(await ext(owner, lore.document_id, { run: part.id, names: ['Alternatif Thomas'] }), 'tick one')
  await sent('…ticking one answers it: one entity read', 1)
  check('…only the ticked one', picked.results.map(r => r.name), ['Alternatif Thomas'])
})

// L2. The quote must hold what the fact says: an attribute's value and the other participant in its own quote.
await block('L2 an instruction value through an unrelated quote', async () => {
  const nora = await upload(harbourOwner, 'nora.md', '# Nora\n\nNora repairs clocks.\n\nThe ferry crosses the Oslofjord at dawn.\n')
  await queue([reply({ intent: 'update', names: [nm('Nora', 'Nora repairs clocks.')] }), reply({ facts: [
    f('Nora', 'residence_is', 'Nora lives in Oslo.', 'Nora repairs clocks.', { value: 'Oslo' }),
    f('Nora', 'visits', 'Nora visits Mara.', 'Nora repairs clocks.', { kind: 'relationship', object: 'Mara', object_type: 'character' }),
    f('Nora', 'repairs', 'Nora repairs clocks.', 'Nora repairs clocks.', { object: 'clocks', object_type: 'none' }),
  ] })])
  const r = ok(await hstart(nora.document_id, { instruction: 'Update Nora: residence Oslo.' }), 'Update Nora')
  raw('L2-nora', r)
  await sent('names + one entity', 2)
  check('only the fact its quote holds is made; Oslo (the text says Oslofjord) and Mara (not in that sentence) dropped not_in_text',
    [r.results[0].facts.map(x => x.statement), r.results[0].dropped.not_in_text, hfacts().map(x => x.value)], [['Nora repairs clocks.'], 2, [null]])
})

// L3. The same sentence, the same two participants, the same relation read from the other side: one fact.
await block('L3 a reworded duplicate on rerun', async () => {
  const ferry = await upload(harbourOwner, 'ferry.md', '# Ferry\n\nThomas owns the ferry.\n')
  const names = reply({ intent: 'update', names: [nm('Thomas', 'Thomas owns the ferry.')] })
  await queue([names, reply({ facts: [f('Thomas', 'owns', 'Thomas owns the ferry.', 'Thomas owns the ferry.', { kind: 'relationship', object: 'ferry', object_type: 'item' })] })])
  const r1 = ok(await hstart(ferry.document_id, { instruction: 'Update Thomas' }), 'Update Thomas 1')
  await queue([names, reply({ sentences: [sentence('Thomas', 'The ferry belongs to Thomas.', 'Thomas owns the ferry.', ['ferry'])] })])
  const r2 = ok(await hstart(ferry.document_id, { instruction: 'Update Thomas' }), 'Update Thomas 2')
  raw('L3-ferry', [r1, r2])
  await sent('two runs', 4)
  check('first run makes "Thomas owns the ferry."; the second makes nothing ("belongs to" is the same relation, same)', [r1.results[0].created_ids.length, r2.results[0].created_ids.length, r2.results[0].same,
    hfacts().filter(x => x.statement.includes('ferry')).map(x => x.statement)], [1, 0, 1, ['Thomas owns the ferry.']])
})

// L4. Generation never touches an existing fact: not its links, statement or evidence; the AI's "same" is a skip.
await block('L4 generation rewrites canon links', async () => {
  const coats = await upload(harbourOwner, 'coats.md', '# Coats\n\nLena mends coats. Victor sells them at the market.\n')
  await queue([reply({ intent: 'create', names: [nm('Lena', 'Lena mends coats.')] }), reply({ facts: [f('Lena', 'mends', 'Lena mends coats.', 'Lena mends coats.', { object: 'coats', object_type: 'none' })] })])
  const r1 = ok(await hstart(coats.document_id, { instruction: 'Create Lena\'s entity' }), 'Lena')
  await sent('Lena', 2)
  const lenaId = r1.results[0].created_ids[0]
  ok(await harbourOwner(`/api/facts/${lenaId}/review`, { method: 'POST', body: { decision: 'accept' } }), 'a person accepts Lena\'s fact')
  const snap = () => ({ fact: one('select subject, predicate, object, value, statement, status, decided_by from facts where id = ?', lenaId), evidence: sql('select id, passage_id, quote from evidence where fact_id = ?', lenaId), links: sql('select entity_id, role from fact_entities where fact_id = ? order by entity_id, role', lenaId) })
  const before = snap()
  await queue([reply({ intent: 'create', names: [nm('Victor', 'Victor sells them at the market.')] }), reply({ facts: [f('Victor', 'sells', 'Victor sells coats at the market.', 'Victor sells them at the market.', { compares: { fact_id: lenaId, relation: 'same' } })] })])
  const r2 = ok(await hstart(coats.document_id, { instruction: 'Create Victor\'s entity' }), 'Victor')
  raw('L4-victor', r2)
  await sent('Victor', 2)
  check('the canon fact "Lena mends coats." is exactly as the person accepted it (links, statement, evidence)', snap(), before)
  check('…the unrelated same classification is ignored: Victor gets a new pending fact', [r2.results[0].created_ids.length, r2.results[0].merged, r2.results[0].same], [1, 0, 0])
})

// L5. A failed extraction leaves no page: the page is written with its facts.
await block('L5 a provider error leaves no page', async () => {
  const irene = await upload(harbourOwner, 'irene.md', '# Irene\n\nIrene keeps the lighthouse.\n')
  await queue([reply({ intent: 'create', names: [nm('Irene', 'Irene keeps the lighthouse.')] })])
  const n = ok(await hstart(irene.document_id, {}), 'Irene names')
  await queue([{ fixture: 'error-bad-model' }])
  const x = await harbourOwner(`/api/documents/${irene.document_id}/entities/extract`, { method: 'POST', body: { run: n.id, names: ['Irene'] } })
  raw('L5-error', x.data)
  await sent('names + the failed entity', 2)
  check('the entity failed, no page "Irene", no fact', [x.data.results?.[0]?.status, hpages().some(p => p.name === 'Irene'), hfacts().filter(f => f.origin === `entity-run:${n.id}`).length], ['failed', false, 0])
})
await block('L5 a new version mid-extraction leaves no page', async () => {
  const vale = await upload(harbourOwner, 'vale.md', '# Vale\n\nVale rows the boat.\n')
  await queue([reply({ intent: 'create', names: [nm('Vale', 'Vale rows the boat.')] })])
  const n = ok(await hstart(vale.document_id, {}), 'Vale names')
  await queue([{ ...reply({ facts: [f('Vale', 'rows', 'Vale rows the boat.', 'Vale rows the boat.', { object: 'boat', object_type: 'none' })] }), delay_ms: 2500 }])
  const pending = harbourOwner(`/api/documents/${vale.document_id}/entities/extract`, { method: 'POST', body: { run: n.id, names: ['Vale'] } })
  await sleep(800)
  await upload(harbourOwner, 'vale.md', '# Vale\n\nVale rows the boat.\n\nVale sings.\n')
  const x = await pending
  raw('L5-v2', x.data)
  await sent('names + the entity', 2)
  check('409 DOCUMENT_CHANGED, the run failed, no page "Vale", no fact', [x.status, code(x), runRow(n.id).status, runRow(n.id).error_code, hpages().some(p => p.name === 'Vale'), hfacts().filter(f => f.origin === `entity-run:${n.id}`).length],
    [409, 'DOCUMENT_CHANGED', 'failed', 'DOCUMENT_CHANGED', false, 0])
})

// L6. Provenance and replay.
await block('L6 a failed names step is stored', async () => {
  const doc = await upload(harbourOwner, 'quay.md', '# Quay\n\nOrla mends nets on the quay.\n')
  await queue([{ fixture: 'error-bad-model' }])
  const x = await hstart(doc.document_id, {})
  await sent('one failed request', 1)
  const rows = sql('select status, error, error_code from entity_runs where document_id = ?', doc.document_id)
  check('a refused names step answers an error and stores the run, failed, with a plain error', [x.status >= 400, rows.length, rows[0]?.status, !!rows[0]?.error], [true, 1, 'failed', true])
})
await block('L6 an old version id is refused', async () => {
  const v1 = await upload(harbourOwner, 'pier.md', '# Pier\n\nPell fishes off the pier.\n')
  await upload(harbourOwner, 'pier.md', '# Pier\n\nPell fishes off the pier.\n\nPell sleeps.\n')
  const x = await hstart(v1.document_id, {})
  await sent('no request', 0)
  check('Create entity on version 1 after version 2: 409 DOCUMENT_CHANGED, nothing stored', [x.status, code(x), one('select count(*) n from entity_runs where document_id = ?', v1.document_id).n], [409, 'DOCUMENT_CHANGED', 0])
})
await block('L6 a background run racing a new version is marked stale', async () => {
  const mast = await upload(harbourOwner, 'mast.md', '# Mast\n\nMira climbs the mast.\n')
  await queue([{ ...reply({ intent: 'create', names: [nm('Mira', 'Mira climbs the mast.')] }), delay_ms: 2000 }])
  const started = ok(await hstart(mast.document_id, { instruction: 'Create Mira\'s entity', background: true }), 'background Mira')
  await sleep(500)
  await upload(harbourOwner, 'mast.md', '# Mast\n\nMira climbs the mast.\n\nMira waves.\n')
  let r
  for (let i = 0; i < 40; i++) { r = runRow(started.id); if (r.status !== 'reading') break; await sleep(250) }
  await sent('the names request', 1)
  check('the run failed DOCUMENT_CHANGED (not offered, not silent)', [r.status, r.error_code, hpages().some(p => p.name === 'Mira')], ['failed', 'DOCUMENT_CHANGED', false])
})
await block('L6 an offered run whose document changed is closed', async () => {
  const net = await upload(harbourOwner, 'net.md', '# Net\n\nNell mends the net.\n')
  await queue([reply({ intent: 'create', names: [nm('Nell', 'Nell mends the net.')] })])
  const n = ok(await hstart(net.document_id, {}), 'Nell names')
  await upload(harbourOwner, 'net.md', '# Net\n\nNell mends the net.\n\nNell rests.\n')
  const x = await harbourOwner(`/api/documents/${net.document_id}/entities/extract`, { method: 'POST', body: { run: n.id, names: ['Nell'] } })
  await sent('the names request only', 1)
  check('409 DOCUMENT_CHANGED and the run no longer offered (failed, stale)', [x.status, code(x), runRow(n.id).status, runRow(n.id).error_code], [409, 'DOCUMENT_CHANGED', 'failed', 'DOCUMENT_CHANGED'])
})
await block('L6 who started and who completed', async () => {
  await queue([reply({ intent: 'create', names: [nm('Rook', 'Rook the dog sleeps by the fire.')] })])
  const n = ok(await owner(`/api/documents/${rook.document_id}/entities`, { method: 'POST', body: {} }), 'Rook names on the web')
  await queue([reply({ facts: [] })])
  const m = await mcp('ct_entity', { action: 'generate', document: 'rook.md', run: n.id, names: ['Rook'] })
  check('MCP completes it', m.isError, false)
  const done = await until(n.id, s => s === 'done' || s === 'failed')
  await sent('names + Rook', 2)
  const row = runRow(n.id)
  check('started on the web by the owner, completed over MCP by Foton\'s token', [row.token_id, row.created_by === row.completed_by, row.completed_token_id, done.data.started?.via, done.data.completed?.via, done.data.completed?.token_name],
    [null, true, token.id, 'web', 'mcp', 'Foton'])
})

// L7. Nothing calls a retired route: the dialog uses entity generation, and the baseline's adapter for c182 runs it.
await block('L7 the dialog calls the new routes', async () => {
  const { readFileSync } = await import('node:fs')
  const vue = readFileSync(new URL('../app/components/EntityFromDocument.vue', import.meta.url), 'utf8')
  check('EntityFromDocument.vue: no retired route, the names step and extract', [/entity-proposal|entity-proposals\/[^`'"]*\/apply/.test(vue.replace(/^\s*\/\/.*$/gm, '')), vue.includes('/entities`'), vue.includes('/entities/extract`')], [false, true, true])
})
await block('L7 the baseline adapter runs entity generation', async () => {
  const { entityGenerationAdapter } = await import('./lib/baseline-entity-adapter.mjs')
  const api = async (path, opts = {}) => { const r = await harbourOwner(path, opts); if (r.status >= 300) throw new Error(`${path}: ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`); return r.data }
  const text = '# Buoy\n\nBria paints the buoy red.\n'
  const adapter = entityGenerationAdapter({ api, mcp: null, client: null, db, sources: new Map([['buoy', { source: text, path: 'buoy.md' }]]) })
  const up = await adapter.upload({ id: 'buoy' })
  await queue([reply({ intent: 'create', names: [nm('Bria', 'Bria paints the buoy red.')] }), reply({ facts: [f('Bria', 'paints', 'Bria paints the buoy red.', 'Bria paints the buoy red.', { object: 'buoy', object_type: 'item' })] })])
  const r = await adapter.generate(up.document_id, '')
  await sent('the adapter: names + Bria', 2)
  const trace = adapter.trace(r, harbour.id)
  check('adapter: a c182 run, done, one candidate with its cited passage, its live trace (names + facts calls)', [adapter.id, r.status, r.results.map(x => x.created_ids.length), r.facts.map(x => [x.statement, !!x.passage_id]), trace.calls.length, trace.status],
    ['c182-entity-generation', 'done', [1], [['Bria paints the buoy red.', true]], 2, 'ok'])
})

// L8–L12: round-2 review, also run unchanged against 5900e10 before rebasing.
const roundOwner = session()
ok(await roundOwner('/api/auth/signup', { method: 'POST', body: { name: 'Round Two', email: `round-${run}@entity-generation-probe.test`, password: PASSWORD } }), 'round signup')
const roundStudio = ok(await roundOwner('/api/studios', { method: 'POST', body: { name: 'Round Two' } }), 'round studio')
const roundProject = await newProject(roundOwner, roundStudio.id, 'Round Two')
const roundStart = (doc, instruction = '') => roundOwner(`/api/documents/${doc}/entities`, { method: 'POST', body: { instruction } })
await block('L8 exact name beats suffix match', async () => {
  for (const name of ['Thomas Brand', 'Thomas Brandt']) ok(await roundOwner('/api/entities', { method: 'POST', body: { name, kind: 'character' } }), name)
  const doc = await upload(roundOwner, 'brands.md', '# Brands\n\nThomas Brand rows.\n\nThomas Brandt sails.\n\nDr. Thomas Brand and Dr. Thomas Brandt are both captains.\n')
  await queue([reply({ intent: 'update', names: [nm('Thomas Brand', 'Thomas Brand rows.'), nm('Thomas Brandt', 'Thomas Brandt sails.')] }), reply({ facts: [] }), reply({ facts: [] })])
  const r = ok(await roundStart(doc.document_id, 'Update Thomas Brandt'), 'exact name')
  raw('L8-exact', r)
  check('exact full name wins over a shorter suffix match', r.results.map(x => x.name), ['Thomas Brandt'])
  await fetch(`${fake}/_queue`, { method: 'DELETE' })
  const titles = [nm('Thomas Brand', 'Thomas Brand rows.', { aliases: ['Dr. Thomas Brand'] }), nm('Thomas Brandt', 'Thomas Brandt sails.', { aliases: ['Dr. Thomas Brandt'] })]
  await queue([reply({ intent: 'update', names: titles }), reply({ sentences: [] })])
  const titled = ok(await roundStart(doc.document_id, 'Update Dr. Thomas Brandt'), 'exact title')
  raw('L8-title', titled)
  check('exact title alias also wins', titled.results.map(x => x.name), ['Thomas Brandt'])
  await queue([reply({ intent: 'update', names: titles.map(n => ({ ...n, aliases: ['Captain'] })) })])
  const tied = ok(await roundStart(doc.document_id, 'Update Captain'), 'two exact aliases')
  raw('L8-two-exact', tied)
  check('two exact aliases ask a scope question', [tied.status, tied.scope_question?.names], ['offered', ['Thomas Brand', 'Thomas Brandt']])
})
await block('L9 a pronoun cannot supply another participant', async () => {
  const doc = await upload(roundOwner, 'pronoun.md', '# Clocks\n\nNora repairs her clocks.\n\nMara lives in Oslo.\n')
  await queue([reply({ intent: 'update', names: [nm('Nora', 'Nora repairs her clocks.')] }), reply({
    attributes: [attribute('Nora', 'location_at', 'Oslo', 'Nora lives in Oslo.', 'Nora repairs her clocks.')],
    sentences: [sentence('Nora', 'Nora lives in Oslo.', 'Nora repairs her clocks.', ['Oslo']), sentence('Nora', 'Nora lives in Oslo.', 'Nora repairs her clocks.')],
  })])
  const r = ok(await roundStart(doc.document_id, 'Update Nora: Nora lives in Oslo.'), 'Nora pronoun')
  raw('L9-pronoun', r)
  check('Oslo elsewhere in the document and her in the quote never support Oslo here, with or without model participants', [r.results[0].created_ids.length, r.results[0].dropped.not_in_text], [0, 3])
})
await block('L10 distinct values survive rerun', async () => {
  ok(await roundOwner('/api/entities', { method: 'POST', body: { name: 'Thomas', kind: 'character' } }), 'Thomas page')
  const doc = await upload(roundOwner, 'crates.md', '# Crates\n\nThomas carries red crates and blue crates.\n')
  const names = reply({ intent: 'update', names: [nm('Thomas', 'Thomas carries red crates and blue crates.')] })
  const runs = []
  for (const value of ['red', 'blue', 'red', 'blue']) {
    await queue([names, reply({ facts: [f('Thomas', 'carries', `Thomas carries ${value} crates.`, 'Thomas carries red crates and blue crates.', { object: 'crates', object_type: 'none', value })] })])
    runs.push(ok(await roundStart(doc.document_id, 'Update Thomas'), value))
  }
  raw('L10-values', runs)
  check('red and blue are distinct; each subsequent rerun is a duplicate', runs.map(r => r.results[0].created_ids.length), [1, 1, 0, 0])
})
await block('L11 baseline traces include failed entity calls', async () => {
  const { entityGenerationAdapter } = await import('./lib/baseline-entity-adapter.mjs')
  const doc = await upload(roundOwner, 'irene.md', '# Irene\n\nIrene keeps the lighthouse.\n')
  const api = async (path, opts = {}) => ok(await roundOwner(path, opts), path)
  const adapter = entityGenerationAdapter({ api, db, sources: new Map() })
  await queue([reply({ intent: 'update', names: [nm('Irene', 'Irene keeps the lighthouse.')] }), { fixture: 'error-bad-model' }])
  const r = await adapter.generate(doc.document_id, 'Update Irene')
  const trace = adapter.trace(r, roundProject.id)
  raw('L11-trace', trace)
  check('a failed entity call is a failed baseline trace', [trace.status, trace.calls.map(c => c.status)], ['failed', ['ok', 'failed']])
})
await block('L12 every explicit tick makes a stub, filled scope never does', async () => {
  const doc = await upload(roundOwner, 'stubs.md', '# Names\n\nOrin waves.\n\nOren waves.\n\nOpal waves.\n')
  const names = reply({ intent: 'create', names: [nm('Orin', 'Orin waves.'), nm('Oren', 'Oren waves.')] })
  await queue([names])
  const n = ok(await roundStart(doc.document_id), 'web names')
  await queue([reply({ facts: [] })])
  const web = ok(await ext(roundOwner, doc.document_id, { run: n.id, names: ['Orin'] }), 'web tick')
  check('explicit web tick makes an empty page after success', !!web.results[0].entity?.created, true)
  // The existing MCP client belongs to the lore project: use a new document there for its explicit tick.
  const agentDoc = await upload(owner, 'agent-stub.md', '# Opal\n\nOpal waves.\n')
  await queue([reply({ intent: 'create', names: [nm('Opal', 'Opal waves.')] })])
  const offered = await mcp('ct_entity', { action: 'generate', document: agentDoc.document_id })
  await until(offered.data.id, s => s === 'offered' || s === 'failed')
  await queue([reply({ facts: [] })])
  await mcp('ct_entity', { action: 'generate', document: agentDoc.document_id, run: offered.data.id, names: ['Opal'] })
  const agent = await until(offered.data.id, s => s === 'done' || s === 'failed')
  raw('L12-agent-stub', agent.data)
  const agentStub = !!agent.data.results[0].entity?.created
  const scopeDoc = await upload(roundOwner, 'scope-stubs.md', '# Two Thomases\n\nThomas Vale waves.\n\nThomas Vane waves.\n')
  await queue([reply({ intent: 'update', names: [nm('Thomas Vale', 'Thomas Vale waves.'), nm('Thomas Vane', 'Thomas Vane waves.')] })])
  const scope = ok(await roundStart(scopeDoc.document_id, 'Update Thomas'), 'scope question')
  await queue([reply({ facts: [] })])
  const done = ok(await ext(roundOwner, scopeDoc.document_id, { run: scope.id, names: ['Thomas Vale'] }), 'scope answer')
  raw('L12-scope-stub', done)
  check('answering a filled scope question cannot make an empty page', done.results[0].entity, null)
  check('explicit MCP tick makes the same empty page', agentStub, true)
})

// ---------- Attempt 4: PM's grounding and same-value rules ----------
const deltaOwner = session()
ok(await deltaOwner('/api/auth/signup', { method: 'POST', body: { name: 'Delta Writer', email: `delta-${run}@entity-generation-probe.test`, password: PASSWORD } }), 'delta signup')
const deltaStudio = ok(await deltaOwner('/api/studios', { method: 'POST', body: { name: 'Delta' } }), 'delta studio')
const deltaProject = await newProject(deltaOwner, deltaStudio.id, 'Delta')
const deltaStart = (doc, instruction) => read(deltaOwner, doc, instruction)
await block('L13 a claim subject must be local', async () => {
  const quote = 'Nora says, “She repairs her clocks.”'
  const doc = await upload(deltaOwner, 'claim-subject.md', `# Clocks\n\n${quote}\n\nMara lives in Oslo.\n`)
  await queue([reply({ intent: 'update', names: [nm('Nora', quote)] }), reply({ claims: [
    { speaker: 'Nora', about: 'Mara', statement: 'She repairs her clocks.', quote },
  ] })])
  const r = ok(await deltaStart(doc.document_id, 'Update Nora'), 'local claim subject')
  raw('L13-claim-subject', r)
  check('a claim about Mara elsewhere cannot use Nora’s quote', [r.results[0].created_ids.length, r.results[0].dropped.not_in_text], [0, 1])
})
await block('L14 the quote must be about the selected entity', async () => {
  const doc = await upload(deltaOwner, 'wrong-person.md', '# Clocks\n\nNora waits.\n\nMara lives in Oslo.\n\nShe fixes her clocks.\n')
  await queue([reply({ intent: 'update', names: [nm('Nora', 'Nora waits.')] }), reply({ sentences: [
    sentence('Nora', 'Nora lives in Oslo.', 'Mara lives in Oslo.'),
    sentence('Nora', 'Nora fixes her clocks.', 'She fixes her clocks.'),
  ] })])
  const r = ok(await deltaStart(doc.document_id, 'Update Nora'), 'quote about entity')
  raw('L14-about-entity', r)
  check('Mara’s quote is dropped while She keeps the valid pronoun control', [r.results[0].facts.map(f => f.statement), r.results[0].dropped.not_in_text], [['Nora fixes her clocks.'], 1])
})
await block('L15 the AI same cannot hide a different value', async () => {
  const quote = 'Thomas carries red crates and blue crates.'
  const doc = await upload(deltaOwner, 'same-crates.md', `# Crates\n\n${quote}\n`)
  const names = reply({ intent: 'update', names: [nm('Thomas', quote)] })
  await queue([names, reply({ sentences: [sentence('Thomas', 'Thomas carries red crates.', quote)] })])
  const red = ok(await deltaStart(doc.document_id, 'Update Thomas'), 'red crates')
  const id = red.results[0].created_ids[0]
  assert.ok(id)
  await queue([names, reply({ sentences: [sentence('Thomas', 'Thomas carries blue crates.', quote, [], { compare: { status: 'same', existing_id: id } })] })])
  const blue = ok(await deltaStart(doc.document_id, 'Update Thomas'), 'blue crates marked same')
  raw('L15-same-values', { red, blue })
  check('a distinct blue fact is created despite same pointing at red', [blue.results[0].created_ids.length, blue.results[0].same], [1, 0])
  await queue([names, reply({ sentences: [sentence('Thomas', 'Thomas carries blue crates.', quote, [], { compare: { status: 'same', existing_id: id } })] })])
  const again = ok(await deltaStart(doc.document_id, 'Update Thomas'), 'blue rerun')
  check('the blue rerun is still deduplicated', [again.results[0].created_ids.length, again.results[0].same], [0, 1])
})
await block('L15 the AI same cannot hide a different object', async () => {
  const quote = 'Nora visits Red Quay and Blue Quay.'
  const doc = await upload(deltaOwner, 'same-objects.md', `# Quays\n\n${quote}\n`)
  const names = reply({ intent: 'update', names: [nm('Nora', quote)] })
  await queue([names, reply({ attributes: [attribute('Nora', 'location_at', 'Red Quay', 'Nora is at Red Quay.', quote)] })])
  const red = ok(await deltaStart(doc.document_id, 'Update Nora'), 'Red Quay')
  const id = red.results[0].created_ids[0]
  assert.ok(id)
  await queue([names, reply({ attributes: [attribute('Nora', 'location_at', 'Blue Quay', 'Nora is at Blue Quay.', quote, { compare: { status: 'same', existing_id: id } })] })])
  const blue = ok(await deltaStart(doc.document_id, 'Update Nora'), 'Blue Quay marked same')
  raw('L15-same-objects', { red, blue })
  check('a different object survives same pointing at Red Quay', [blue.results[0].created_ids.length, blue.results[0].same], [1, 0])
})
await block('L16 Review preserves entity-run provenance', async () => {
  const instruction = 'Update Petra'
  const quote = 'Petra repairs watches.'
  const doc = await upload(deltaOwner, 'petra.md', `# Petra\n\n${quote}\n`)
  await queue([reply({ intent: 'update', names: [nm('Petra', quote)] }), reply({ sentences: [sentence('Petra', quote, quote)] })])
  const r = ok(await deltaStart(doc.document_id, instruction), 'Petra')
  const pending = ok(await deltaOwner('/api/facts?status=pending'), 'Review candidates')
  const fact = pending.find(f => f.id === r.results[0].created_ids[0])
  raw('L16-review-provenance', fact)
  check('Review gets the stored instruction, version, document and entity', fact?.entity_run,
    { id: r.id, instruction, document_id: doc.document_id, document_title: r.document.title, version: 1, entity_id: r.results[0].entity.id, entity_name: 'Petra' })
})
await block('L17 a Turkish update instruction narrows scope', async () => {
  ok(await deltaOwner(`/api/projects/${deltaProject.id}/language`, { method: 'PUT', body: { language: 'tr', expect_project: deltaProject.id } }), 'Turkish')
  const quote = 'Deniz eski saatleri onarır.'
  const doc = await upload(deltaOwner, 'deniz.md', `# Saatler\n\n${quote}\n\nMeral tekneleri boyar.\n`)
  const instruction = "Deniz'in entity'sini buna göre düzenle"
  await queue([reply({ intent: 'create', names: [nm('Deniz', quote), nm('Meral', 'Meral tekneleri boyar.')] }), reply({ sentences: [sentence('Deniz', quote, quote)] })])
  const r = ok(await deltaStart(doc.document_id, instruction), 'Turkish update')
  raw('L17-turkish-update', r)
  check('Turkish düzenle is update mode, Deniz only, instruction preserved', [r.mode, r.instruction, r.results.map(x => x.name), r.results[0].facts.map(f => f.statement)], ['update', instruction, ['Deniz'], [quote]])
})
await block('L18 the retired c169 model flow is removed', async () => {
  const { readFileSync } = await import('node:fs')
  const model = readFileSync(new URL('../server/utils/model.ts', import.meta.url), 'utf8')
  check('no retired proposeEntity or cleanEntityDraft export', /export function (?:proposeEntity|cleanEntityDraft)\b/.test(model), false)
})
await block('L14 pronouns in all five languages and subject-dropping', async () => {
  // The explicit-name controls below use a name the project knows, as attempt 5 now requires for a sentence opener.
  ok(await deltaOwner('/api/entities', { method: 'POST', body: { name: 'Mara', kind: 'character' } }), 'known Mara')
  for (const [language, quote, statement] of [
    ['en', 'They repair clocks.', 'Nora repairs clocks.'],
    ['en', 'HIS CLOCKS TICK.', "Nora's clocks tick."],
    ['de', 'Er repariert seine Uhren.', 'Nora repariert seine Uhren.'],
    ['fr', 'Il répare une horloge.', 'Nora répare une horloge.'],
    ['es', 'Él repara relojes.', 'Nora repara relojes.'],
    ['tr', 'Onun saatlerini onarır.', 'Nora onun saatlerini onarır.'],
    ['es', 'repara relojes.', 'Nora repara relojes.'],
    ['tr', 'saatleri onarır.', 'Nora saatleri onarır.'],
  ]) {
    ok(await deltaOwner(`/api/projects/${deltaProject.id}/language`, { method: 'PUT', body: { language, expect_project: deltaProject.id } }), language)
    const doc = await upload(deltaOwner, `pronoun-${language}-${quote.length}.md`, `# Nora\n\nNora waits.\n\n${quote}\n`)
    await queue([reply({ intent: 'update', names: [nm('Nora', 'Nora waits.')] }), reply({ sentences: [sentence('Nora', statement, quote)] })])
    const r = ok(await deltaStart(doc.document_id, 'Update Nora'), `${language}: ${quote}`)
    raw(`L14-${language}-${quote.length}`, r)
    // Each quote has its own document, but repeated wording in this project may be a pending duplicate.
    check(`${language}: ${quote} supports the selected entity`, [r.results[0].dropped.not_in_text, r.results[0].created_ids.length + r.results[0].same], [0, 1])
  }
  for (const [language, quote, statement] of [
    ['es', 'Mara repara relojes.', 'Nora repara relojes.'],
    ['tr', 'Mara saatleri onarır.', 'Nora saatleri onarır.'],
  ]) {
    ok(await deltaOwner(`/api/projects/${deltaProject.id}/language`, { method: 'PUT', body: { language, expect_project: deltaProject.id } }), language)
    const doc = await upload(deltaOwner, `other-person-${language}.md`, `# Nora\n\nNora waits.\n\n${quote}\n`)
    await queue([reply({ intent: 'update', names: [nm('Nora', 'Nora waits.')] }), reply({ sentences: [sentence('Nora', statement, quote)] })])
    const r = ok(await deltaStart(doc.document_id, 'Update Nora'), `${language}: another person`)
    check(`${language}: another named person prevents subject-dropping`, [r.results[0].created_ids.length, r.results[0].dropped.not_in_text], [0, 1])
  }
})

// ---------- Attempt 5: quote-only subjects and sentence-initial words ----------
const quoteOwner = session()
ok(await quoteOwner('/api/auth/signup', { method: 'POST', body: { name: 'Quote Writer', email: `quote-${run}@entity-generation-probe.test`, password: PASSWORD } }), 'quote signup')
const quoteStudio = ok(await quoteOwner('/api/studios', { method: 'POST', body: { name: 'Quotes' } }), 'quote studio')
const quoteRun = async (name, text, quote, statement) => {
  const doc = await upload(quoteOwner, `${name}.md`, text)
  await queue([reply({ intent: 'update', names: [nm('Nora', 'Nora waits.')] }), reply({ sentences: [sentence('Nora', statement, quote)] })])
  const r = ok(await read(quoteOwner, doc.document_id, 'Update Nora'), name)
  raw(name, r)
  return r.results[0]
}
for (const [label, language, quote, statement, named] of [
  ['L19', 'es', 'Repara relojes.', 'Nora repara relojes.', 'Mara repara relojes.'],
  ['L20', 'tr', 'Saatleri onarır.', 'Nora saatleri onarır.', 'Mara saatleri onarır.'],
]) {
  await block(`${label} ${language} subject-dropping allows a capitalised verb`, async () => {
    const p = await newProject(quoteOwner, quoteStudio.id, `${label} ${language}`)
    ok(await quoteOwner(`/api/projects/${p.id}/language`, { method: 'PUT', body: { language, expect_project: p.id } }), language)
    const r = await quoteRun(`${label}-capitalised-verb`, `# Clocks\n\nNora waits.\n\n${quote}\n`, quote, statement)
    check(`${language}: ${quote} creates one fact`, [r.created_ids.length, r.dropped.not_in_text], [1, 0])
  })
  await block(`${label} ${language} an initial known name prevents subject-dropping`, async () => {
    const r = await quoteRun(`${label}-initial-name`, `# Clocks\n\nNora waits.\n\n${named}\n\nNora waved to Mara.\n`, named, statement)
    check(`${language}: Mara first is another person, confirmed mid-sentence elsewhere`, [r.created_ids.length, r.dropped.not_in_text], [0, 1])
  })
  await block(`${label} ${language} a mid-sentence name prevents subject-dropping`, async () => {
    const namedQuote = language === 'es' ? 'En casa Mara repara relojes.' : 'Evde bugün Mara saatleri onarır.'
    const r = await quoteRun(`${label}-mid-sentence-name`, `# Clocks\n\nNora waits.\n\n${namedQuote}\n`, namedQuote, statement)
    check(`${language}: a non-initial name in the quote is another person`, [r.created_ids.length, r.dropped.not_in_text], [0, 1])
  })
}
await block('L21 the entity in the paragraph cannot supply the quote subject', async () => {
  const p = await newProject(quoteOwner, quoteStudio.id, 'L21 document names')
  ok(await quoteOwner(`/api/projects/${p.id}/language`, { method: 'PUT', body: { language: 'en', expect_project: p.id } }), 'English')
  const r = await quoteRun('L21-neighbouring-entity', '# Clocks\n\nNora waits. Mara lives in Oslo.\n\nNora waved to Mara.\n', 'Mara lives in Oslo.', 'Nora lives in Oslo.')
  const pronoun = await quoteRun('L21-pronoun-control', '# Clocks\n\nNora waits. Mara lives in Oslo.\n\nShe fixes her clocks.\n', 'She fixes her clocks.', 'Nora fixes her clocks.')
  check('She fixes her clocks still creates one fact', [pronoun.created_ids.length, pronoun.dropped.not_in_text], [1, 0])
  check('a mid-sentence document name never makes its quote about Nora in the same paragraph', [r.created_ids.length, r.dropped.not_in_text], [0, 1])
})
await block('L22 a stub identity is a known name, including at sentence start', async () => {
  const p = await newProject(quoteOwner, quoteStudio.id, 'L22 stub names')
  const doc = await upload(quoteOwner, 'mara-stub.md', '# Clocks\n\nMara waits.\n')
  ok(await quoteOwner('/api/facts', { method: 'POST', body: { to: 'review', document_id: doc.document_id, quote: 'Mara waits.', kind: 'sentence', subject: 'Mara', predicate: 'states', statement: 'Mara waits.' } }), 'Mara pending fact')
  check('Mara is a hidden stub, not a filed page', one("select origin from entities where project_id = ? and analysis_name = 'Mara'", p.id)?.origin, 'stub')
  for (const [language, quote, statement] of [
    ['en', 'Mara lives in Oslo.', 'Nora lives in Oslo.'],
    ['es', 'Mara repara relojes.', 'Nora repara relojes.'],
    ['tr', 'Mara saatleri onarır.', 'Nora saatleri onarır.'],
  ]) {
    await block(`L22 ${language} stub name at sentence start`, async () => {
      ok(await quoteOwner(`/api/projects/${p.id}/language`, { method: 'PUT', body: { language, expect_project: p.id } }), language)
      const r = await quoteRun(`L22-stub-${language}`, `# Clocks\n\nNora waits. ${quote}\n`, quote, statement)
      check(`${language}: a stub name first prevents borrowing Nora from the paragraph`, [r.created_ids.length, r.dropped.not_in_text], [0, 1])
    })
  }
})

await client.close()

// ---------- M. c192: the run names what the text doesn't hold (`missing`); Review's two filters ----------
await block('M1 an instruction\'s name the text doesn\'t hold is listed in missing; nothing is read', async () => {
  check('a name the text holds: missing is empty', narrowed.missing, [])
  await queue([reply(NAMES)])
  const m = ok(await read(owner, lore.document_id, 'Update Corin: Corin is 40 years old.'), 'Update Corin')
  raw('M1-missing', m)
  await sent('the names request only', 1)
  check('…done with no names and no results; missing names Corin', [m.status, m.mode, m.names, m.results, m.missing], ['done', 'update', [], [], ['Corin']])
  check('…stored with the run, read by GET /api/entity-runs/<id>', [JSON.parse(runRow(m.id).missing), ok(await owner(`/api/entity-runs/${m.id}`), 'run').missing], [['Corin'], ['Corin']])
  check('…a missing name is not repeated among the words only the instruction says (c192f)', m.unsupported_words.some(w => /corin/i.test(w)), false)
  const again = new Client({ name: 'entity-generation-probe-m1', version: '1.0.0' })
  await again.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
  try {
    const st = await again.callTool({ name: 'ct_entity', arguments: { action: 'generate_status', run: m.id } }, undefined, { timeout: 30_000 })
    check('…and by MCP generate_status', JSON.parse(st.content[0].text).missing, ['Corin'])
  } finally { await again.close() }
  // A name the text holds but the AI didn't offer is not "missing" (the dialog then says no entity matches the instruction).
  await queue([reply({ intent: 'create', names: [nm('Thomas Brandt', 'Thomas Brandt visits him every winter.')] })])
  const held = ok(await read(owner, lore.document_id, 'Create Ember Hill'), 'Create Ember Hill')
  await sent('the names request only', 1)
  check('…a held name the AI didn\'t offer: names [], missing []', [held.status, held.names, held.missing], ['done', [], []])
  // One name held, one not: the held one is read, the other is listed.
  await queue([reply(NAMES), reply({ sentences: [VISIT] })])
  const both = ok(await read(owner, lore.document_id, 'Update Thomas Brandt and Corin'), 'Thomas Brandt and Corin')
  await sent('names and one entity', 2)
  check('…Thomas Brandt read, Corin missing', [both.names.map(n => n.name), both.missing, both.results.map(r => r.name)], [['Thomas Brandt'], ['Corin'], ['Thomas Brandt']])
  check('a run without an instruction: missing []', a.missing, [])
})
await block('M2 Review filters: ?entity_run= and ?entity=', async () => {
  const byRun = (await owner(`/api/facts?status=pending&entity_run=${a.id}`)).data
  check('?entity_run=<run>: exactly the run\'s pending candidates, each carrying entity_run', [byRun.map(x => x.id).sort(), byRun.every(x => x.entity_run?.id === a.id)],
    [sql(`select id from facts where project_id = ? and origin = ? and status = 'pending'`, project.id, `entity-run:${a.id}`).map(r => r.id).sort(), true])
  assert.ok(byRun.length > 0, 'the run has pending candidates')
  const byEntity = (await owner(`/api/facts?status=pending&entity=${brandt.id}`)).data
  // c200: the page's own list (factsAbout: naming it by any of its names, or linked to it), so "Review these N" opens those N;
  // every fact linked to it in fact_entities is among them.
  const linkedIds = sql(`select distinct f.id from facts f join fact_entities fe on fe.fact_id = f.id where f.project_id = ? and f.status = 'pending' and fe.entity_id = ?`, project.id, brandt.id).map(r => r.id)
  const pageOf = (await owner(`/api/entities/${brandt.id}`)).data
  check('?entity=<page>: exactly the page\'s waiting candidates (its pending count), the linked ones among them', [byEntity.map(x => x.id).sort(), byEntity.length, linkedIds.every(id => byEntity.some(x => x.id === id))],
    [pageOf.pending_facts.map(x => x.id).sort(), pageOf.pending, true])
  assert.ok(byEntity.length > 0, 'Thomas Brandt has pending candidates')
  const both = (await owner(`/api/facts?status=pending&entity=${brandt.id}&entity_run=${a.id}`)).data
  check('both together narrow to their intersection', both.map(x => x.id).sort(), byRun.filter(x => byEntity.some(y => y.id === x.id)).map(x => x.id).sort())
  check('unknown ids match nothing', [(await owner('/api/facts?status=pending&entity=ent_0000000000000000')).data.length, (await owner('/api/facts?status=pending&entity_run=erun_0000000000000000')).data.length], [0, 0])
})

await block('M3 missing needs the name as one span; an inflected offered name is selected (c192r)', async () => {
  await newProject(quoteOwner, quoteStudio.id, 'M3 spans')
  // Both words are in the text, but never side by side: "Thomas Brandt" isn't in it.
  const apart = await upload(quoteOwner, 'apart.md', '# Harbor\n\nThomas went home. Captain Brandt waited.\n')
  await queue([reply({ intent: 'update', names: [nm('Captain Brandt', 'Captain Brandt waited.')] })])
  const r1 = ok(await read(quoteOwner, apart.document_id, 'Update Thomas Brandt'), 'Update Thomas Brandt (apart)')
  await sent('the names request only', 1)
  check('"Thomas went home. Captain Brandt waited.": Thomas Brandt is missing, nothing read', [r1.status, r1.results, r1.missing], ['done', [], ['Thomas Brandt']])
  // The same words as one name, after a title the name never needs: held, so not missing.
  const together = await upload(quoteOwner, 'together.md', '# Harbor\n\nDr. Thomas Brandt waited.\n')
  await queue([reply({ intent: 'update', names: [] })])
  const r2 = ok(await read(quoteOwner, together.document_id, 'Update Thomas Brandt'), 'Update Thomas Brandt (together)')
  await sent('the names request only', 1)
  check('"Dr. Thomas Brandt waited.": held, so missing is empty', [r2.status, r2.missing], ['done', []])
  // The AI offers the name as the text inflects it ("Ankarada"); "Update Ankara" selects it and nothing is missing.
  const city = await upload(quoteOwner, 'ankara.md', '# Kış\n\nAnkarada kar yağıyor.\n')
  await queue([reply({ intent: 'update', names: [nm('Ankarada', 'Ankarada kar yağıyor.', { type: 'location' })] }), reply({ attributes: [], sentences: [], claims: [] })])
  const r3 = ok(await read(quoteOwner, city.document_id, 'Update Ankara'), 'Update Ankara')
  await sent('names and the one entity', 2)
  check('"Update Ankara" with "Ankarada" offered: selected and read, never missing', [r3.status, r3.names.map(n => n.name), r3.results.map(x => x.name), r3.missing], ['done', ['Ankarada'], ['Ankarada'], []])
  check('…and "Ankara" is no word only the instruction says: the text holds it as "Ankarada" (c192fr)', r3.unsupported_words, [])
})

// Its own owner: the runs below would use up the quote owner's 20 runs per 10 minutes.
const wordsOwner = session()
ok(await wordsOwner('/api/auth/signup', { method: 'POST', body: { name: 'Word Writer', email: `words-${run}@entity-generation-probe.test`, password: PASSWORD } }), 'words signup')
const wordsStudio = ok(await wordsOwner('/api/studios', { method: 'POST', body: { name: 'Words' } }), 'words studio')
await block('M4 the words and numbers only the instruction says are stored on the run (unsupported_words, c192f)', async () => {
  const quoteOwner = wordsOwner
  await newProject(quoteOwner, wordsStudio.id, 'M4 unsupported words')
  const light = await upload(quoteOwner, 'light.md', '# Light\n\nLena Vogt keeps the lighthouse at Saltgate.\n')
  const LENA = nm('Lena Vogt', 'Lena Vogt keeps the lighthouse at Saltgate.')
  await queue([reply({ intent: 'update', names: [LENA] }), reply({ attributes: [], sentences: [], claims: [] })])
  const r = ok(await read(quoteOwner, light.document_id, 'Update Lena: Lena is 40 years old.'), 'Update Lena: Lena is 40 years old.')
  await sent('names and the one entity', 2)
  raw('M4-unsupported', r)
  check('"Update Lena: Lena is 40 years old.": done, Lena read; the text never says 40, years or old', [r.status, r.results.map(x => x.name), r.unsupported_words], ['done', ['Lena Vogt'], ['40', 'years', 'old']])
  check('…stored with the run, read by GET /api/entity-runs/<id>', [JSON.parse(runRow(r.id).unsupported_words), ok(await quoteOwner(`/api/entity-runs/${r.id}`), 'run').unsupported_words], [['40', 'years', 'old'], ['40', 'years', 'old']])
  const mcp = new Client({ name: 'entity-generation-probe-m4', version: '1.0.0' })
  const qtoken = ok(await quoteOwner('/api/agent-tokens', { method: 'POST', body: { name: 'M4 agent', level: 'propose' } }), 'M4 token')
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${qtoken.secret}` } } }))
  try {
    const st = await mcp.callTool({ name: 'ct_entity', arguments: { action: 'generate_status', run: r.id } }, undefined, { timeout: 30_000 })
    check('…and by MCP generate_status', JSON.parse(st.content[0].text).unsupported_words, ['40', 'years', 'old'])
  } finally { await mcp.close() }
  // A scope with no claim in it ("this chapter") and a run without an instruction: nothing listed.
  await queue([reply({ intent: 'create', names: [LENA] }), reply({ attributes: [], sentences: [], claims: [] })])
  const scope = ok(await read(quoteOwner, light.document_id, 'Make Lena\'s entity from this chapter'), 'a scope only')
  await sent('names and the one entity', 2)
  await queue([reply({ intent: 'create', names: [LENA] })])
  const plain = ok(await read(quoteOwner, light.document_id, ''), 'no instruction')
  await sent('the names request only', 1)
  check('…a scope only ("Make Lena\'s entity from this chapter") and no instruction: []', [scope.unsupported_words, plain.unsupported_words, runRow(plain.id).unsupported_words], [[], [], null])
  // c192fr: a word the text holds with a short ending, either way, is the text's word; a longer extra is another word; numbers
  // and spelled numbers as written.
  const words = async (label, doc, instruction, names, expected) => {
    await queue([reply({ intent: 'update', names }), reply({ attributes: [], sentences: [], claims: [] })])
    const r = ok(await read(quoteOwner, doc, instruction), label)
    await sent(`${label}: names and the one entity`, 2)
    check(`${label}: ${JSON.stringify(instruction)} stores ${JSON.stringify(expected)}`, [r.status, r.results.length, r.unsupported_words], ['done', 1, expected])
    return r
  }
  const kis = await upload(quoteOwner, 'kis.md', '# Kış\n\nAnkara soğuk.\n')
  await words('the other way round ("Ankarada" asked, "Ankara" in the text)', kis.document_id, 'Update Ankarada', [nm('Ankara', 'Ankara soğuk.', { type: 'location' })], [])
  await words('a German ending ("Lenas")', light.document_id, 'Update Lenas Seite', [LENA], [])
  await words('a plain duplicate of the text', light.document_id, 'Update Lena: Lena keeps the lighthouse at Saltgate.', [LENA], [])
  await words('a duplicate with a number ("lighthouses" is the text\'s word, 40 is not)', light.document_id, 'Update Lena: Lena keeps 40 lighthouses at Saltgate.', [LENA], ['40'])
  const fjord = await upload(quoteOwner, 'fjord.md', '# Fjord\n\nLena Vogt lives by the Oslofjord.\n')
  // "Oslo" is a name the instruction asks for, so the missing line says it (never twice).
  const oslo = await words('a longer extra is another name ("Oslo" / "Oslofjord")', fjord.document_id, 'Update Lena: Lena lives in Oslo.', [nm('Lena Vogt', 'Lena Vogt lives by the Oslofjord.')], [])
  check('…"Oslo" is listed as missing instead', oslo.missing, ['Oslo'])
  await words('a longer extra is another word (lower-case "oslo" / "Oslofjord")', fjord.document_id, 'Update Lena: Lena lives by the oslo.', [nm('Lena Vogt', 'Lena Vogt lives by the Oslofjord.')], ['oslo'])
  await words('a spelled number, as written', light.document_id, 'Update Lena: Lena is forty years old.', [LENA], ['forty', 'years', 'old'])
})

// ---------- S. c206: a sentence found for several entities is stored once and linked to the other pages ----------
// Placeholder text. One run reads four entities; every entity gets the same reply (the requests run 3 at a time, so their order
// isn't fixed) and keeps only the items about itself. Twins: Lena's lamp line under Gull Rock and Lena (kept on Lena: the main
// character it names), Tobin's claim under Gull Rock and Tobin (kept on Tobin: he says it), the jetty line under Gull Rock and the
// jetty (no character, kept on Gull Rock: first ticked).
const onceOwner = session()
ok(await onceOwner('/api/auth/signup', { method: 'POST', body: { name: 'Once Writer', email: `once-${run}@entity-generation-probe.test`, password: PASSWORD } }), 'once signup')
const onceStudio = ok(await onceOwner('/api/studios', { method: 'POST', body: { name: 'Once' } }), 'once studio')
let s8 = null
await block('S1-S7 stored once: twins in a run, a twin of a pending candidate, a rerun, decisions, Edit & accept, merge and unmerge', async () => {
  const proj = await newProject(onceOwner, onceStudio.id, 'Once')
  const LAMP_Q = 'Lena keeps the lamp at Gull Rock, and Mira watches her from the pier.'
  const STORM_Q = 'The storm took the jetty at Gull Rock, Tobin said, and nobody will build it again.'
  const GONE_Q = 'The jetty at Gull Rock is gone.'
  const doc = await upload(onceOwner, 'gull-rock.md', `# Gull Rock\n\n${LAMP_Q}\n\n${STORM_Q}\n\n${GONE_Q}\n\nLena rows home at dusk.\n`)
  const LAMP = 'Lena keeps the lamp at Gull Rock.'
  const STORM = 'The storm took the jetty at Gull Rock.'
  const GONE = 'The jetty at Gull Rock is gone.'
  const NAMES4 = { intent: 'create', names: [nm('Gull Rock', GONE_Q, { type: 'location' }), nm('Lena', LAMP_Q), nm('Tobin', STORM_Q), nm('jetty', GONE_Q, { type: 'item' })] }
  const ALL4 = { attributes: [], sentences: [
    sentence('Gull Rock', LAMP, LAMP_Q), sentence('Lena', LAMP, LAMP_Q),
    sentence('Gull Rock', GONE, GONE_Q), sentence('jetty', GONE, GONE_Q),
  ], claims: [{ speaker: 'Tobin', about: 'Gull Rock', statement: STORM, quote: STORM_Q }] }
  const opages = () => sql('select id, name from entities where project_id = ? and origin <> \'stub\' order by rowid', proj.id)
  const ofacts = () => sql('select * from facts where project_id = ? order by rowid', proj.id)
  const links = () => sql('select fact_id, entity_id, role, linked_from from fact_entities where project_id = ? order by fact_id, entity_id, role', proj.id)
  const oaudits = type => sql('select rowid, target_id, detail from audit_events where project_id = ? and event_type = ? order by rowid', proj.id, type).map(x => ({ ...x, detail: JSON.parse(x.detail) }))
  await queue([reply(NAMES4)])
  const r0 = ok(await read(onceOwner, doc.document_id), 'names')
  await sent('the names step', 1)
  await queue([reply(ALL4), reply(ALL4), reply(ALL4), reply(ALL4)])
  const r1 = ok(await ext(onceOwner, doc.document_id, { run: r0.id, names: ['Gull Rock', 'Lena', 'Tobin', 'jetty'] }), 'extract four')
  raw('S1-stored-once', r1)
  await sent('one request per entity', 4)
  const res = n => r1.results.find(x => x.name === n)
  const id = n => opages().find(p => p.name === n).id
  const fact = statement => ofacts().find(x => x.statement === statement)
  // S1: each sentence once; the keeper's rule.
  check('S1 five copies, three facts: each sentence stored once', [ofacts().length, ofacts().map(x => x.statement).sort()], [3, [GONE, LAMP, STORM].sort()])
  check('S1 who keeps it: Lena (the character it names), Tobin (he says it), Gull Rock (no character: first ticked)',
    [res('Gull Rock').facts.map(x => x.statement), res('Lena').facts.map(x => x.statement), res('Tobin').facts.map(x => x.statement), res('jetty').facts.map(x => x.statement)],
    [[GONE], [LAMP], [STORM], []])
  check('S1 linked per entity: Gull Rock 2 (from Lena, from Tobin), the jetty 1 (from Gull Rock), Lena and Tobin none',
    ['Gull Rock', 'Lena', 'Tobin', 'jetty'].map(n => (res(n).linked ?? []).map(l => [l.statement, l.from?.name ?? null, l.status])),
    [[[LAMP, 'Lena', 'pending'], [STORM, 'Tobin', 'pending']], [], [], [[GONE, 'Gull Rock', 'pending']]])
  check('S1 a linked copy counts nowhere else (not same, not created)', ['Gull Rock', 'jetty'].map(n => [res(n).created_ids.length, res(n).same]), [[1, 0], [0, 0]])
  check('S1 the jetty\'s page is kept (a ticked name): its only fact is a link', [res('jetty').entity?.created, opages().map(p => p.name)], [true, ['Gull Rock', 'Lena', 'Tobin', 'jetty']])
  // S2: the links, on both pages, marked with the page that keeps the fact.
  const twinRows = links().filter(l => l.linked_from)
  check('S2 fact_entities: one twin link per other page, linked_from = the keeping page',
    twinRows.map(l => [ofacts().find(x => x.id === l.fact_id).statement, opages().find(p => p.id === l.entity_id).name, l.role, opages().find(p => p.id === l.linked_from).name]).sort(),
    [[GONE, 'jetty', 'participant', 'Gull Rock'], [LAMP, 'Gull Rock', 'participant', 'Lena'], [STORM, 'Gull Rock', 'participant', 'Tobin']].sort())
  check('S2 every expected link present', missingLinks(db, proj.id), [])
  const page = async n => ok(await onceOwner(`/api/entities/${id(n)}`), n)
  const gull = await page('Gull Rock')
  check('S2 Gull Rock\'s page: its own fact and the two it links, each once, each saying where it is kept',
    gull.pending_facts.map(x => [x.statement, x.kept_on?.name ?? null, x.also_on.map(p => p.name)]).sort(),
    [[GONE, 'Gull Rock', ['jetty']], [LAMP, 'Lena', ['Gull Rock']], [STORM, 'Tobin', ['Gull Rock']]].sort())
  check('S2 Lena\'s and the jetty\'s pages list the fact too', [(await page('Lena')).pending_facts.map(x => x.statement), (await page('jetty')).pending_facts.map(x => x.statement)], [[LAMP], [GONE]])
  // S3: counted once per page; Review's filters; MCP reads.
  const list = ok(await onceOwner('/api/entities'), 'entity list')
  const four = ['Gull Rock', 'Lena', 'Tobin', 'jetty']
  const pageCounts = []
  for (const n of four) pageCounts.push(new Set((await page(n)).pending_facts.map(x => x.id)).size)
  check('S3 counts: one per fact (Gull Rock 3, Lena 1, Tobin 1, jetty 1), the list equal to each page\'s own',
    [four.map(n => list.find(e => e.id === id(n)).pending), pageCounts], [[3, 1, 1, 1], [3, 1, 1, 1]])
  const byRun = (await onceOwner(`/api/facts?status=pending&entity_run=${r0.id}`)).data
  check('S3 Review ?entity_run=: the three facts once, the twins saying where else they are', byRun.map(x => [x.statement, x.also_on.map(p => p.name)]).sort(),
    [[GONE, ['jetty']], [LAMP, ['Gull Rock']], [STORM, ['Gull Rock']]].sort())
  check('S3 Review ?entity=<Gull Rock>: its three, once each', (await onceOwner(`/api/facts?status=pending&entity=${id('Gull Rock')}`)).data.map(x => x.statement).sort(), [GONE, LAMP, STORM].sort())
  check('S3 candidate.created only for kept facts; entity.run_done carries the linked counts',
    [oaudits('candidate.created').filter(x => x.detail.entity_run_id === r0.id).length, oaudits('entity.run_done').filter(x => x.target_id === r0.id).map(x => [x.detail.created, x.detail.linked, x.detail.entities.map(e => [e.name, e.facts, e.linked])])[0]],
    [3, [3, 3, [['Gull Rock', 1, 2], ['Lena', 1, 0], ['Tobin', 1, 0], ['jetty', 0, 1]]]])
  const otoken = ok(await onceOwner('/api/agent-tokens', { method: 'POST', body: { name: 'Once agent', level: 'propose' } }), 'once token')
  const oc = new Client({ name: 'entity-generation-probe-once', version: '1.0.0' })
  await oc.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${otoken.secret}` } } }))
  const call = async (name, args) => JSON.parse((await oc.callTool({ name, arguments: args }, undefined, { timeout: 30_000 })).content[0].text)
  try {
    const st = await call('ct_entity', { action: 'generate_status', run: r0.id })
    check('S3 MCP generate_status: linked per entity', st.results.map(x => [x.name, (x.linked ?? []).length]), [['Gull Rock', 2], ['Lena', 0], ['Tobin', 0], ['jetty', 1]])
    const rl = await call('ct_review', { action: 'list' })
    check('S3 MCP ct_review list: each fact once, the twin says kept_on / also_on', rl.facts.filter(x => [GONE, LAMP, STORM].includes(x.statement)).map(x => [x.statement, x.kept_on?.name, x.also_on?.map(p => p.name)]).sort(),
      [[GONE, 'Gull Rock', ['jetty']], [LAMP, 'Lena', ['Gull Rock']], [STORM, 'Tobin', ['Gull Rock']]].sort())
  } catch (e) { await oc.close(); throw e }
  // S4: a later run's twin of a pending candidate on another page is a link, never a copy.
  await queue([reply({ intent: 'create', names: [nm('Mira', LAMP_Q)] })])
  const m0 = ok(await read(onceOwner, doc.document_id), 'names (Mira)')
  await queue([reply({ attributes: [], sentences: [sentence('Mira', 'Lena keeps the lamp at Gull Rock, and Mira watches her.', LAMP_Q)], claims: [] })])
  const m1 = ok(await ext(onceOwner, doc.document_id, { run: m0.id, names: ['Mira'] }), 'extract Mira')
  await sent('names and Mira', 2)
  raw('S4-pending-twin', m1)
  check('S4 Mira\'s line is a twin of Lena\'s pending candidate: linked from Lena, nothing made', [m1.results[0].created_ids, m1.results[0].linked.map(l => [l.id, l.from?.name])], [[], [[fact(LAMP).id, 'Lena']]])
  check('S4 still three facts; Mira\'s page shows the one', [ofacts().length, (await page('Mira')).pending_facts.map(x => [x.statement, x.kept_on?.name])], [3, [[LAMP, 'Lena']]])
  // S5: a rerun makes no twin and no new link.
  const before = links()
  await queue([reply(NAMES4)])
  const again0 = ok(await read(onceOwner, doc.document_id), 'names again')
  await queue([reply(ALL4), reply(ALL4), reply(ALL4), reply(ALL4)])
  const again = ok(await ext(onceOwner, doc.document_id, { run: again0.id, names: ['Gull Rock', 'Lena', 'Tobin', 'jetty'] }), 'rerun')
  raw('S5-rerun', again)
  check('S5 a rerun: nothing made, nothing linked, the links unchanged', [again.results.flatMap(x => x.created_ids), again.results.flatMap(x => x.linked ?? []), ofacts().length, links()], [[], [], 3, before])
  // S6: one decision decides it on every page.
  ok(await onceOwner(`/api/facts/${fact(LAMP).id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept the lamp line')
  ok(await onceOwner(`/api/facts/${fact(STORM).id}/review`, { method: 'POST', body: { decision: 'reject', rationale: 'Not the storm.' } }), 'reject the storm claim')
  const gull2 = await page('Gull Rock')
  check('S6 accepting on Lena\'s side is canon on Gull Rock\'s and Mira\'s pages; rejecting Tobin\'s claim leaves Gull Rock\'s queue',
    [gull2.facts.map(x => x.statement), gull2.pending_facts.map(x => x.statement), (await page('Mira')).facts.map(x => x.statement), (await page('Tobin')).pending_facts.length],
    [[LAMP], [GONE], [LAMP], 0])
  check('S6 counts follow: Gull Rock 1 canon · 1 waiting', (l => [l.facts, l.pending])(ok(await onceOwner('/api/entities'), 'list').find(e => e.id === id('Gull Rock'))), [1, 1])
  try {
    const gf = await call('ct_get_fact', { fact_id: fact(LAMP).id })
    check('S6 MCP ct_get_fact on the accepted fact: kept on Lena, also on Gull Rock and Mira', [gf.kept_on?.name, gf.also_on?.map(p => p.name).sort()], ['Lena', ['Gull Rock', 'Mira']])
  } finally { await oc.close() }
  // S7: Edit & accept keeps the twin links; merge then unmerge gives the rows back exactly.
  const gone = fact(GONE)
  ok(await onceOwner(`/api/facts/${gone.id}/review`, { method: 'POST', body: { decision: 'correct_and_accept', corrected: { statement: 'The jetty at Gull Rock is gone for good.', subject: gone.subject, predicate: gone.predicate, object: gone.object, value: gone.value } } }), 'edit & accept')
  check('S7 Edit & accept: the jetty still links the fact', links().filter(l => l.fact_id === gone.id && l.linked_from).map(l => [opages().find(p => p.id === l.entity_id).name, opages().find(p => p.id === l.linked_from).name]), [['jetty', 'Gull Rock']])
  const rows = links()
  const merged = ok(await onceOwner(`/api/entities/${id('Mira')}/merge`, { method: 'POST', body: { into: id('Lena') } }), 'merge Mira into Lena')
  ok(await onceOwner(`/api/entities/${id('Lena')}/unmerge`, { method: 'POST', body: { merge_audit_id: merged.audit_id } }), 'unmerge')
  check('S7 merge then unmerge: fact_entities rows identical, linked_from included', links(), rows)
  s8 = { proj, id, page, links, opages, lampId: fact(LAMP).id, goneId: gone.id, otoken }
})

// S8 (c211): applying a change, reverting it, or confirming a translation copies linked_from verbatim.
if (s8) {
  const s8c = new Client({ name: 'entity-generation-probe-s8', version: '1.0.0' })
  await s8c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${s8.otoken.secret}` } } }))
  const s8call = async (name, args) => JSON.parse((await s8c.callTool({ name, arguments: args }, undefined, { timeout: 30_000 })).content[0].text)
  const checkMarks = async (label, factId, keeperName, linkedNames) => {
    const sorted = linkedNames.slice().sort()
    const keeperId = s8.id(keeperName)
    const canonRow = ok(await onceOwner('/api/facts?status=canon'), `${label}: /api/facts`).find(x => x.id === factId)
    assert.ok(canonRow, `${label}: fact ${factId} in /api/facts?status=canon`)
    check(`${label}: /api/facts kept_on ${keeperName} / also_on ${sorted.join(', ')}`,
      [canonRow.kept_on?.id ?? null, canonRow.kept_on?.name ?? null, canonRow.also_on.map(p => p.name).sort()], [keeperId, keeperName, sorted])
    const gf = await s8call('ct_get_fact', { fact_id: factId })
    check(`${label}: MCP ct_get_fact kept_on ${keeperName} / also_on ${sorted.join(', ')}`,
      [gf.kept_on?.id ?? null, gf.kept_on?.name ?? null, (gf.also_on ?? []).map(p => p.name).sort()], [keeperId, keeperName, sorted])
    for (const b of sorted) {
      const bf = (await s8.page(b)).facts.find(x => x.id === factId)
      assert.ok(bf, `${label}: fact on ${b}'s page`)
      check(`${label}: ${b}'s page shows Linked from ${keeperName}`, [bf.kept_on?.name ?? null, bf.also_on.some(p => p.id === s8.id(b))], [keeperName, true])
    }
    const af = (await s8.page(keeperName)).facts.find(x => x.id === factId)
    assert.ok(af, `${label}: fact on ${keeperName}'s page`)
    check(`${label}: ${keeperName}'s page stays the keeper`, [af.kept_on?.name ?? null, af.also_on.some(p => p.id === keeperId)], [keeperName, false])
    const rows = s8.links().filter(l => l.fact_id === factId)
    const keeperRow = rows.find(l => l.entity_id === keeperId)
    const twinRows = rows.filter(l => l.linked_from).map(l => [s8.opages().find(p => p.id === l.entity_id)?.name, s8.opages().find(p => p.id === l.linked_from)?.name]).sort()
    check(`${label}: fact_entities keeps unmarked keeper and linked_from twins`, [keeperRow?.linked_from ?? null, twinRows, missingLinks(db, s8.proj.id)],
      [null, sorted.map(b => [b, keeperName]), []])
  }
  let chId = null
  let revertedId = null
  try {
    await block('S8 apply change keeps kept_on / also_on / Linked from (c211)', async () => {
      const ch = ok(await onceOwner('/api/changes', { method: 'POST', body: { target_fact_id: s8.lampId, proposed_statement: 'Lena keeps the brass lamp at Gull Rock.', rationale: 'probe: c211 apply' } }), 'propose change')
      chId = ch.id
      const applied = ok(await onceOwner(`/api/changes/${ch.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'probe: c211 apply' } }), 'apply change')
      await checkMarks('S8 apply change', applied.new_fact_id, 'Lena', ['Gull Rock', 'Mira'])
    })
    await block('S8 revert change keeps kept_on / also_on / Linked from (c211)', async () => {
      assert.ok(chId, 'change id from apply step')
      const reverted = ok(await onceOwner(`/api/changes/${chId}/revert`, { method: 'POST', body: { rationale: 'probe: c211 revert' } }), 'revert change')
      revertedId = reverted.restored_fact_id
      await checkMarks('S8 revert change', revertedId, 'Lena', ['Gull Rock', 'Mira'])
    })
    await block('S8 translate & confirm keeps kept_on / also_on / Linked from (c211)', async () => {
      assert.ok(revertedId, 'restored id from revert step')
      ok(await onceOwner(`/api/projects/${s8.proj.id}/language`, { method: 'PUT', body: { language: 'tr' } }), 'set language to Turkish')
      await queue([reply({ statements: [
        { id: s8.goneId, statement: 'Gull Rock\'taki jetty artık yok.' },
        { id: revertedId, statement: 'Lena lambayı Gull Rock\'ta tutuyor.' },
      ] })])
      const prop = ok(await onceOwner('/api/language/canon', { method: 'POST', body: { expect_project: s8.proj.id } }), 'propose canon translation')
      await sent('S8 translate canon', 1)
      const confirmed = ok(await onceOwner('/api/language/canon/confirm', { method: 'POST', body: { expect_project: s8.proj.id, items: prop.proposals } }), 'confirm canon translation')
      check('S8 translation confirmed for both facts', [confirmed.applied.map(x => x.id).sort(), confirmed.skipped], [[revertedId, s8.goneId].sort(), []])
      const goneTr = confirmed.applied.find(x => x.id === s8.goneId).new_fact_id
      const lampTr = confirmed.applied.find(x => x.id === revertedId).new_fact_id
      await checkMarks('S8 translate & confirm (jetty)', goneTr, 'Gull Rock', ['jetty'])
      await checkMarks('S8 translate & confirm (lamp)', lampTr, 'Lena', ['Gull Rock', 'Mira'])
    })
  } finally { await s8c.close() }
}

// ---------- J. The AI wallet: a refusal stores nothing ----------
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
  ok(await payer('/api/auth/signup', { method: 'POST', body: { name: 'Wallet Writer', email: `wallet-${run}@entity-generation-probe.test`, password: PASSWORD } }), 'wallet owner signup')
  const payerStudio = ok(await payer('/api/studios', { method: 'POST', body: { name: 'Wallet studio' } }), 'wallet studio')
  const payerProject = await newProject(payer, payerStudio.id, 'Wallet')
  const wdoc = await upload(payer, 'lore.md', LORE)
  const w = await payer(`/api/documents/${wdoc.document_id}/entities`, { method: 'POST', body: {} })
  check('a wallet refusal: 402 AI_TRIAL_NEEDS_EMAIL', [w.status, code(w)], [402, 'AI_TRIAL_NEEDS_EMAIL'])
  await sent('…no model request', 0)
  check('…no run, no model_calls row', [one('select count(*) n from entity_runs where project_id = ?', payerProject.id).n, one(`select count(*) n from model_calls where project_id = ? and target_type = 'entity_run'`, payerProject.id).n], [0, 0])
  // L5 (review c182r): OUT_OF_CREDIT between the names step and an entity's facts leaves no page. A confirmed owner's Free month
  // ($1 of model cost) is used up by the names call at a steep price; the entity's call is then refused.
  await block('L5 OUT_OF_CREDIT mid-extraction leaves no page', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    const mailDir = join(dirname(dbPath), 'mail')
    const spender = session()
    const email = `spender-${run}@entity-generation-probe.test`
    ok(await spender('/api/auth/signup', { method: 'POST', body: { name: 'Spend Thrift', email, password: PASSWORD } }), 'spender signup')
    const mail = readdirSync(mailDir).filter(x => x.endsWith('.json')).map(x => JSON.parse(readFileSync(join(mailDir, x), 'utf8'))).find(m => m.to === email)
    ok(await spender('/api/account/verify-email', { method: 'POST', body: { token: new URL(mail.link).searchParams.get('token') } }), 'spender confirms')
    const sStudio = ok(await spender('/api/studios', { method: 'POST', body: { name: 'Spend studio' } }), 'spend studio')
    const sProject = await newProject(spender, sStudio.id, 'Spend')
    await setting(`price.${TEXT}`, { input_per_m: 100000, output_per_m: 100000, per_image: null, per_audio_min: null })
    const sdoc = await upload(spender, 'rook.md', '# Rook\n\nRook the dog sleeps by the fire.\n')
    await queue([reply({ intent: 'create', names: [nm('Rook', 'Rook the dog sleeps by the fire.')] })])
    const n = ok(await spender(`/api/documents/${sdoc.document_id}/entities`, { method: 'POST', body: {} }), 'names (uses the month up)')
    const x = await spender(`/api/documents/${sdoc.document_id}/entities/extract`, { method: 'POST', body: { run: n.id, names: ['Rook'] } })
    raw('L5-credit', x.data)
    await sent('the names request only (the entity\'s call refused before it went out)', 1)
    check('the entity failed OUT_OF_CREDIT, no page, no fact', [x.data.results?.[0]?.error_code, one('select count(*) n from entities where project_id = ?', sProject.id).n, one('select count(*) n from facts where project_id = ?', sProject.id).n], ['OUT_OF_CREDIT', 0, 0])
  })
} finally {
  for (const key of ['wallet.enforced', `price.${TEXT}`]) await admin('/api/admin/settings/reset', { method: 'POST', body: { key } })
}

db.close()
if (failures.length) { console.log(`entity-generation-probe: ${failures.length} block(s) failed: ${failures.join('; ')}`); process.exit(1) }
console.log('entity-generation-probe: all checks passed')
