// Published canon lock probe: every numbered point of the published-canon protection rules.
//   node scripts/published-lock-probe.mjs <url> <server cwd>/.data/storybible.db [<meta-fake url>]
// Recorded mode (<url> <db>): points 1, 2 (from_here + misread + reverts + pre-pub revert refusal), 3 (contradicts_published
// on accept, edit&accept, add-to-canon, review warning, Sherlock timing, conflict precedence), 4 (bulk accept skips
// contradicts_published and refuses mode/acknowledge_published), 5 (translation display/notInLanguage + MCP refusal),
// 6 (unpublish confirm, reason, audit, bulk, role alias, MCP refusal), race in 1 (published between propose and accept),
// agent tokens refused on every new human-only action, a project without published documents answering as before, and
// 7: facts changed before their text was published (counted, listed, quoted or answered "the text doesn't say this").
// It invites a viewer, so plan.free.seats is raised first (check-all.mjs INVITING).
// Live mode with meta-fake (<url> <db> <fake url>): additionally exercises POST /api/language/canon + confirm on locked vs
// unlocked canon facts end-to-end.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? 'http://localhost:4830').replace(/\/$/, '')
const dbPath = process.argv[3]
const fake = process.argv[4]?.replace(/\/$/, '')
if (!dbPath) throw new Error('Usage: node scripts/published-lock-probe.mjs <url> <server cwd>/.data/storybible.db [<meta-fake url>]')
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }

function client() {
  let cookie = ''
  const c = async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: form ? { cookie } : { 'content-type': 'application/json', cookie },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    })
    const set = res.headers.getSetCookie().map(x => x.split(';')[0]).filter(x => x.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
  return c
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data }
const form = (files, fields = {}) => {
  const f = new FormData()
  for (const [name, text] of files) f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  for (const [k, v] of Object.entries(fields)) f.append(k, v)
  return f
}

let _db
const getDb = () => (_db ??= new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 }))
const SNAP_TABLES = ['documents', 'facts', 'evidence', 'changes', 'conflicts', 'tasks', 'audit_events', 'fact_overrides']
function snap(projectId) {
  const d = getDb()
  const tables = new Set(d.prepare(`select name from sqlite_master where type = 'table'`).all().map(r => r.name))
  const out = {}
  for (const t of SNAP_TABLES) {
    if (!tables.has(t)) { out[t] = null; continue }
    out[t] = d.prepare(`select * from "${t}" where project_id = ? order by rowid`).all(projectId)
  }
  return out
}
function assertUnchanged(label, before, projectId) {
  const after = snap(projectId)
  assert.deepEqual(after, before, `${label}: database must not change on refusal`)
  console.log(`ok  ${label} (DB unchanged)`)
}

async function mcpClient(token) {
  const c = new Client({ name: 'published-lock-probe', version: '1.0.0' })
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  const call = async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args })
    const text = r.content.find(x => x.type === 'text')?.text ?? '{}'
    return { isError: !!r.isError, data: JSON.parse(text) }
  }
  return { call, close: () => c.close() }
}

let studioId
async function createProject(api, name) {
  if (!studioId) studioId = ok(await api('/api/studios', { method: 'POST', body: { name: `Studio ${run}` } }), 'create studio').id
  const p = ok(await api('/api/projects', { method: 'POST', body: { studio_id: studioId, name, medium: 'prose', auto_extract: false } }), `create ${name}`)
  ok(await api(`/api/projects/${p.id}/switch`, { method: 'POST' }), `open ${name}`)
  return p.id
}

const api = client()
ok(await api('/api/auth/signup', { method: 'POST', body: { name: 'Writer', email: `writer-${run}@published-lock-probe.test`, password: 'correct horse battery staple' } }), 'sign up')

// ============================================================================================================================
// Live mode (<url> <db> <fake url>): Point 5 — translating locked vs unlocked canon via /api/language/canon + confirm
// ============================================================================================================================
if (fake) {
  const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
  const reply = content => ({ fixture: 'chat-json-schema', content: JSON.stringify(content) })
  const pTr = await createProject(api, `Translate Lock ${run}`)
  // Set calendar first so the first import doesn't trigger a background calendar-suggestion call against meta-fake.
  ok(await api(`/api/projects/${pTr}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } }), 'set days calendar')
  const pubImp = ok(await api('/api/documents', { method: 'POST', form: form([['01-pub.md', 'Mara was wounded in her shoulder at the harbor.']], { type: 'works', work_state: 'published' }) }), 'import published doc')
  const drfImp = ok(await api('/api/documents', { method: 'POST', form: form([['02-drf.md', 'Tarin always carries a silver compass in his leather coat.']], { type: 'works', work_state: 'draft' }) }), 'import draft doc')
  const fLocked = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: pubImp.results[0].document_id, quote: 'Mara was wounded in her shoulder at the harbor.',
    kind: 'character', subject: 'Mara', predicate: 'wound_location_is', value: 'shoulder', statement: 'Mara was wounded in her shoulder.',
  } }), 'author locked canon fact')
  const fUnlocked = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: drfImp.results[0].document_id, quote: 'Tarin always carries a silver compass in his leather coat.',
    kind: 'character', subject: 'Tarin', predicate: 'item_is', value: 'silver compass', statement: 'Tarin always carries a silver compass in his leather coat.',
  } }), 'author unlocked canon fact')
  const tokLive = ok(await api('/api/agent-tokens', { method: 'POST', body: { name: `AgentLive ${run}`, level: 'full' } }), 'create live token')
  const mcpLive = await mcpClient(tokLive.secret)

  ok(await api(`/api/projects/${pTr}/language`, { method: 'PUT', body: { language: 'tr' } }), 'set project language tr')
  const langBefore = ok(await api('/api/language'), 'language before')
  check('5: English canon facts detected as other language', langBefore.canon.other, 2)

  await queue([reply({
    statements: [
      { id: fLocked.id, statement: 'Mara omzundan yaralandı.' },
      { id: fUnlocked.id, statement: 'Tarin gümüş bir pusula taşır.' },
    ],
  })])
  const prop = ok(await api('/api/language/canon', { method: 'POST', body: { expect_project: pTr } }), 'propose canon translation')
  const pLocked = prop.proposals.find(x => x.id === fLocked.id)
  const pUnlocked = prop.proposals.find(x => x.id === fUnlocked.id)
  check('5: both locked and unlocked proposed', [!!pLocked, !!pUnlocked], [true, true])

  const lockedRowBefore = getDb().prepare('select id, statement, version, status from facts where id = ?').get(fLocked.id)
  ok(await api('/api/language/canon/confirm', { method: 'POST', body: { expect_project: pTr, items: [pLocked, pUnlocked] } }), 'confirm translation')
  const lockedRowAfter = getDb().prepare('select id, statement, version, status, translated_statement, translated_language, translated_by, translated_at from facts where id = ?').get(fLocked.id)
  const unlockedRowAfter = getDb().prepare('select status from facts where id = ?').get(fUnlocked.id)

  check('5: locked fact keeps published original as canon, no new version, translation stored beside it', [
    lockedRowAfter.status,
    lockedRowAfter.version,
    lockedRowAfter.statement,
    lockedRowAfter.translated_statement,
    lockedRowAfter.translated_language,
    !!lockedRowAfter.translated_by,
    !!lockedRowAfter.translated_at,
  ], ['canon', lockedRowBefore.version, lockedRowBefore.statement, 'Mara omzundan yaralandı.', 'Turkish', true, true])
  check('5: unlocked fact still superseded by new version as today', unlockedRowAfter.status, 'superseded')

  const trAudit = getDb().prepare(`select * from audit_events where project_id = ? and event_type = 'fact.translated' and target_id = ?`).get(pTr, fLocked.id)
  check('5: locked translation audited', !!trAudit, true)

  const factsAfterTr = ok(await api('/api/facts?status=canon'), 'facts after translation')
  const lockedApi = factsAfterTr.find(f => f.id === fLocked.id)
  check('5: /api/facts shows original and translated_statement', [lockedApi.statement, lockedApi.translated_statement, lockedApi.translated_language], [lockedRowBefore.statement, 'Mara omzundan yaralandı.', 'Turkish'])
  const mcpTr = await mcpLive.call('ct_get_fact', { fact_id: fLocked.id })
  check('5: MCP shows original and translation', [mcpTr.data.statement, mcpTr.data.translated_statement, mcpTr.data.translated_language], [lockedRowBefore.statement, 'Mara omzundan yaralandı.', 'Turkish'])

  const otherAfter = ok(await api('/api/facts?status=canon&language=other'), 'canon language=other after translation')
  check('5: notInLanguage does not offer translated locked fact again', otherAfter.some(f => f.id === fLocked.id), false)
  const langAfter = ok(await api('/api/language'), 'language after')
  check('5: /api/language canon.other is now 0', langAfter.canon.other, 0)

  // Fix 1 (live translation path): a from_here fact (unlocked) translated via confirmCanonWording must move fact_overrides.new_fact_id
  const cTrFrom = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: fLocked.id, proposed_statement: 'Mara has a fresh wound in her leg.', proposed_answer: 'leg', rationale: 'Later injury.',
  } }), 'propose from_here for translation link test')
  const appTrFrom = ok(await api(`/api/changes/${cTrFrom.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D5 on.', mode: 'from_here', start_time: 'D5 10:00',
  } }), 'apply from_here for translation link test')
  const fFromUnlockedId = appTrFrom.new_fact_id
  await queue([reply({
    statements: [{ id: fFromUnlockedId, statement: 'Mara bacağından yeni bir yara aldı.' }],
  })])
  const prop2 = ok(await api('/api/language/canon', { method: 'POST', body: { expect_project: pTr } }), 'propose translation of unlocked from_here fact')
  const pFromItem = prop2.proposals.find(x => x.id === fFromUnlockedId)
  check('1 (live translation): unlocked from_here fact proposed for translation', !!pFromItem, true)
  const conf2 = ok(await api('/api/language/canon/confirm', { method: 'POST', body: { expect_project: pTr, items: [pFromItem] } }), 'confirm translation of unlocked from_here fact')
  const fFromTrId = conf2.applied.find(x => x.id === fFromUnlockedId)?.new_fact_id
  check('1 (live translation): translation created new canon version', !!fFromTrId, true)
  const ovrAfterTr = getDb().prepare('select published_fact_id, new_fact_id, ended_at from fact_overrides where change_id = ?').get(cTrFrom.id)
  check('1 (live translation): active link followed translated new_fact_id', [ovrAfterTr.published_fact_id, ovrAfterTr.new_fact_id, ovrAfterTr.ended_at], [fLocked.id, fFromTrId, null])
  const canonAfterTr2 = ok(await api('/api/facts?status=canon'), 'canon after from_here translation')
  check('1 (live translation): both sides still show active link', [
    canonAfterTr2.find(f => f.id === fLocked.id)?.overridden_by?.some(o => o.new_fact_id === fFromTrId),
    canonAfterTr2.find(f => f.id === fFromTrId)?.override_of?.published_fact_id === fLocked.id,
  ], [true, true])
  const danglingLive = getDb().prepare(`select count(*) n from fact_overrides o join facts pf on pf.id = o.published_fact_id join facts nf on nf.id = o.new_fact_id where o.project_id = ? and o.ended_at is null and (pf.status != 'canon' or nf.status != 'canon')`).get(pTr).n
  check('1 (live translation): no active link points at non-canon fact', danglingLive, 0)

  // 7 (live translation): a fact changed before publishing and then translated is still listed, under its translated version; "the
  // text doesn't say this" follows a translation (the same fact in other words); a quote in the published text locks it.
  {
    const imp = ok(await api('/api/documents', { method: 'POST', form: form([['03-gap.md', 'Nora has green eyes.\n\nNora wears a red scarf.']], { type: 'works', work_state: 'draft' }) }), '7: import draft')
    const gapDoc = imp.results[0].document_id
    const changed = []
    for (const [quote, to] of [['Nora has green eyes.', 'Nora has grey eyes in winter.'], ['Nora wears a red scarf.', 'Nora wears a blue scarf in winter.']]) {
      const f = ok(await api('/api/facts', { method: 'POST', body: { to: 'canon', document_id: gapDoc, quote, kind: 'character', subject: 'Nora', predicate: 'states', statement: quote } }), '7: author')
      const c = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: f.id, proposed_statement: to, rationale: 'Edit.' } }), '7: propose')
      changed.push(ok(await api(`/api/changes/${c.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply.' } }), '7: apply').new_fact_id)
    }
    ok(await api('/api/library/type', { method: 'POST', body: { document_ids: [gapDoc], type: 'works', work_state: 'published' } }), '7: publish')
    const listed = async () => ok(await api(`/api/documents/${gapDoc}`), '7: document').unquoted
    check('7 (live translation): both changed facts listed', await listed(), changed)
    ok(await api(`/api/documents/${gapDoc}/published-quote`, { method: 'POST', body: { fact_id: changed[1], absent: true } }), '7: not in the text')
    await queue([reply({ statements: [{ id: changed[0], statement: 'Nora\'nın gözleri kışın gridir.' }, { id: changed[1], statement: 'Nora kışın mavi bir atkı takar.' }] })])
    const p = ok(await api('/api/language/canon', { method: 'POST', body: { expect_project: pTr } }), '7: propose translation')
    const conf = ok(await api('/api/language/canon/confirm', { method: 'POST', body: { expect_project: pTr, items: p.proposals.filter(x => changed.includes(x.id)) } }), '7: confirm translation')
    const [eyes, scarf] = changed.map(id => conf.applied.find(x => x.id === id)?.new_fact_id)
    check('7 (live translation): the translated version is listed, the answered one stays off', [!!scarf, await listed()], [true, [eyes]])
    ok(await api(`/api/documents/${gapDoc}/published-quote`, { method: 'POST', body: { fact_id: eyes, quote: 'Nora has green eyes.' } }), '7: quote for the translated fact')
    const f = ok(await api('/api/facts?status=canon'), '7: canon').find(x => x.id === eyes)
    check('7 (live translation): locked, list empty', [f.locked, await listed()], [true, []])
  }

  await mcpLive.close()
  _db?.close()
  console.log('ALL PUBLISHED-LOCK LIVE TRANSLATION CHECKS PASSED')
  process.exit(0)
}

// ============================================================================================================================
// 0. Project WITHOUT published documents answers as before + Sherlock /api/facts?status=pending timing
// ============================================================================================================================
{
  const p0 = await createProject(api, `Unpublished ${run}`)
  const imp = ok(await api('/api/documents', { method: 'POST', form: form([['ch1.md', 'Mara wears a brass key on a leather cord.']], { type: 'works', work_state: 'draft' }) }), 'import draft ch1')
  const docId = imp.results[0].document_id
  const f = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: docId, quote: 'Mara wears a brass key on a leather cord.',
    kind: 'character', subject: 'Mara', predicate: 'item_is', value: 'brass key', statement: 'Mara wears a brass key.',
  } }), 'author draft fact')
  const canon = ok(await api('/api/facts?status=canon'), 'list canon unpublished')
  check('unpublished canon fact is not locked', [canon[0].locked, canon[0].locked_source], [false, null])
  const chg = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: f.id, proposed_statement: 'Mara wears a copper key.', rationale: 'Draft tweak.' } }), 'propose change on draft')
  const beforeBadMode = snap(p0)
  const badMode = await api(`/api/changes/${chg.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Try mode on unlocked.', mode: 'from_here', start_time: 'D2 09:00' } })
  check('mode refused on unlocked fact (400)', badMode.status, 400)
  assertUnchanged('mode on unlocked fact', beforeBadMode, p0)
  const applied = ok(await api(`/api/changes/${chg.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Normal accept on draft.' } }), 'normal accept on draft')
  check('normal change supersedes on unlocked fact', [applied.status, applied.superseded_fact_id], ['applied', f.id])
  const rev = ok(await api(`/api/changes/${chg.id}/revert`, { method: 'POST', body: { rationale: 'Normal revert on draft.' } }), 'normal revert on draft')
  check('normal revert works on unlocked fact', rev.status, 'reverted')
}

if (!fake) {
  const pSherlock = await createProject(api, `Sherlock Timing ${run}`)
  ok(await api('/api/demo/load', { method: 'POST', body: { set: 'sherlock-holmes', expect_project: pSherlock } }), 'load sherlock')
  const t0 = performance.now()
  const pending = ok(await api('/api/facts?status=pending'), 'sherlock pending')
  const elapsedMs = Math.round((performance.now() - t0) * 10) / 10
  check('sherlock pending loads with empty published_contradictions', [pending.length > 300, pending.every(f => Array.isArray(f.published_contradictions) && f.published_contradictions.length === 0)], [true, true])
  console.log(`timing GET /api/facts?status=pending on sherlock-holmes (${pending.length} pending): ${elapsedMs} ms`)
}

// ============================================================================================================================
// 1. THE LOCK: derived on read, /api/facts, /api/entities, MCP reads, and the race (published between propose and accept)
// ============================================================================================================================
const p1 = await createProject(api, `Multi-Book ${run}`)
const b1Imp = ok(await api('/api/documents', { method: 'POST', form: form([[
  '01-book-one.md',
  [
    '# Book One',
    '',
    'Mara took a wound to her left shoulder at the harbor.',
    '',
    'In truth, the doctor wrote that Mara suffered a scar along her forearm.',
    '',
    'Odo guards the Saltgate on Day 1 at 10:00.',
    '',
    'The Saltbell rings only for its sworn keeper.',
  ].join('\n'),
]], { type: 'works', work_state: 'published' }) }), 'import published book 1')
const book1Id = b1Imp.results[0].document_id

const b2Imp = ok(await api('/api/documents', { method: 'POST', form: form([[
  '02-book-two.md',
  [
    '# Book Two',
    '',
    'Mara limped from the old wound in her leg.',
    '',
    'Odo waited at the Harbor on Day 1 at 10:00.',
    '',
    'Tarin carries a silver compass in his coat.',
    '',
    'Mara speaks three languages fluently.',
  ].join('\n'),
]], { type: 'works', work_state: 'draft' }) }), 'import draft book 2')
const book2Id = b2Imp.results[0].document_id

const fWoundPub = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'canon', document_id: book1Id, quote: 'Mara took a wound to her left shoulder at the harbor.',
  kind: 'character', subject: 'Mara', predicate: 'wound_location_is', value: 'shoulder',
  statement: 'Mara was wounded in her shoulder.',
} }), 'author published wound fact')

const fOdoPub = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'canon', document_id: book1Id, quote: 'Odo guards the Saltgate on Day 1 at 10:00.',
  kind: 'event', subject: 'Odo', predicate: 'located_at', object: 'Saltgate',
  time_from: 'D1 10:00', precision: 'exact',
  statement: 'Odo is at the Saltgate.',
} }), 'author published Odo fact')

const fBellPub = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'canon', document_id: book1Id, quote: 'The Saltbell rings only for its sworn keeper.',
  kind: 'rule', subject: 'Saltbell', predicate: 'rule',
  statement: 'The Saltbell rings only for its sworn keeper.',
} }), 'author published rule fact')

const fDraftTarin = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'canon', document_id: book2Id, quote: 'Tarin carries a silver compass in his coat.',
  kind: 'character', subject: 'Tarin', predicate: 'item_is', value: 'silver compass',
  statement: 'Tarin carries a silver compass.',
} }), 'author draft Tarin fact')

// Check /api/facts?status=canon
const canonList = ok(await api('/api/facts?status=canon'), 'list canon')
const pubRow = canonList.find(f => f.id === fWoundPub.id)
const draftRow = canonList.find(f => f.id === fDraftTarin.id)
check('1: /api/facts locked=true and published source title on published fact', [pubRow.locked, pubRow.locked_source?.title], [true, 'Book One'])
check('1: /api/facts locked=false on draft fact', [draftRow.locked, draftRow.locked_source], [false, null])

// Check /api/entities/<id>
const entities = ok(await api('/api/entities'), 'list entities')
const maraEnt = entities.find(e => e.name === 'Mara')
const maraPage = ok(await api(`/api/entities/${maraEnt.id}`), 'entity page Mara')
const maraPubFact = maraPage.facts.find(f => f.id === fWoundPub.id)
check('1: entity page carries locked=true and published source title', [maraPubFact.locked, maraPubFact.locked_source?.title], [true, 'Book One'])

// Create full MCP token for P1
const tok = ok(await api('/api/agent-tokens', { method: 'POST', body: { name: `Agent ${run}`, level: 'full' } }), 'create full token')
const mcp = await mcpClient(tok.secret)

// Check MCP fact reads
const mcpFact = await mcp.call('ct_get_fact', { fact_id: fWoundPub.id })
check('1: MCP ct_get_fact carries locked=true and title', [mcpFact.isError, mcpFact.data.locked, mcpFact.data.locked_source?.title], [false, true, 'Book One'])
const mcpSearch = await mcp.call('ct_search_facts', { query: 'shoulder' })
const mcpSearchHit = mcpSearch.data.facts?.find(f => f.id === fWoundPub.id)
check('1: MCP ct_search_facts carries locked=true and title', [mcpSearch.isError, mcpSearchHit?.locked, mcpSearchHit?.locked_source?.title], [false, true, 'Book One'])
const mcpEnt = await mcp.call('ct_get_entity', { entity: 'Mara' })
const mcpEntFact = mcpEnt.data.canon?.facts?.find(f => f.id === fWoundPub.id)
check('1: MCP ct_get_entity carries locked=true and title', [mcpEnt.isError, mcpEntFact?.locked, mcpEntFact?.locked_source?.title], [false, true, 'Book One'])
const mcpReviewCanon = await mcp.call('ct_review', { action: 'list', status: 'canon' })
const mcpRevHit = mcpReviewCanon.data.facts?.find(f => f.id === fWoundPub.id)
check('1: MCP ct_review list carries locked=true and title', [mcpReviewCanon.isError, mcpRevHit?.locked, mcpRevHit?.locked_source?.title], [false, true, 'Book One'])

// Race in 1: document becomes published BETWEEN propose and accept
const raceImp = ok(await api('/api/documents', { method: 'POST', form: form([['03-race.md', 'Kael sails north in autumn.']], { type: 'works', work_state: 'draft' }) }), 'import race doc')
const raceDocId = raceImp.results[0].document_id
const fRace = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'canon', document_id: raceDocId, quote: 'Kael sails north in autumn.',
  kind: 'event', subject: 'Kael', predicate: 'sails_to', object: 'north', statement: 'Kael sails north in autumn.',
} }), 'author race fact')
const cRace = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: fRace.id, proposed_statement: 'Kael sails south in autumn.', rationale: 'Draft change before publication.' } }), 'propose race change')
ok(await api('/api/library/type', { method: 'POST', body: { document_ids: [raceDocId], type: 'works', work_state: 'published' } }), 'publish race doc between propose and accept')
const beforeRace = snap(p1)
const raceRes = await api(`/api/changes/${cRace.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Accept without mode after publication.' } })
check('1 race: published between propose and accept returns 409 PUBLISHED_LOCKED', [raceRes.status, raceRes.data?.statusMessage ?? raceRes.data?.data?.code], [409, 'PUBLISHED_LOCKED'])
assertUnchanged('1 race refusal', beforeRace, p1)

// ============================================================================================================================
// 2. CHANGING A LOCKED FACT: without mode (409), mode 'from_here' (time, timeline, doc) + revert, mode 'misread' + revert,
//    pre-pub normal change revert refused after publication
// ============================================================================================================================
const cFrom = ok(await api('/api/changes', { method: 'POST', body: {
  target_fact_id: fWoundPub.id, proposed_statement: 'Mara has a healed shoulder and a fresh rib scar.', rationale: 'Story moves on in Book 2.',
} }), 'propose from_here change')

// Without mode -> 409 PUBLISHED_LOCKED, DB unchanged
const beforeNoMode = snap(p1)
const noMode = await api(`/api/changes/${cFrom.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'No mode sent.' } })
check('2: accept locked change without mode -> 409 PUBLISHED_LOCKED', [noMode.status, noMode.data?.statusMessage ?? noMode.data?.data?.code], [409, 'PUBLISHED_LOCKED'])
assertUnchanged('2: accept locked without mode', beforeNoMode, p1)

// from_here without start -> 400, DB unchanged
const beforeNoStart = snap(p1)
const noStart = await api(`/api/changes/${cFrom.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Missing start.', mode: 'from_here' } })
check('2a: from_here without start -> 400', noStart.status, 400)
assertUnchanged('2a: from_here without start', beforeNoStart, p1)

// from_here with TWO starts -> 400, DB unchanged
const beforeTwoStarts = snap(p1)
const twoStarts = await api(`/api/changes/${cFrom.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Two starts.', mode: 'from_here', start_time: 'D5 10:00', start_document_id: book2Id } })
check('2a: from_here with two starts -> 400', twoStarts.status, 400)
assertUnchanged('2a: from_here with two starts', beforeTwoStarts, p1)

// Create a branch timeline for testing timeline start as well
const branchTl = ok(await api('/api/timelines', { method: 'POST', body: { name: 'Alternate Arc', branch_point: 'D2' } }), 'create branch timeline')

// Apply from_here with start_time + explanation
const appliedFrom = ok(await api(`/api/changes/${cFrom.id}/decision`, { method: 'POST', body: {
  decision: 'accept', rationale: 'Approved progression.', mode: 'from_here', start_time: 'D5 10:00', explanation: 'After the winter siege.',
} }), 'apply from_here (time)')
check('2a: from_here applied', [appliedFrom.status, appliedFrom.mode, appliedFrom.published_fact_id], ['applied', 'from_here', fWoundPub.id])
const newFromId = appliedFrom.new_fact_id

// Verify published fact untouched, new fact version 1, origin change:<id>, prior_source citations, fact_overrides row
const afterFromCanon = ok(await api('/api/facts?status=canon'), 'canon after from_here')
const pubAfterFrom = afterFromCanon.find(f => f.id === fWoundPub.id)
const newAfterFrom = afterFromCanon.find(f => f.id === newFromId)
check('2a: published fact stays canon, untouched, version 1', [pubAfterFrom.status, pubAfterFrom.version, pubAfterFrom.statement], ['canon', 1, 'Mara was wounded in her shoulder.'])
check('2a: new fact is canon, version 1, origin change:<id>, t_from set, prior_source', [
  newAfterFrom.status, newAfterFrom.version, newAfterFrom.origin, newAfterFrom.t_from != null,
  newAfterFrom.evidence.every(e => e.support === 'prior_source'),
  newAfterFrom.locked,
], ['canon', 1, `change:${cFrom.id}`, true, true, false])
check('2a: both facts show override link', [
  pubAfterFrom.overridden_by?.length,
  pubAfterFrom.overridden_by?.[0]?.new_fact_id,
  pubAfterFrom.overridden_by?.[0]?.summary?.includes('Published:') && pubAfterFrom.overridden_by?.[0]?.summary?.includes('From '),
  newAfterFrom.override_of?.published_fact_id,
  newAfterFrom.override_of?.explanation,
  newAfterFrom.override_of?.summary?.includes('Published:') && newAfterFrom.override_of?.summary?.includes('From '),
], [1, newFromId, true, fWoundPub.id, 'After the winter siege.', true])

const ovrRow = getDb().prepare('select * from fact_overrides where change_id = ?').get(cFrom.id)
check('2a: fact_overrides row stored', [ovrRow.published_fact_id, ovrRow.new_fact_id, ovrRow.start_kind, ovrRow.explanation, ovrRow.ended_at], [fWoundPub.id, newFromId, 'time', 'After the winter siege.', null])

// Linked pair NEVER reported as conflict of each other; Ask and Export show both; MCP shows override link
const scanAfterFrom = ok(await api('/api/conflicts/scan', { method: 'POST' }), 'scan after from_here')
const conflictsAfterFrom = ok(await api('/api/conflicts'), 'conflicts after from_here')
const pairConflict = conflictsAfterFrom.find(c =>
  (c.left_fact_id === fWoundPub.id && c.right_fact_id === newFromId)
  || (c.left_fact_id === newFromId && c.right_fact_id === fWoundPub.id))
check('2a: linked override pair never reported as conflict', pairConflict ?? null, null)

// Ask shows both
const qa = ok(await api('/api/qa', { method: 'POST', body: { question: 'Where was Mara wounded?' } }), 'ask about Mara wound')
const qaIds = qa.cited.map(f => f.id)
check('2a: Ask returns both published and override fact', [qaIds.includes(fWoundPub.id), qaIds.includes(newFromId)], [true, true])

// Export shows both with where second starts
const md = ok(await api('/api/export/bible?format=md'), 'export bible md')
check('2a: Export includes both facts and start marker', [
  typeof md === 'string' && md.includes('Mara was wounded in her shoulder.'),
  typeof md === 'string' && md.includes('Mara has a healed shoulder and a fresh rib scar.'),
  typeof md === 'string' && md.includes('From D5 10:00 on'),
], [true, true, true])

// MCP reads show override link on both
const mcpPubAfter = await mcp.call('ct_get_fact', { fact_id: fWoundPub.id })
const mcpNewAfter = await mcp.call('ct_get_fact', { fact_id: newFromId })
check('2a: MCP shows override link on both facts', [
  mcpPubAfter.data.overridden_by?.[0]?.new_fact_id,
  mcpNewAfter.data.override_of?.published_fact_id,
], [newFromId, fWoundPub.id])

// Also verify from_here with start_timeline_id and start_document_id
const cFromTl = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: fOdoPub.id, proposed_statement: 'Odo leaves the Saltgate for the Harbor.', rationale: 'Branch change.' } }), 'propose from_here timeline')
const appFromTl = ok(await api(`/api/changes/${cFromTl.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'On alternate branch.', mode: 'from_here', start_timeline_id: branchTl.id } }), 'apply from_here timeline')
const tlFact = (ok(await api('/api/facts?status=canon'), 'canon after tl override')).find(f => f.id === appFromTl.new_fact_id)
check('2a: from_here timeline sets timeline_id', [tlFact.timeline_id, tlFact.override_of?.start_kind], [branchTl.id, 'timeline'])

const cFromDoc = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: fBellPub.id, proposed_statement: 'The Saltbell rings for anyone who knows the chant.', rationale: 'Book 2 change.' } }), 'propose from_here doc')
const appFromDoc = ok(await api(`/api/changes/${cFromDoc.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'From Book Two on.', mode: 'from_here', start_document_id: book2Id } }), 'apply from_here doc')
const docFact = (ok(await api('/api/facts?status=canon'), 'canon after doc override')).find(f => f.id === appFromDoc.new_fact_id)
check('2a: from_here document stores document start', [docFact.override_of?.start_kind, docFact.override_of?.start_label], ['document', 'Book Two'])

// Revert from_here: ends override and supersedes ONLY the added fact; published fact untouched
const pubRowBeforeRevert = getDb().prepare('select * from facts where id = ?').get(fWoundPub.id)
const revFrom = ok(await api(`/api/changes/${cFrom.id}/revert`, { method: 'POST', body: { rationale: 'Actually keep original rule.' } }), 'revert from_here')
check('2a revert: status reverted', revFrom.status, 'reverted')
const ovrAfterRev = getDb().prepare('select * from fact_overrides where change_id = ?').get(cFrom.id)
const pubRowAfterRevert = getDb().prepare('select * from facts where id = ?').get(fWoundPub.id)
const newRowAfterRevert = getDb().prepare('select * from facts where id = ?').get(newFromId)
check('2a revert: override ended, added fact superseded, published fact untouched', [
  ovrAfterRev.ended_at != null,
  newRowAfterRevert.status,
  pubRowAfterRevert,
], [true, 'superseded', pubRowBeforeRevert])

// 2b: mode 'misread'
const cMis = ok(await api('/api/changes', { method: 'POST', body: {
  target_fact_id: fWoundPub.id, proposed_statement: 'Mara suffered a scar along her forearm.', rationale: 'We misread the passage.',
} }), 'propose misread change')

// Wrong quote -> 422 QUOTE_NOT_IN_PUBLISHED, DB unchanged
const beforeBadQuote = snap(p1)
const badQuote = await api(`/api/changes/${cMis.id}/decision`, { method: 'POST', body: {
  decision: 'accept', rationale: 'Correct misread.', mode: 'misread', quote: 'This sentence does not exist in Book One at all.',
} })
check('2b: misread with bad quote -> 422 QUOTE_NOT_IN_PUBLISHED', [badQuote.status, badQuote.data?.statusMessage ?? badQuote.data?.data?.code], [422, 'QUOTE_NOT_IN_PUBLISHED'])
assertUnchanged('2b: misread bad quote', beforeBadQuote, p1)

// Valid quote in published doc -> 200, supersedes, evidence is that quote, audit change.published_corrected
const misQuote = 'In truth, the doctor wrote that Mara suffered a scar along her forearm.'
const appMis = ok(await api(`/api/changes/${cMis.id}/decision`, { method: 'POST', body: {
  decision: 'accept', rationale: 'Doctor note clarifies forearm.', mode: 'misread', quote: misQuote,
} }), 'apply misread')
check('2b: misread applied', [appMis.status, appMis.mode, appMis.superseded_fact_id], ['applied', 'misread', fWoundPub.id])
const misFact = (ok(await api('/api/facts?status=canon'), 'canon after misread')).find(f => f.id === appMis.new_fact_id)
const oldPubStatus = getDb().prepare('select status from facts where id = ?').get(fWoundPub.id).status
const misAudit = getDb().prepare(`select * from audit_events where project_id = ? and event_type = 'change.published_corrected' and target_id = ?`).get(p1, appMis.new_fact_id)
check('2b: old version superseded, new version cites verified quote, audited change.published_corrected', [
  oldPubStatus, misFact.version, misFact.supersedes_id, misFact.evidence.length, misFact.evidence[0].quote, misFact.evidence[0].verified,
  misFact.evidence[0].support, !!misAudit && JSON.parse(misAudit.detail).quote === misQuote,
], ['superseded', 2, fWoundPub.id, 1, misQuote, 1, 'supports', true])

// Revert misread -> restores as today
const revMis = ok(await api(`/api/changes/${cMis.id}/revert`, { method: 'POST', body: { rationale: 'Actually the shoulder line was right.' } }), 'revert misread')
check('2b revert: restores as new canon version', [revMis.status, !!revMis.restored_fact_id], ['reverted', true])
const fWoundCurrentId = revMis.restored_fact_id

// Normal change applied BEFORE publication, then document published, then revert -> 409 PUBLISHED_LOCKED
const preImp = ok(await api('/api/documents', { method: 'POST', form: form([['04-prepub.md', 'Sora lives in the northern tower.']], { type: 'works', work_state: 'draft' }) }), 'import pre-pub doc')
const preDocId = preImp.results[0].document_id
const fPre = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'canon', document_id: preDocId, quote: 'Sora lives in the northern tower.',
  kind: 'character', subject: 'Sora', predicate: 'home_is', value: 'northern tower', statement: 'Sora lives in the northern tower.',
} }), 'author pre-pub fact')
const cPre = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: fPre.id, proposed_statement: 'Sora lives in the southern tower.', rationale: 'Pre-pub edit.' } }), 'propose pre-pub change')
ok(await api(`/api/changes/${cPre.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply before publishing.' } }), 'apply pre-pub change')
ok(await api('/api/library/type', { method: 'POST', body: { document_ids: [preDocId], type: 'works', work_state: 'published' } }), 'publish pre-pub doc')
const beforePreRev = snap(p1)
const preRev = await api(`/api/changes/${cPre.id}/revert`, { method: 'POST', body: { rationale: 'Try revert after publishing.' } })
check('2 revert: pre-pub normal change reverted after publish -> 409 PUBLISHED_LOCKED', [preRev.status, preRev.data?.statusMessage ?? preRev.data?.data?.code], [409, 'PUBLISHED_LOCKED'])
assertUnchanged('2 revert pre-pub after publish', beforePreRev, p1)

// ============================================================================================================================
// 3. CONTRADICTING A PUBLISHED FACT & PRECEDENCE ON CONFLICTS
// ============================================================================================================================
// Add pending candidate from Book Two (draft) contradicting fWoundCurrentId (Mara's wound_location_is shoulder in published Book One)
const candWound = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'review', document_id: book2Id, quote: 'Mara limped from the old wound in her leg.',
  kind: 'character', subject: 'Mara', predicate: 'wound_location_is', value: 'leg',
  statement: 'Mara was wounded in her leg.',
} }), 'add pending contradicting wound candidate')

// /api/facts?status=pending shows published_contradictions BEFORE clicking Accept
const pendingList = ok(await api('/api/facts?status=pending'), 'list pending with contradiction')
const candRow = pendingList.find(f => f.id === candWound.id)
check('3: pending candidate carries published_contradictions before click', [
  candRow.published_contradictions?.length,
  candRow.published_contradictions?.[0]?.published_fact_id,
  candRow.published_contradictions?.[0]?.published_source_title,
  candRow.published_contradictions?.[0]?.candidate_source_title,
  !!candRow.published_contradictions?.[0]?.published_quote,
  !!candRow.published_contradictions?.[0]?.candidate_quote,
  !!candRow.published_contradictions?.[0]?.rationale,
], [1, fWoundCurrentId, 'Book One', 'Book Two', true, true, true])

// First accept without acknowledge_published -> 409 CONTRADICTS_PUBLISHED, DB unchanged
const beforeCandRefuse = snap(p1)
const candRefuse = await api(`/api/facts/${candWound.id}/review`, { method: 'POST', body: { decision: 'accept' } })
check('3: accept contradicting candidate -> 409 CONTRADICTS_PUBLISHED', [
  candRefuse.status,
  candRefuse.data?.statusMessage ?? candRefuse.data?.data?.code,
  candRefuse.data?.data?.contradictions?.[0]?.published_fact_id,
  candRefuse.data?.data?.contradictions?.[0]?.published_statement,
  candRefuse.data?.data?.contradictions?.[0]?.candidate_statement,
], [409, 'CONTRADICTS_PUBLISHED', fWoundCurrentId, 'Mara was wounded in her shoulder.', 'Mara was wounded in her leg.'])
assertUnchanged('3: accept without ack', beforeCandRefuse, p1)

// Wrong acknowledge_published id -> asks again (409), DB unchanged
const beforeWrongAck = snap(p1)
const wrongAck = await api(`/api/facts/${candWound.id}/review`, { method: 'POST', body: { decision: 'accept', acknowledge_published: ['fact_0000000000000000'] } })
check('3: wrong acknowledge_published -> 409 CONTRADICTS_PUBLISHED', [wrongAck.status, wrongAck.data?.statusMessage ?? wrongAck.data?.data?.code], [409, 'CONTRADICTS_PUBLISHED'])
assertUnchanged('3: wrong ack', beforeWrongAck, p1)

// Edit & accept that creates a contradiction -> 409 CONTRADICTS_PUBLISHED, DB unchanged
const candEdit = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'review', document_id: book2Id, quote: 'Mara speaks three languages fluently.',
  kind: 'character', subject: 'Mara', predicate: 'languages_is', value: 'three',
  statement: 'Mara speaks three languages.',
} }), 'add non-clashing pending candidate')
const beforeEditRefuse = snap(p1)
const editRefuse = await api(`/api/facts/${candEdit.id}/review`, { method: 'POST', body: {
  decision: 'correct_and_accept',
  corrected: { predicate: 'wound_location_is', object: 'leg', statement: 'Mara was wounded in her leg.' },
} })
check('3: correct_and_accept introducing contradiction -> 409 CONTRADICTS_PUBLISHED', [editRefuse.status, editRefuse.data?.statusMessage ?? editRefuse.data?.data?.code], [409, 'CONTRADICTS_PUBLISHED'])
assertUnchanged('3: edit&accept without ack', beforeEditRefuse, p1)

// Confirm accept with acknowledge_published -> accepted AND conflict open at once
ok(await api(`/api/facts/${candWound.id}/review`, { method: 'POST', body: { decision: 'accept', acknowledge_published: [fWoundCurrentId] } }), 'accept with acknowledge_published')
const conflictsNow = ok(await api('/api/conflicts'), 'conflicts after acknowledged accept')
const woundConf = conflictsNow.find(c =>
  (c.left_fact_id === fWoundCurrentId && c.right_fact_id === candWound.id)
  || (c.left_fact_id === candWound.id && c.right_fact_id === fWoundCurrentId))
check('3: conflict opened at once on confirm, shows published side and standing (decides nothing)', [
  woundConf?.status,
  woundConf?.precedence != null,
  woundConf?.left_fact_id === fWoundCurrentId ? woundConf.precedence.left_published : woundConf.precedence.right_published,
  woundConf?.left_fact_id === fWoundCurrentId ? woundConf.precedence.stands : (woundConf.precedence.stands === 'left' ? 'right' : woundConf.precedence.stands === 'right' ? 'left' : woundConf.precedence.stands),
], ['open', true, true, 'left'])

// Add fact straight to canon contradicting published Odo location -> 409 then confirm
const beforeAddCanon = snap(p1)
const addCanonRefuse = await api('/api/facts', { method: 'POST', body: {
  to: 'canon', document_id: book2Id, quote: 'Odo waited at the Harbor on Day 1 at 10:00.',
  kind: 'event', subject: 'Odo', predicate: 'located_at', object: 'Harbor',
  time_from: 'D1 10:00', precision: 'exact', statement: 'Odo is at the Harbor.',
} })
check('3: Add fact to canon contradicting published -> 409 CONTRADICTS_PUBLISHED', [addCanonRefuse.status, addCanonRefuse.data?.statusMessage ?? addCanonRefuse.data?.data?.code], [409, 'CONTRADICTS_PUBLISHED'])
assertUnchanged('3: Add fact to canon without ack', beforeAddCanon, p1)

const addCanonOk = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'canon', document_id: book2Id, quote: 'Odo waited at the Harbor on Day 1 at 10:00.',
  kind: 'event', subject: 'Odo', predicate: 'located_at', object: 'Harbor',
  time_from: 'D1 10:00', precision: 'exact', statement: 'Odo is at the Harbor.',
  acknowledge_published: [fOdoPub.id],
} }), 'Add fact to canon with ack')
const conflictsAfterAdd = ok(await api('/api/conflicts'), 'conflicts after add-to-canon')
const odoConf = conflictsAfterAdd.find(c =>
  (c.left_fact_id === fOdoPub.id && c.right_fact_id === addCanonOk.id)
  || (c.left_fact_id === addCanonOk.id && c.right_fact_id === fOdoPub.id))
check('3: Add fact to canon opens conflict at once', odoConf?.status, 'open')

// ============================================================================================================================
// 4. BULK ACCEPT: skips contradicts_published, refuses mode / acknowledge_published
// ============================================================================================================================
const candBulkClash = ok(await api('/api/facts', { method: 'POST', body: {
  to: 'review', document_id: book2Id, quote: 'Mara limped from the old wound in her leg.',
  kind: 'character', subject: 'Mara', predicate: 'wound_location_is', value: 'knee',
  statement: 'Mara was wounded in her knee.',
} }), 'add bulk-clashing pending candidate')
const pendingForBulk = ok(await api('/api/facts?status=pending'), 'pending for bulk')
const fp = (f) => {
  // Use the real fingerprint? Actually we can send a bad/dummy check for mode/ack first, and for real bulk we use candEdit (which has no contradiction) + candBulkClash.
  return f
}
// Reject mode and acknowledge_published on bulk route
const beforeBulkBad = snap(p1)
const bulkWithMode = await api('/api/facts/accept-verified', { method: 'POST', body: { items: [{ id: candBulkClash.id, fingerprint: 'x' }], mode: 'from_here' } })
const bulkWithAck = await api('/api/facts/accept-verified', { method: 'POST', body: { items: [{ id: candBulkClash.id, fingerprint: 'x' }], acknowledge_published: [fWoundCurrentId] } })
check('4: bulk refuses mode and acknowledge_published (400)', [bulkWithMode.status, bulkWithAck.status], [400, 400])
assertUnchanged('4: bulk with mode/ack', beforeBulkBad, p1)

// Bulk accept skips candBulkClash with reason 'contradicts_published' (even before fingerprint check, like ai_flagged!)
const bulkRes = ok(await api('/api/facts/accept-verified', { method: 'POST', body: { items: [{ id: candBulkClash.id, fingerprint: 'checked-after-published' }] } }), 'bulk accept clashing candidate')
check('4: bulk skips contradicts_published and keeps it pending', [
  bulkRes.accepted,
  bulkRes.skipped,
  getDb().prepare('select status from facts where id = ?').get(candBulkClash.id).status,
], [[], [{ id: candBulkClash.id, reason: 'contradicts_published' }], 'pending'])

// ============================================================================================================================
// 6. UNPUBLISHING + Precedence between two published Works
// ============================================================================================================================
// Publish Book Two too -> verify conflict precedence between two published Works (earlier reading order 01-book-one stands!)
ok(await api('/api/library/type', { method: 'POST', body: { document_ids: [book2Id], type: 'works', work_state: 'published' } }), 'publish book 2')
const conflictsTwoPub = ok(await api('/api/conflicts'), 'conflicts between two published works')
const woundTwoPub = conflictsTwoPub.find(c => c.id === woundConf.id)
check('3 precedence: between two published Works, earlier in reading order (Book One) stands', [
  woundTwoPub.precedence.left_published,
  woundTwoPub.precedence.right_published,
  woundTwoPub.left_fact_id === fWoundCurrentId ? woundTwoPub.precedence.stands : (woundTwoPub.precedence.stands === 'left' ? 'right' : 'left'),
], [true, true, 'left'])

// Preview of unpublishing says unpublishing count and how many facts lose protection
const unpubPreview = ok(await api('/api/library/type', { method: 'POST', body: { document_ids: [book2Id], type: 'works', work_state: 'draft', preview: true } }), 'unpublish preview')
check('6: preview reports unpublishing and unprotecting_facts', [unpubPreview.unpublishing, unpubPreview.unprotecting_facts >= 2], [1, true])

// Unpublish without unpublish:true + reason -> 409 UNPUBLISH_CONFIRM, DB unchanged
const beforeUnpub1 = snap(p1)
const unpubNoConfirm = await api('/api/library/type', { method: 'POST', body: { document_ids: [book2Id], type: 'works', work_state: 'draft' } })
check('6: unpublish without confirm -> 409 UNPUBLISH_CONFIRM', [unpubNoConfirm.status, unpubNoConfirm.data?.statusMessage ?? unpubNoConfirm.data?.data?.code], [409, 'UNPUBLISH_CONFIRM'])
assertUnchanged('6: unpublish without confirm', beforeUnpub1, p1)

// Unpublish with unpublish:true but empty reason -> 409 UNPUBLISH_CONFIRM, DB unchanged
const beforeUnpub2 = snap(p1)
const unpubEmptyReason = await api('/api/library/type', { method: 'POST', body: { document_ids: [book2Id], type: 'works', work_state: 'draft', unpublish: true, reason: '   ' } })
check('6: unpublish with empty reason -> 409 UNPUBLISH_CONFIRM', [unpubEmptyReason.status, unpubEmptyReason.data?.statusMessage ?? unpubEmptyReason.data?.data?.code], [409, 'UNPUBLISH_CONFIRM'])
assertUnchanged('6: unpublish empty reason', beforeUnpub2, p1)

// Unpublish via role alias (/api/library/role -> reference) without confirm -> 409 UNPUBLISH_CONFIRM, DB unchanged
const beforeRoleUnpub = snap(p1)
const roleUnpub = await api('/api/library/role', { method: 'POST', body: { document_ids: [book2Id], role: 'reference' } })
check('6: role alias unpublish without confirm -> 409 UNPUBLISH_CONFIRM', [roleUnpub.status, roleUnpub.data?.statusMessage ?? roleUnpub.data?.data?.code], [409, 'UNPUBLISH_CONFIRM'])
assertUnchanged('6: role alias unpublish', beforeRoleUnpub, p1)

// Unpublish via MCP ct_library set_type -> refused FORBIDDEN, DB unchanged
const beforeMcpUnpub = snap(p1)
const mcpUnpub = await mcp.call('ct_library', { action: 'set_type', documents: [book2Id], type: 'chapter', state: 'draft' })
check('6: MCP refused from unpublishing', [mcpUnpub.isError, mcpUnpub.data?.error?.code], [true, 'FORBIDDEN'])
assertUnchanged('6: MCP unpublish', beforeMcpUnpub, p1)

// Also test MCP refused on every new human-only action (accepting locked change, reverting, accepting contradicting candidate, adding to canon)
const beforeMcpActions = snap(p1)
const mcpAcceptLocked = await mcp.call('ct_change', { action: 'accept', change_id: cRace.id, mode: 'from_here', start_time: 'D5 10:00', rationale: 'Agent try' })
const mcpRevert = await mcp.call('ct_change', { action: 'revert', change_id: cFromTl.id, rationale: 'Agent revert' })
const mcpAcceptCand = await mcp.call('ct_review', { action: 'accept', fact_id: candBulkClash.id, acknowledge_published: [fWoundCurrentId] })
const mcpAddCanon = await mcp.call('ct_review', { action: 'add', to: 'canon', document: book2Id, quote: 'Tarin carries a silver compass in his coat.', statement: 'Tarin has a compass.', subject: 'Tarin', predicate: 'has' })
check('MCP refused on every human-only decision', [
  mcpAcceptLocked.isError && mcpAcceptLocked.data?.error?.code === 'FORBIDDEN',
  mcpRevert.isError && mcpRevert.data?.error?.code === 'FORBIDDEN',
  mcpAcceptCand.isError && mcpAcceptCand.data?.error?.code === 'FORBIDDEN',
  mcpAddCanon.isError && mcpAddCanon.data?.error?.code === 'FORBIDDEN',
], [true, true, true, true])
assertUnchanged('MCP human-only actions', beforeMcpActions, p1)

// Bulk unpublish of two docs without confirm -> refused, neither changes
const beforeBulkUnpub = snap(p1)
const bulkUnpubNo = await api('/api/library/type', { method: 'POST', body: { document_ids: [book2Id, preDocId], type: 'works', work_state: 'draft' } })
check('6: bulk unpublish without confirm -> 409 UNPUBLISH_CONFIRM', [bulkUnpubNo.status, bulkUnpubNo.data?.statusMessage ?? bulkUnpubNo.data?.data?.code], [409, 'UNPUBLISH_CONFIRM'])
assertUnchanged('6: bulk unpublish without confirm', beforeBulkUnpub, p1)

// Bulk unpublish WITH confirm + one reason -> succeeds and audits document.unpublished for each with reason
ok(await api('/api/library/type', { method: 'POST', body: { document_ids: [book2Id, preDocId], type: 'works', work_state: 'draft', unpublish: true, reason: 'Pulled back for second-edition copyedit.' } }), 'bulk unpublish with reason')
const unpubAudits = getDb().prepare(`select target_id, detail from audit_events where project_id = ? and event_type = 'document.unpublished' order by rowid`).all(p1)
check('6: document.unpublished audited for both with reason', [
  unpubAudits.length,
  unpubAudits.map(a => a.target_id).sort(),
  unpubAudits.every(a => JSON.parse(a.detail).reason === 'Pulled back for second-edition copyedit.'),
], [2, [book2Id, preDocId].sort(), true])

// ============================================================================================================================
// FOLLOW-UP FIXES 1–9: link continuity, proposed_answer, branch calendar, plain wording, time-bound ATTRIBUTE_MISMATCH,
//                      prior_source standing & factLines, change CONTRADICTS_PUBLISHED, reverted from_here card
// ============================================================================================================================
const p2 = await createProject(api, `Published Lock Fixes ${run}`)
const tok2 = ok(await api('/api/agent-tokens', { method: 'POST', body: { name: `AgentFixes ${run}`, level: 'full' } }), 'create fixes token')
const mcp2 = await mcpClient(tok2.secret)

const pubFixImp = ok(await api('/api/documents', { method: 'POST', form: form([[
  '01-published.md',
  [
    '# Published Volume',
    '',
    'Mara took a wound to her left shoulder at the harbor.',
    '',
    'The doctor wrote that Mara suffered a scar along her forearm.',
    '',
    'Thomas is 27 years old.',
    '',
    'The sign read: Thomas is 72 years old.',
    '',
    'Odo guards the Saltgate on Day 1 at 10:00.',
    '',
    'The Saltbell rings only for its sworn keeper.',
    '',
    'Aria has black hair.',
    '',
    'Bram wears a grey cloak.',
    '',
    'Corin wore a brown coat on Day 1 at 08:00.',
    '',
    'Dax stood at the Tower on Day 1 at 10:00.',
    '',
    'Nora has green eyes.',
    '',
    'Nora had blue eyes on Day 10 at 10:00.',
    '',
    'Lira is 40 years old on Day 2.',
    '',
    'Lira is 45 years old on Day 2.',
  ].join('\n'),
]], { type: 'works', work_state: 'published' }) }), 'import fixes published doc')
const pubFixId = pubFixImp.results[0].document_id

const drfFixImp = ok(await api('/api/documents', { method: 'POST', form: form([[
  '02-draft.md',
  [
    '# Draft Sequel',
    '',
    'Mara limped from an ankle wound on Day 10 at 10:00.',
    '',
    'Tarin carries a brass key in his coat.',
    '',
    'Kip is 27 years old.',
    '',
    'Sera is stationed at the Saltgate on Day 1 at 10:00.',
    '',
    'Aria had red hair on Day 5 at 09:59.',
    '',
    'Aria had green hair on Day 5 at 10:00.',
    '',
    'Aria had blue hair on Day 10 at 12:00.',
    '',
    'Aria has purple hair.',
    '',
    'Bram wore a red cloak on Day 4.',
    '',
    'Bram wore a green cloak on Day 5 at 00:00.',
    '',
    'Bram wore a blue cloak on Day 10.',
    '',
    'Bram wears a purple cloak.',
    '',
    'Corin wore a red coat on Day 3 at 12:00.',
    '',
    'Dax stood at the Market on Day 10 at 10:00.',
    '',
    'Lira is 30 years old on Day 2.',
  ].join('\n'),
]], { type: 'works', work_state: 'draft' }) }), 'import fixes draft doc')
const drfFixId = drfFixImp.results[0].document_id

const addF = async o => ok(await api('/api/facts', { method: 'POST', body: { to: 'canon', kind: 'character', ...o } }), `author ${o.statement}`)

// --- Fix 4: error messages avoid API/DB jargon and "verbatim" ---
{
  const badUnpub = await api('/api/library/type', { method: 'POST', body: { document_ids: [pubFixId], type: 'works', work_state: 'draft' } })
  check('fix 4: UNPUBLISH_CONFIRM message avoids unpublish: true', [badUnpub.status, !String(badUnpub.data?.message ?? '').includes('unpublish: true')], [409, true])
}

// --- Fix 1: "from here on" link follows EVERY supersede path (ordinary change, revert, misread, misread revert) + scan ---
{
  const pWound = await addF({
    document_id: pubFixId, quote: 'Mara took a wound to her left shoulder at the harbor.',
    subject: 'Mara', predicate: 'wound_location_is', value: 'shoulder', statement: 'Mara was wounded in her shoulder.',
  })
  const cFh = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pWound.id, proposed_statement: 'Mara has a wound in her leg.', proposed_answer: 'leg', rationale: 'Later arc.',
  } }), 'fix 1: propose from_here')
  const aFh = ok(await api(`/api/changes/${cFh.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D5 on.', mode: 'from_here', start_time: 'D5 10:00',
  } }), 'fix 1: apply from_here')
  const n1 = aFh.new_fact_id

  // 1a: Ordinary change of the unlocked new fact
  const cOrd = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: n1, proposed_statement: 'Mara has a wound in her left leg.', proposed_answer: 'left leg', rationale: 'Specify side.',
  } }), 'fix 1a: propose ordinary change on new fact')
  const aOrd = ok(await api(`/api/changes/${cOrd.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply.' } }), 'fix 1a: apply ordinary change')
  const n2 = aOrd.new_fact_id
  let ovr = getDb().prepare('select published_fact_id, new_fact_id, ended_at from fact_overrides where change_id = ?').get(cFh.id)
  check('fix 1a: link followed ordinary change of new fact', [ovr.published_fact_id, ovr.new_fact_id, ovr.ended_at], [pWound.id, n2, null])

  // 1b: Revert of that ordinary change brings link back to the fact that is canon again
  const rOrd = ok(await api(`/api/changes/${cOrd.id}/revert`, { method: 'POST', body: { rationale: 'Revert side.' } }), 'fix 1b: revert ordinary change')
  const n3 = rOrd.restored_fact_id
  ovr = getDb().prepare('select published_fact_id, new_fact_id, ended_at from fact_overrides where change_id = ?').get(cFh.id)
  check('fix 1b: link followed revert of ordinary change', [ovr.published_fact_id, ovr.new_fact_id, ovr.ended_at], [pWound.id, n3, null])

  // 1c: Misread correction of the PUBLISHED side
  const cMis = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pWound.id, proposed_statement: 'Mara suffered a scar along her forearm.', proposed_answer: 'forearm', rationale: 'Misread original.',
  } }), 'fix 1c: propose misread on published side')
  // Check Fix 4: QUOTE_NOT_IN_PUBLISHED avoids "verbatim"
  const badMis = await api(`/api/changes/${cMis.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'Wrong quote.', mode: 'misread', quote: 'No such sentence in published.',
  } })
  check('fix 4: QUOTE_NOT_IN_PUBLISHED avoids verbatim', [badMis.status, !String(badMis.data?.message ?? '').toLowerCase().includes('verbatim')], [422, true])
  const aMis = ok(await api(`/api/changes/${cMis.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'Verified misread.', mode: 'misread', quote: 'The doctor wrote that Mara suffered a scar along her forearm.',
  } }), 'fix 1c: apply misread on published side')
  const p2Id = aMis.new_fact_id
  ovr = getDb().prepare('select published_fact_id, new_fact_id, ended_at from fact_overrides where change_id = ?').get(cFh.id)
  check('fix 1c: link followed misread of published side', [ovr.published_fact_id, ovr.new_fact_id, ovr.ended_at], [p2Id, n3, null])

  // 1d: Revert of the misread correction moves published side back to the canon restored fact
  const rMis = ok(await api(`/api/changes/${cMis.id}/revert`, { method: 'POST', body: { rationale: 'Actually shoulder was right.' } }), 'fix 1d: revert misread')
  const p3Id = rMis.restored_fact_id
  ovr = getDb().prepare('select published_fact_id, new_fact_id, ended_at from fact_overrides where change_id = ?').get(cFh.id)
  check('fix 1d: link followed revert of misread', [ovr.published_fact_id, ovr.new_fact_id, ovr.ended_at], [p3Id, n3, null])

  // Scan: NO conflict for the linked pair (p3Id, n3), AND still finds conflict with a third fact (ankle at D10)
  const thirdWound = await addF({
    document_id: drfFixId, quote: 'Mara limped from an ankle wound on Day 10 at 10:00.',
    subject: 'Mara', predicate: 'wound_location_is', value: 'ankle', time_from: 'D10 10:00', precision: 'exact',
    statement: 'Mara had an ankle wound.',
  })
  ok(await api('/api/conflicts/scan', { method: 'POST' }), 'fix 1: scan conflicts')
  const confs = ok(await api('/api/conflicts'), 'fix 1: list conflicts')
  const hasPair = confs.some(c =>
    (c.left_fact_id === p3Id && c.right_fact_id === n3) || (c.left_fact_id === n3 && c.right_fact_id === p3Id))
  const hasThirdWithNew = confs.some(c =>
    (c.left_fact_id === n3 && c.right_fact_id === thirdWound.id) || (c.left_fact_id === thirdWound.id && c.right_fact_id === n3))
  check('fix 1: scan finds no conflict for linked pair and still finds conflict with third fact', [hasPair, hasThirdWithNew], [false, true])

  // Fix 11: the added fact was changed and that change reverted (a third version now): "from here on" can still be taken back.
  const pBell = await addF({ document_id: pubFixId, quote: 'The Saltbell rings only for its sworn keeper.', kind: 'rule', subject: 'Saltbell', predicate: 'rule', statement: 'The Saltbell obeys its keeper.' })
  const cBell = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: pBell.id, proposed_statement: 'The Saltbell obeys nobody.', rationale: 'Later.' } }), 'fix 11: propose')
  const aBell = ok(await api(`/api/changes/${cBell.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'From D5 on.', mode: 'from_here', start_time: 'D5' } }), 'fix 11: apply')
  const cBell2 = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: aBell.new_fact_id, proposed_statement: 'The Saltbell obeys nobody at all.', rationale: 'Wording.' } }), 'fix 11: change the added fact')
  ok(await api(`/api/changes/${cBell2.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply.' } }), 'fix 11: apply it')
  const rBell2 = ok(await api(`/api/changes/${cBell2.id}/revert`, { method: 'POST', body: { rationale: 'Back.' } }), 'fix 11: revert it')
  const rBell = await api(`/api/changes/${cBell.id}/revert`, { method: 'POST', body: { rationale: 'Take it back.' } })
  const canonBell = ok(await api('/api/facts?status=canon'), 'fix 11: canon').filter(f => f.id === pBell.id || f.id === rBell2.restored_fact_id).map(f => f.id)
  check('fix 11: from here on can be taken back after its fact got a newer version; only the published fact stays', [rBell.status, canonBell, getDb().prepare('select count(*) n from fact_overrides where change_id = ? and ended_at is null').get(cBell.id).n], [200, [pBell.id], 0])

  // 1e & Fix 9: Reverting a from_here change itself ends the link and hides the active summary on GET /api/changes
  const pRule = await addF({
    document_id: pubFixId, quote: 'The Saltbell rings only for its sworn keeper.',
    kind: 'rule', subject: 'Saltbell', predicate: 'rule', statement: 'The Saltbell rings only for its sworn keeper.',
  })
  const cFhEnd = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pRule.id, proposed_statement: 'The Saltbell rings for anyone.', rationale: 'Later rule.',
  } }), 'fix 1e: propose from_here to revert')
  ok(await api(`/api/changes/${cFhEnd.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D5 on.', mode: 'from_here', start_time: 'D5',
  } }), 'fix 1e: apply from_here to revert')
  const changesActive = ok(await api('/api/changes'), 'fix 9: changes while active')
  check('fix 9: active from_here change has override summary', !!changesActive.find(c => c.id === cFhEnd.id)?.override?.summary, true)
  ok(await api(`/api/changes/${cFhEnd.id}/revert`, { method: 'POST', body: { rationale: 'Take it back.' } }), 'fix 1e: revert from_here')
  const ovrEnded = getDb().prepare('select ended_at from fact_overrides where change_id = ?').get(cFhEnd.id)
  const changesReverted = ok(await api('/api/changes'), 'fix 9: changes after revert')
  check('fix 1e & 9: reverted from_here ends link and GET /api/changes returns override=null', [
    ovrEnded.ended_at != null,
    changesReverted.find(c => c.id === cFhEnd.id)?.override,
  ], [true, null])
}

// --- Fix 2: proposed_answer across all three modes, revert, kept/cleared when omitted, located_at relink, MCP, refusal without answer ---
{
  const pRuleNoAns = (ok(await api('/api/facts?status=canon'), 'canon for rule')).find(f => f.predicate === 'rule')
  // Fact without answer -> proposed_answer refused 400 (API + MCP)
  const badAnsApi = await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pRuleNoAns.id, proposed_statement: 'The Saltbell rings at dusk.', proposed_answer: 'dusk', rationale: 'No answer fact.',
  } })
  check('fix 2: proposed_answer on fact without answer -> 400', badAnsApi.status, 400)
  const badAnsMcp = await mcp2.call('ct_change', {
    action: 'propose', fact_id: pRuleNoAns.id, proposed_statement: 'The Saltbell rings at dusk.', proposed_answer: 'dusk', rationale: 'No answer fact.',
  })
  check('fix 2: MCP ct_change propose with proposed_answer on fact without answer refused', badAnsMcp.isError, true)

  // Ordinary unlocked mode: (a) answer given + revert, (b) omitted & still in statement -> kept, (c) omitted & gone (and non-whole-word "270") -> null + revert restores exact answer
  const fKip = await addF({
    document_id: drfFixId, quote: 'Kip is 27 years old.',
    subject: 'Kip', predicate: 'age_is', value: '27', time_from: 'D1', precision: 'exact', statement: 'Kip is 27.',
  })
  // MCP propose with proposed_answer
  const mcpProp = await mcp2.call('ct_change', {
    action: 'propose', fact_id: fKip.id, proposed_statement: 'Kip is 31.', proposed_answer: '31', rationale: 'MCP age update.',
  })
  check('fix 2: MCP ct_change propose accepts proposed_answer', [mcpProp.isError, !!mcpProp.data?.id], [false, true])
  const chgListMcp = ok(await api('/api/changes'), 'list changes for before/after answer')
  const mcpChgRow = chgListMcp.find(c => c.id === mcpProp.data.id)
  check('fix 2: GET /api/changes exposes before_answer and after_answer', [mcpChgRow.before_answer, mcpChgRow.after_answer, mcpChgRow.proposed_answer], ['27', '31', '31'])
  const appKip1 = ok(await api(`/api/changes/${mcpProp.data.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply 31.' } }), 'fix 2: apply ordinary with answer')
  const fKip31 = (ok(await api('/api/facts?status=canon'), 'canon kip 31')).find(f => f.id === appKip1.new_fact_id)
  check('fix 2: ordinary change sets new answer', fKip31.value, '31')
  const revKip1 = ok(await api(`/api/changes/${mcpProp.data.id}/revert`, { method: 'POST', body: { rationale: 'Back to 27.' } }), 'fix 2: revert ordinary')
  const fKipBack = (ok(await api('/api/facts?status=canon'), 'canon kip back')).find(f => f.id === revKip1.restored_fact_id)
  check('fix 2: revert restores exact original answer', fKipBack.value, '27')

  // Omitted & still in statement (whole words, folded) -> kept
  const fTarin = await addF({
    document_id: drfFixId, quote: 'Tarin carries a brass key in his coat.',
    subject: 'Tarin', predicate: 'item_is', value: 'brass key', statement: 'Tarin carries a brass key.',
  })
  const cKeep = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: fTarin.id, proposed_statement: 'Tarin always carries a *brass   key* in his belt.', rationale: 'Wording tweak.',
  } }), 'fix 2: propose omit answer kept')
  const aKeep = ok(await api(`/api/changes/${cKeep.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply.' } }), 'fix 2: apply omit answer kept')
  const fTarinKept = (ok(await api('/api/facts?status=canon'), 'canon tarin kept')).find(f => f.id === aKeep.new_fact_id)
  check('fix 2: omitted answer kept when whole words still in statement (folded)', fTarinKept.value, 'brass key')

  // Omitted & NOT whole words ("270" does NOT contain whole word "27") -> null, and revert restores exact "27"
  const cDrop = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: fKipBack.id, proposed_statement: 'Kip travelled 270 miles.', rationale: 'Different wording.',
  } }), 'fix 2: propose omit answer gone')
  const aDrop = ok(await api(`/api/changes/${cDrop.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply.' } }), 'fix 2: apply omit answer gone')
  const fKipDropped = (ok(await api('/api/facts?status=canon'), 'canon kip dropped')).find(f => f.id === aDrop.new_fact_id)
  check('fix 2: omitted answer becomes null when not whole words in new statement', fKipDropped.value, null)
  const revDrop = ok(await api(`/api/changes/${cDrop.id}/revert`, { method: 'POST', body: { rationale: 'Restore 27.' } }), 'fix 2: revert dropped answer')
  const fKipRestored = (ok(await api('/api/facts?status=canon'), 'canon kip restored')).find(f => f.id === revDrop.restored_fact_id)
  check('fix 2: revert restores original answer from restored fact even when applied had null', fKipRestored.value, '27')

  // The Changes form always sends the answer box: one left as it was is not a new answer. The old sentence said "27" and the new
  // one doesn't, so the old answer goes; an answer the old sentence never said ("yes" for "is alive") stays when it is sent.
  const applied = async (id, statement, answer, label) => {
    const c = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: id, proposed_statement: statement, proposed_answer: answer, rationale: label } }), label)
    const row = ok(await api('/api/changes'), 'changes').find(x => x.id === c.id)
    const a = ok(await api(`/api/changes/${c.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply.' } }), label)
    return [row.after_answer, ok(await api('/api/facts?status=canon'), label).find(f => f.id === a.new_fact_id).value]
  }
  check('fix 10: a new sentence without the old answer, box left at 27 -> no stale 27', await applied(fKipRestored.id, 'Kip is 40 years old.', '27', 'Box left alone'), [null, null])
  const fAlive = await addF({ document_id: drfFixId, quote: 'Tarin carries a brass key in his coat.', subject: 'Tarin', predicate: 'alive_is', value: 'yes', statement: 'Tarin is alive.' })
  check('fix 10: an answer the sentence never said stays when the box is left alone', await applied(fAlive.id, 'Tarin is still alive.', 'yes', 'Reword'), ['yes', 'yes'])

  // Published misread & from_here modes with proposed_answer + omitted answer
  const fThomas = await addF({
    document_id: pubFixId, quote: 'Thomas is 27 years old.',
    subject: 'Thomas', predicate: 'age_is', value: '27', time_from: 'D1', precision: 'exact', statement: 'Thomas is 27.',
  })
  const cMisAns = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: fThomas.id, proposed_statement: 'Thomas is 72.', proposed_answer: '72', rationale: 'Digits transposed.',
  } }), 'fix 2: propose misread with answer')
  const aMisAns = ok(await api(`/api/changes/${cMisAns.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'Verified sign.', mode: 'misread', quote: 'The sign read: Thomas is 72 years old.',
  } }), 'fix 2: apply misread with answer')
  const fThomas72 = (ok(await api('/api/facts?status=canon'), 'canon thomas 72')).find(f => f.id === aMisAns.new_fact_id)
  check('fix 2: misread updates value to proposed_answer', fThomas72.value, '72')

  const cFhAns = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: fThomas72.id, proposed_statement: 'Thomas is 73.', proposed_answer: '73', rationale: 'Birthday.',
  } }), 'fix 2: propose from_here with answer')
  const aFhAns = ok(await api(`/api/changes/${cFhAns.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D400 on.', mode: 'from_here', start_time: 'D400',
  } }), 'fix 2: apply from_here with answer')
  const fThomas73 = (ok(await api('/api/facts?status=canon'), 'canon thomas 73')).find(f => f.id === aFhAns.new_fact_id)
  check('fix 2: from_here sets value to proposed_answer', fThomas73.value, '73')

  // Revert misread restores exact original answer 27
  const revMisAns = ok(await api(`/api/changes/${cMisAns.id}/revert`, { method: 'POST', body: { rationale: 'Restore 27.' } }), 'fix 2: revert misread answer')
  const fThomasBack = (ok(await api('/api/facts?status=canon'), 'canon thomas back')).find(f => f.id === revMisAns.restored_fact_id)
  check('fix 2: misread revert restores exact original answer', fThomasBack.value, '27')

  // located_at: object changes & relinks fact_entities (both to new location and to null, and revert restores link)
  const entSalt = ok(await api('/api/entities', { method: 'POST', body: { name: 'Saltgate', kind: 'location' } }), 'create Saltgate entity')
  const entHarb = ok(await api('/api/entities', { method: 'POST', body: { name: 'Harbor', kind: 'location' } }), 'create Harbor entity')
  const fSera = await addF({
    document_id: drfFixId, quote: 'Sera is stationed at the Saltgate on Day 1 at 10:00.',
    kind: 'event', subject: 'Sera', predicate: 'located_at', object: 'Saltgate',
    time_from: 'D1 10:00', precision: 'exact', statement: 'Sera is at the Saltgate.',
  })
  const cLoc = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: fSera.id, proposed_statement: 'Sera is at the Harbor.', proposed_answer: 'Harbor', rationale: 'Moved post.',
  } }), 'fix 2: propose located_at change')
  const aLoc = ok(await api(`/api/changes/${cLoc.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply move.' } }), 'fix 2: apply located_at change')
  const fSeraHarb = (ok(await api('/api/facts?status=canon'), 'canon sera harbor')).find(f => f.id === aLoc.new_fact_id)
  const locLinksAfter = getDb().prepare(`select entity_id, role from fact_entities where fact_id = ? and role = 'object'`).all(aLoc.new_fact_id)
  check('fix 2: located_at change updates object and relinks fact_entities', [
    fSeraHarb.object,
    locLinksAfter.map(r => r.entity_id),
  ], ['Harbor', [entHarb.id]])
  const revLoc = ok(await api(`/api/changes/${cLoc.id}/revert`, { method: 'POST', body: { rationale: 'Back to Saltgate.' } }), 'fix 2: revert located_at')
  const fSeraBack = (ok(await api('/api/facts?status=canon'), 'canon sera back')).find(f => f.id === revLoc.restored_fact_id)
  const locLinksRev = getDb().prepare(`select entity_id, role from fact_entities where fact_id = ? and role = 'object'`).all(revLoc.restored_fact_id)
  check('fix 2: located_at revert restores object and relinks fact_entities', [
    fSeraBack.object,
    locLinksRev.map(r => r.entity_id),
  ], ['Saltgate', [entSalt.id]])
  // located_at without proposed_answer when location gone from statement -> object null and object link removed
  const cLocDrop = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: fSeraBack.id, proposed_statement: 'Sera is out at sea.', rationale: 'No named place.',
  } }), 'fix 2: propose located_at drop')
  const aLocDrop = ok(await api(`/api/changes/${cLocDrop.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply.' } }), 'fix 2: apply located_at drop')
  const fSeraSea = (ok(await api('/api/facts?status=canon'), 'canon sera sea')).find(f => f.id === aLocDrop.new_fact_id)
  const locLinksDrop = getDb().prepare(`select entity_id, role from fact_entities where fact_id = ? and role = 'object'`).all(aLocDrop.new_fact_id)
  check('fix 2: located_at omitted & gone sets object null and drops object link', [fSeraSea.object, locLinksDrop.length], [null, 0])
}

// --- Fix 3: branch with its own gregorian calendar through the Changes page's own request shape ---
{
  const fOdoBranch = await addF({
    document_id: pubFixId, quote: 'Odo guards the Saltgate on Day 1 at 10:00.',
    kind: 'event', subject: 'Odo', predicate: 'located_at', object: 'Saltgate',
    time_from: 'D1 10:00', precision: 'exact', statement: 'Odo guards the Saltgate.',
  })
  const tlGreg = ok(await api('/api/timelines', { method: 'POST', body: { name: 'Gregorian Arc', branch_point: 'D1' } }), 'fix 3: create gregorian branch')
  const tlList = ok(await api('/api/timelines'), 'fix 3: list timelines')
  const tGreg = (tlList.timelines ?? tlList).find(t => t.id === tlGreg.id)
  ok(await api(`/api/timelines/${tlGreg.id}/calendar`, {
    method: 'PUT', body: { calendar: { kind: 'gregorian', start: '2030-01-01' }, calendar_version: tGreg.calendar_version },
  }), 'fix 3: set gregorian calendar on branch')
  ok(await api(`/api/facts/${fOdoBranch.id}/timeline`, { method: 'POST', body: { timeline_id: tlGreg.id, confirm_published: 1 } }), 'fix 3: move fact to branch')
  const cGreg = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: fOdoBranch.id, proposed_statement: 'Odo guards the Harbor.', proposed_answer: 'Harbor', rationale: 'Branch move.',
  } }), 'fix 3: propose change on branch fact')
  const chgsGreg = ok(await api('/api/changes'), 'fix 3: GET /api/changes')
  const cGregRow = chgsGreg.find(c => c.id === cGreg.id)
  check('fix 3: GET /api/changes returns target_timeline_id of branch', cGregRow.target_timeline_id, tlGreg.id)
  const me = ok(await api('/api/me'), 'fix 3: GET /api/me')
  const branchCalVer = me.current?.project?.timeline_calendars?.[tlGreg.id]?.calendar_version
  check('fix 3: /api/me exposes branch calendar_version', !!branchCalVer, true)
  // Exact page request shape: start_time parsed in branch calendar + branch calendar_version + timeline_id
  const appGreg = ok(await api(`/api/changes/${cGreg.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From 15 March 2030 on.', mode: 'from_here',
    start_time: '15 March 2030 10:00', calendar_version: branchCalVer, timeline_id: tlGreg.id,
  } }), 'fix 3: apply from_here with branch calendar_version and date')
  check('fix 3: from_here succeeds on gregorian branch', [appGreg.status, appGreg.mode], ['applied', 'from_here'])
}

// --- Fix 6 & Fix 7: story-time start governs ATTRIBUTE_MISMATCH (clock & day-only, before/at/after/untimed, timed pub stays, located_at keeps moment) + prior_source standing & factLines ---
{
  // Clock start: D5 10:00
  const pAria = await addF({
    document_id: pubFixId, quote: 'Aria has black hair.',
    subject: 'Aria', predicate: 'hair_colour_is', value: 'black', statement: 'Aria has black hair.',
  })
  const cAria = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pAria.id, proposed_statement: 'Aria has silver hair.', proposed_answer: 'silver', rationale: 'Magic curse.',
  } }), 'fix 6: propose Aria clock from_here')
  const aAria = ok(await api(`/api/changes/${cAria.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D5 10:00.', mode: 'from_here', start_time: 'D5 10:00',
  } }), 'fix 6: apply Aria clock from_here')
  const nAriaId = aAria.new_fact_id

  const tAriaBefore = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: drfFixId, quote: 'Aria had red hair on Day 5 at 09:59.',
    kind: 'character', subject: 'Aria', predicate: 'hair_colour_is', value: 'red',
    time_from: 'D5 09:59', precision: 'exact', statement: 'Aria had red hair.',
    acknowledge_published: [pAria.id],
  } }), 'fix 6: Aria before clock start')
  const tAriaAt = await addF({
    document_id: drfFixId, quote: 'Aria had green hair on Day 5 at 10:00.',
    subject: 'Aria', predicate: 'hair_colour_is', value: 'green',
    time_from: 'D5 10:00', precision: 'exact', statement: 'Aria had green hair.',
  })
  const tAriaAfter = await addF({
    document_id: drfFixId, quote: 'Aria had blue hair on Day 10 at 12:00.',
    subject: 'Aria', predicate: 'hair_colour_is', value: 'blue',
    time_from: 'D10 12:00', precision: 'exact', statement: 'Aria had blue hair.',
  })
  const tAriaUntimed = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: drfFixId, quote: 'Aria has purple hair.',
    kind: 'character', subject: 'Aria', predicate: 'hair_colour_is', value: 'purple', statement: 'Aria has purple hair.',
    acknowledge_published: [pAria.id],
  } }), 'fix 6: Aria untimed third fact')

  // Day-only start: D5
  const pBram = await addF({
    document_id: pubFixId, quote: 'Bram wears a grey cloak.',
    subject: 'Bram', predicate: 'cloak_colour_is', value: 'grey', statement: 'Bram wears a grey cloak.',
  })
  const cBram = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pBram.id, proposed_statement: 'Bram wears a white cloak.', proposed_answer: 'white', rationale: 'Winter cloak.',
  } }), 'fix 6: propose Bram day-only from_here')
  const aBram = ok(await api(`/api/changes/${cBram.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D5.', mode: 'from_here', start_time: 'D5',
  } }), 'fix 6: apply Bram day-only from_here')
  const nBramId = aBram.new_fact_id

  const tBramBefore = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: drfFixId, quote: 'Bram wore a red cloak on Day 4.',
    kind: 'character', subject: 'Bram', predicate: 'cloak_colour_is', value: 'red',
    time_from: 'D4', precision: 'exact', statement: 'Bram wore a red cloak.',
    acknowledge_published: [pBram.id],
  } }), 'fix 6: Bram before day start')
  const tBramOn = await addF({
    document_id: drfFixId, quote: 'Bram wore a green cloak on Day 5 at 00:00.',
    subject: 'Bram', predicate: 'cloak_colour_is', value: 'green',
    time_from: 'D5 00:00', precision: 'exact', statement: 'Bram wore a green cloak.',
  })
  const tBramAfter = await addF({
    document_id: drfFixId, quote: 'Bram wore a blue cloak on Day 10.',
    subject: 'Bram', predicate: 'cloak_colour_is', value: 'blue',
    time_from: 'D10', precision: 'exact', statement: 'Bram wore a blue cloak.',
  })
  const tBramUntimed = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: drfFixId, quote: 'Bram wears a purple cloak.',
    kind: 'character', subject: 'Bram', predicate: 'cloak_colour_is', value: 'purple', statement: 'Bram wears a purple cloak.',
    acknowledge_published: [pBram.id],
  } }), 'fix 6: Bram untimed third fact')

  // Timed published fact keeps its own time (D1 08:00), does not extend to D3 12:00
  const pCorin = await addF({
    document_id: pubFixId, quote: 'Corin wore a brown coat on Day 1 at 08:00.',
    subject: 'Corin', predicate: 'coat_colour_is', value: 'brown',
    time_from: 'D1 08:00', precision: 'exact', statement: 'Corin wore a brown coat.',
  })
  const cCorin = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pCorin.id, proposed_statement: 'Corin wears a black coat.', proposed_answer: 'black', rationale: 'Mourning.',
  } }), 'fix 6: propose Corin from_here')
  const aCorin = ok(await api(`/api/changes/${cCorin.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D5 10:00.', mode: 'from_here', start_time: 'D5 10:00',
  } }), 'fix 6: apply Corin from_here')
  const nCorinId = aCorin.new_fact_id
  const tCorinMid = await addF({
    document_id: drfFixId, quote: 'Corin wore a red coat on Day 3 at 12:00.',
    subject: 'Corin', predicate: 'coat_colour_is', value: 'red',
    time_from: 'D3 12:00', precision: 'exact', statement: 'Corin wore a red coat.',
  })

  // Non-attribute rule (located_at) keeps stored moment (D5 10:00 does NOT clash with D10 10:00)
  const pDax = await addF({
    document_id: pubFixId, quote: 'Dax stood at the Tower on Day 1 at 10:00.',
    kind: 'event', subject: 'Dax', predicate: 'located_at', object: 'Tower',
    time_from: 'D1 10:00', precision: 'exact', statement: 'Dax is at the Tower.',
  })
  const cDax = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pDax.id, proposed_statement: 'Dax is at the Harbor.', proposed_answer: 'Harbor', rationale: 'Moved.',
  } }), 'fix 6: propose Dax located_at from_here')
  const aDax = ok(await api(`/api/changes/${cDax.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D5 10:00.', mode: 'from_here', start_time: 'D5 10:00',
  } }), 'fix 6: apply Dax located_at from_here')
  const nDaxId = aDax.new_fact_id
  const tDaxAfter = await addF({
    document_id: drfFixId, quote: 'Dax stood at the Market on Day 10 at 10:00.',
    kind: 'event', subject: 'Dax', predicate: 'located_at', object: 'Market',
    time_from: 'D10 10:00', precision: 'exact', statement: 'Dax is at the Market.',
  })

  // Fix 12: a published fact timed after the start keeps its own time: it still clashes with a third fact then.
  const pEdda = await addF({ document_id: pubFixId, quote: 'The Saltbell rings only for its sworn keeper.', subject: 'Edda', predicate: 'eye_colour_is', value: 'blue', statement: 'Edda has blue eyes.', time_from: 'D10 09:00' })
  const cEdda = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: pEdda.id, proposed_statement: 'Edda has green eyes.', proposed_answer: 'green', rationale: 'Later.' } }), 'fix 12: propose')
  ok(await api(`/api/changes/${cEdda.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'From D5.', mode: 'from_here', start_time: 'D5 10:00' } }), 'fix 12: apply')
  const tEdda = await api('/api/facts', { method: 'POST', body: { to: 'canon', kind: 'character', document_id: drfFixId, quote: 'Tarin carries a brass key in his coat.', subject: 'Edda', predicate: 'eye_colour_is', value: 'green', statement: 'Edda looks up with green eyes.', time_from: 'D10 09:00' } })
  check('fix 12: a clash with the published fact at its own later time is warned about', tEdda.status, 409)

  ok(await api('/api/conflicts/scan', { method: 'POST' }), 'fix 6: scan conflicts')
  const allConfs = ok(await api('/api/conflicts'), 'fix 6: list conflicts')
  const hasConf = (x, y, rule = 'ATTRIBUTE_MISMATCH') => allConfs.some(c =>
    c.rule === rule && ((c.left_fact_id === x && c.right_fact_id === y) || (c.left_fact_id === y && c.right_fact_id === x)))

  // Clock start assertions
  check('fix 6 (clock D5 10:00): before (D5 09:59) clashes with published, not new', [hasConf(pAria.id, tAriaBefore.id), hasConf(nAriaId, tAriaBefore.id)], [true, false])
  check('fix 6 (clock D5 10:00): at start (D5 10:00) clashes with new, not published', [hasConf(pAria.id, tAriaAt.id), hasConf(nAriaId, tAriaAt.id)], [false, true])
  check('fix 6 (clock D5 10:00): after (D10 12:00) clashes with new, not published', [hasConf(pAria.id, tAriaAfter.id), hasConf(nAriaId, tAriaAfter.id)], [false, true])
  check('fix 6 (clock D5 10:00): untimed meets both published and new', [hasConf(pAria.id, tAriaUntimed.id), hasConf(nAriaId, tAriaUntimed.id)], [true, true])

  // Day-only start assertions
  check('fix 6 (day-only D5): before (D4) clashes with published, not new', [hasConf(pBram.id, tBramBefore.id), hasConf(nBramId, tBramBefore.id)], [true, false])
  check('fix 6 (day-only D5): start of day (D5 00:00) clashes with new, not published', [hasConf(pBram.id, tBramOn.id), hasConf(nBramId, tBramOn.id)], [false, true])
  check('fix 6 (day-only D5): after (D10) clashes with new, not published', [hasConf(pBram.id, tBramAfter.id), hasConf(nBramId, tBramAfter.id)], [false, true])
  check('fix 6 (day-only D5): untimed meets both published and new', [hasConf(pBram.id, tBramUntimed.id), hasConf(nBramId, tBramUntimed.id)], [true, true])

  // Timed published fact keeps its own time
  check('fix 6 (timed published D1 08:00): mid (D3 12:00) clashes with neither', [hasConf(pCorin.id, tCorinMid.id), hasConf(nCorinId, tCorinMid.id)], [false, false])

  // located_at keeps stored moment
  check('fix 6 (located_at): D5 10:00 does not overlap D10 10:00', hasConf(nDaxId, tDaxAfter.id, 'EXACT_TIME_LOCATION_OVERLAP'), false)

  // Fix 7a: prior_source-only fact (nAriaId) has NO standing in conflictPrecedence (not published, never stands)
  const ariaNewConf = allConfs.find(c =>
    (c.left_fact_id === nAriaId && c.right_fact_id === tAriaAfter.id) || (c.left_fact_id === tAriaAfter.id && c.right_fact_id === nAriaId))
  const newIsLeft = ariaNewConf.left_fact_id === nAriaId
  check('fix 7a: prior_source-only fact is not published and never stands', [
    newIsLeft ? ariaNewConf.precedence.left_published : ariaNewConf.precedence.right_published,
    ariaNewConf.precedence.stands === (newIsLeft ? 'left' : 'right'),
  ], [false, false])

  // Fix 7b: factLines writes `quote:` for supporting citation and `earlier wording:` (never `quote:`) for prior_source-only fact
  const qaAria = ok(await api('/api/qa', { method: 'POST', body: { question: 'What colour is Aria hair?' } }), 'fix 7b: ask Aria hair')
  const mcAria = getDb().prepare(`select input from model_calls where project_id = ? and target_id = ? order by rowid desc limit 1`).get(p2, qaAria.trace_id)
  const blocks = String(mcAria?.input ?? '').split(/\n(?=\[fact_)/)
  const pubBlock = blocks.find(b => b.includes(`[${pAria.id}]`)) ?? ''
  const newBlock = blocks.find(b => b.includes(`[${nAriaId}]`)) ?? ''
  check('fix 7b: supporting fact uses quote: and prior_source-only fact uses earlier wording: (never quote:)', [
    pubBlock.includes('\n  quote: "'),
    !pubBlock.includes('\n  earlier wording: "'),
    newBlock.includes('\n  earlier wording: "'),
    !newBlock.includes('\n  quote: "'),
  ], [true, true, true, true])
}

// --- Fix 8: Accepting a change contradicting a DIFFERENT published fact -> 409 CONTRADICTS_PUBLISHED + confirm opens conflict; revert not asked ---
{
  // Two published facts about Nora (untimed green, and D10 blue) + Lira (D2 40 published, D2 45 published, D2 30 draft)
  const pNora1 = await addF({
    document_id: pubFixId, quote: 'Nora has green eyes.',
    subject: 'Nora', predicate: 'eye_colour_is', value: 'green', statement: 'Nora has green eyes.',
  })
  const pNora2 = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: pubFixId, quote: 'Nora had blue eyes on Day 10 at 10:00.',
    kind: 'character', subject: 'Nora', predicate: 'eye_colour_is', value: 'blue',
    time_from: 'D10 10:00', precision: 'exact', statement: 'Nora had blue eyes.',
    acknowledge_published: [pNora1.id],
  } }), 'fix 8: second published fact Nora D10')

  // 8a: from_here on pNora1 starting D5 with value 'amber' contradicts pNora2 (D10 blue), NOT pNora1
  const cNoraFh = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pNora1.id, proposed_statement: 'Nora has amber eyes.', proposed_answer: 'amber', rationale: 'Spell.',
  } }), 'fix 8a: propose from_here contradicting different published fact')
  const before8a = snap(p2)
  const ref8a = await api(`/api/changes/${cNoraFh.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D5.', mode: 'from_here', start_time: 'D5 10:00',
  } })
  check('fix 8a: from_here contradicting different published fact -> 409 CONTRADICTS_PUBLISHED naming only pNora2', [
    ref8a.status,
    ref8a.data?.statusMessage ?? ref8a.data?.data?.code,
    (ref8a.data?.data?.contradictions ?? []).map(h => h.published_fact_id),
  ], [409, 'CONTRADICTS_PUBLISHED', [pNora2.id]])
  assertUnchanged('fix 8a refusal', before8a, p2)
  const ok8a = ok(await api(`/api/changes/${cNoraFh.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'From D5.', mode: 'from_here', start_time: 'D5 10:00', acknowledge_published: [pNora2.id],
  } }), 'fix 8a: confirm with acknowledge_published')
  const confs8a = ok(await api('/api/conflicts'), 'fix 8a: conflicts after confirm')
  check('fix 8a: conflict with pNora2 opened at once', confs8a.some(c =>
    c.status === 'open' && ((c.left_fact_id === ok8a.new_fact_id && c.right_fact_id === pNora2.id) || (c.left_fact_id === pNora2.id && c.right_fact_id === ok8a.new_fact_id))), true)

  // 8b: misread on pLira1 (40 on D2) to 45 contradicts pLira2 (45? Wait: make pLira2 = 45, misread pLira1 to 42 -> contradicts pLira2!)
  const pLira1 = await addF({
    document_id: pubFixId, quote: 'Lira is 40 years old on Day 2.',
    subject: 'Lira', predicate: 'age_is', value: '40', time_from: 'D2', precision: 'exact', statement: 'Lira is 40.',
  })
  const pLira2 = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: pubFixId, quote: 'Lira is 45 years old on Day 2.',
    kind: 'character', subject: 'Lira', predicate: 'age_is', value: '45', time_from: 'D2', precision: 'exact', statement: 'Lira is 45.',
    acknowledge_published: [pLira1.id],
  } }), 'fix 8b: second published Lira')
  const cLiraMis = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: pLira1.id, proposed_statement: 'Lira is 42.', proposed_answer: '42', rationale: 'Misread.',
  } }), 'fix 8b: propose misread')
  const before8b = snap(p2)
  const ref8b = await api(`/api/changes/${cLiraMis.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'Fix reading.', mode: 'misread', quote: 'Lira is 40 years old on Day 2.',
  } })
  check('fix 8b: misread contradicting different published fact -> 409 CONTRADICTS_PUBLISHED naming only pLira2', [
    ref8b.status,
    ref8b.data?.statusMessage ?? ref8b.data?.data?.code,
    (ref8b.data?.data?.contradictions ?? []).map(h => h.published_fact_id),
  ], [409, 'CONTRADICTS_PUBLISHED', [pLira2.id]])
  assertUnchanged('fix 8b refusal', before8b, p2)
  const ok8b = ok(await api(`/api/changes/${cLiraMis.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'Fix reading.', mode: 'misread', quote: 'Lira is 40 years old on Day 2.', acknowledge_published: [pLira2.id],
  } }), 'fix 8b: confirm misread with ack')
  const confs8b = ok(await api('/api/conflicts'), 'fix 8b: conflicts after misread confirm')
  check('fix 8b: misread conflict with pLira2 opened at once', confs8b.some(c =>
    c.status === 'open' && ((c.left_fact_id === ok8b.new_fact_id && c.right_fact_id === pLira2.id) || (c.left_fact_id === pLira2.id && c.right_fact_id === ok8b.new_fact_id))), true)

  // 8c: ordinary unlocked change contradicting published fact -> 409 then confirm opens conflict; revert NOT asked!
  const fLiraDrf = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: drfFixId, quote: 'Lira is 30 years old on Day 2.',
    kind: 'character', subject: 'Lira', predicate: 'age_is', value: '30', time_from: 'D2', precision: 'exact', statement: 'Lira is 30.',
    acknowledge_published: [ok8b.new_fact_id, pLira2.id],
  } }), 'fix 8c: draft Lira fact')
  const cLiraOrd = ok(await api('/api/changes', { method: 'POST', body: {
    target_fact_id: fLiraDrf.id, proposed_statement: 'Lira is 35.', proposed_answer: '35', rationale: 'Draft revision.',
  } }), 'fix 8c: propose ordinary change contradicting published')
  const before8c = snap(p2)
  const ref8c = await api(`/api/changes/${cLiraOrd.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply.' } })
  check('fix 8c: ordinary change contradicting published -> 409 CONTRADICTS_PUBLISHED', [
    ref8c.status,
    ref8c.data?.statusMessage ?? ref8c.data?.data?.code,
    (ref8c.data?.data?.contradictions ?? []).map(h => h.published_fact_id).sort(),
  ], [409, 'CONTRADICTS_PUBLISHED', [ok8b.new_fact_id, pLira2.id].sort()])
  assertUnchanged('fix 8c refusal', before8c, p2)
  const ok8c = ok(await api(`/api/changes/${cLiraOrd.id}/decision`, { method: 'POST', body: {
    decision: 'accept', rationale: 'Apply.', acknowledge_published: [ok8b.new_fact_id, pLira2.id],
  } }), 'fix 8c: confirm ordinary change with ack')
  const confs8c = ok(await api('/api/conflicts'), 'fix 8c: conflicts after ordinary confirm')
  check('fix 8c: ordinary change conflict opened at once', confs8c.some(c =>
    c.status === 'open' && ((c.left_fact_id === ok8c.new_fact_id && c.right_fact_id === pLira2.id) || (c.left_fact_id === pLira2.id && c.right_fact_id === ok8c.new_fact_id))), true)

  // Revert is NOT asked for acknowledge_published even though restored answer (30) clashes with published facts!
  const rev8c = ok(await api(`/api/changes/${cLiraOrd.id}/revert`, { method: 'POST', body: { rationale: 'Revert draft change.' } }), 'fix 8c: revert without ack')
  check('fix 8c: revert is not asked for acknowledge_published', rev8c.status, 'reverted')
}

// ============================================================================================================================
// 7. CHANGED BEFORE PUBLISHING: an accepted fact whose citations of the text are all earlier wording isn't locked by publishing.
//    It is counted before the click, listed on the document until a person gives the sentence that states it (then locked) or
//    says the text doesn't (left out for that version, asked again by the next).
// ============================================================================================================================
{
  const p3 = await createProject(api, `Changed Before Publishing ${run}`)
  const tok3 = ok(await api('/api/agent-tokens', { method: 'POST', body: { name: `AgentGap ${run}`, level: 'full' } }), '7: full token')
  const mcp3 = await mcpClient(tok3.secret)
  const code = r => r.data?.statusMessage ?? r.data?.data?.code
  const TEXT = [
    '# Tide', '', 'Sora lives in the northern tower.', '', 'By winter Sora had moved to the southern tower.', '',
    'Kael sails north in autumn.', '', 'Nira keeps the harbour ledger.', '', 'The gull bell rings twice at dawn.', '', 'Oren is the ferryman.',
  ]
  const save = async (name, lines, state) => {
    const f = { ...(state && { type: 'works', work_state: state }) }
    return ok(await api('/api/documents', { method: 'POST', form: form([[name, lines.join('\n')]], f) }), `7: import ${name}`).results[0].document_id
  }
  const setState = (ids, work_state, extra = {}) => api('/api/library/type', { method: 'POST', body: { document_ids: ids, type: 'works', work_state, ...extra } })
  const unpublish = async id => ok(await setState([id], 'draft', { unpublish: true, reason: 'Second edition.' }), '7: unpublish')
  const change = async (id, statement) => {
    const c = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: id, proposed_statement: statement, rationale: 'Edit.' } }), `7: propose ${statement}`)
    return { c, r: await api(`/api/changes/${c.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply.' } }) }
  }
  const author = async (document_id, quote, subject, extra = {}) => ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id, quote, kind: 'character', subject, predicate: 'states', statement: quote, ...extra } }), `7: author ${quote}`).id
  const listed = async (id, as = api) => ok(await as(`/api/documents/${id}`), '7: document').unquoted
  const send = (id, body, as = api) => as(`/api/documents/${id}/published-quote`, { method: 'POST', body })
  const fact = async id => ok(await api('/api/facts?status=canon'), '7: canon').find(f => f.id === id)

  const tide = await save('01-tide.md', TEXT, 'draft')
  const sora0 = await author(tide, 'Sora lives in the northern tower.', 'Sora')
  const kael0 = await author(tide, 'Kael sails north in autumn.', 'Kael')
  const nira0 = await author(tide, 'Nira keeps the harbour ledger.', 'Nira')
  const bell = await author(tide, 'The gull bell rings twice at dawn.', 'Gull bell')
  const oren0 = await author(tide, 'Oren is the ferryman.', 'Oren')
  const sora = (await change(sora0, 'Sora lives in the southern tower.')).r.data.new_fact_id
  const kael = (await change(kael0, 'Kael sails south in autumn.')).r.data.new_fact_id
  const nira = (await change(nira0, 'Nira keeps the harbour ledger and its key.')).r.data.new_fact_id
  const oren = (await change(oren0, 'Oren the ferryman.')).r.data.new_fact_id

  // Before the click: the preview counts them, a draft lists nothing, and publishing goes through.
  const preview = ok(await setState([tide], 'published', { preview: true }), '7: preview')
  check('7: publish preview counts the facts changed before publishing', preview.unquoted_facts, 4)
  check('7: no other state counts them', ok(await setState([tide], 'finished', { preview: true }), '7: preview finished').unquoted_facts, 0)
  check('7: a draft lists none', await listed(tide), [])
  check('7: a quote for a draft is refused', [(await send(tide, { fact_id: sora, quote: 'By winter Sora had moved to the southern tower.' })).status], [409])
  ok(await setState([tide], 'published'), '7: publishing is never blocked')
  check('7: after publishing the document lists exactly those facts', await listed(tide), [sora, kael, nira, oren])
  check('7: they are not locked, the unchanged one is', [(await fact(sora)).locked, (await fact(bell)).locked], [false, true])

  // Refusals change nothing: a wrong quote, no quote, a fact not on the list, a viewer, an agent, another project.
  const before = snap(p3)
  const wrong = await send(tide, { fact_id: sora, quote: 'Sora lives in the southern tower.' })
  check('7: words the text does not hold -> 422 QUOTE_NOT_IN_PUBLISHED', [wrong.status, code(wrong), /not found word for word in the latest version of “/.test(wrong.data?.message)], [422, 'QUOTE_NOT_IN_PUBLISHED', true])
  const none = await send(tide, { fact_id: sora, quote: '  ' })
  check('7: no quote -> 422 QUOTE_NOT_IN_PUBLISHED', [none.status, code(none)], [422, 'QUOTE_NOT_IN_PUBLISHED'])
  check('7: a fact that needs no quote -> 409', (await send(tide, { fact_id: bell, quote: 'The gull bell rings twice at dawn.' })).status, 409)
  const v = client()
  ok(await v('/api/auth/signup', { method: 'POST', body: { name: 'Reader', email: `reader-${run}@published-lock-probe.test`, password: 'correct horse battery staple' } }), '7: viewer signs up')
  const link = ok(await api('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), '7: viewer invite')
  ok(await v(`/api/invites/${link.token}/accept`, { method: 'POST' }), '7: viewer joins')
  ok(await v(`/api/projects/${p3}/switch`, { method: 'POST' }), '7: viewer opens the project')
  check('7: a viewer sees the list', await listed(tide, v), [sora, kael, nira, oren])
  const byViewer = [await send(tide, { fact_id: sora, quote: 'By winter Sora had moved to the southern tower.' }, v), await send(tide, { fact_id: kael, absent: true }, v)]
  check('7: a viewer is refused both answers', byViewer.map(r => r.status), [403, 403])
  for (const action of ['published_quote', 'not_in_published']) {
    const r = await mcp3.call('ct_document', { action, document: tide, fact_id: sora, quote: 'By winter Sora had moved to the southern tower.' })
    check(`7: an agent asking for ${action} is FORBIDDEN`, [r.isError, r.data?.error?.code], [true, 'FORBIDDEN'])
  }
  const bearer = await fetch(`${base}/api/documents/${tide}/published-quote`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok3.secret}` }, body: JSON.stringify({ fact_id: kael, absent: true }) })
  check('7: an agent token on the route itself is refused', bearer.status, 401)
  const outsider = client()
  ok(await outsider('/api/auth/signup', { method: 'POST', body: { name: 'Outsider', email: `outsider-${run}@published-lock-probe.test`, password: 'correct horse battery staple' } }), '7: outsider signs up')
  const outStudio = ok(await outsider('/api/studios', { method: 'POST', body: { name: `Out ${run}` } }), '7: outsider studio').id
  const outProject = ok(await outsider('/api/projects', { method: 'POST', body: { studio_id: outStudio, name: 'Out', medium: 'prose' } }), '7: outsider project').id
  ok(await outsider(`/api/projects/${outProject}/switch`, { method: 'POST' }), '7: outsider opens theirs')
  check('7: another project -> 404', (await send(tide, { fact_id: sora, quote: 'By winter Sora had moved to the southern tower.' }, outsider)).status, 404)
  assertUnchanged('7: every refusal', before, p3)

  // The sentence from the published text locks the fact: an ordinary change is refused from then on.
  const saved = ok(await send(tide, { fact_id: sora, quote: '**By winter** Sora had moved to the southern tower' }), '7: save the quote')
  check('7: the text\'s own characters are stored', saved.quote, 'By winter Sora had moved to the southern tower')
  const soraNow = await fact(sora)
  check('7: a verified citation that states it, the earlier wording kept beside it', soraNow.evidence.map(e => [e.verified, e.support === 'prior_source', e.document_id]), [[1, true, tide], [1, false, tide]])
  check('7: the fact is locked and off the list', [soraNow.locked, await listed(tide)], [true, [kael, nira, oren]])
  const refused = await change(sora, 'Sora lives by the sea.')
  check('7: an ordinary change is now refused PUBLISHED_LOCKED', [refused.r.status, code(refused.r)], [409, 'PUBLISHED_LOCKED'])
  const log = t => getDb().prepare('select actor, target_id, detail from audit_events where project_id = ? and event_type = ? order by rowid').all(p3, t).map(r => ({ ...r, detail: JSON.parse(r.detail) }))
  const me = ok(await api('/api/me'), '7: me').user.id
  check('7: audited with who and which quote', log('citation.published_added').map(a => [a.actor, a.target_id, a.detail.quote, a.detail.document_id]), [[me, sora, saved.quote, tide]])
  // The words of the earlier quote can state the new wording too: that citation now supports the fact, never a second row.
  ok(await send(tide, { fact_id: oren, quote: 'Oren is the ferryman.' }), '7: the earlier quote itself states it')
  check('7: the same words: one citation, now supporting', [(await fact(oren)).evidence.map(e => [e.quote, e.support === 'prior_source']), (await fact(oren)).locked], [[['Oren is the ferryman.', false]], true])

  // "The text doesn't say this": left as it is, off the list for this version, also after unpublishing and publishing again.
  ok(await send(tide, { fact_id: kael, absent: true }), '7: the text does not say this')
  check('7: off the list, still canon and not locked', [await listed(tide), (await fact(kael)).statement, (await fact(kael)).locked], [[nira], 'Kael sails south in autumn.', false])
  check('7: that answer is audited', log('citation.published_absent').map(a => [a.actor, a.target_id, a.detail.version]), [[me, kael, 1]])
  await unpublish(tide)
  check('7: unpublished: nothing listed, the quoted fact unlocked', [await listed(tide), (await fact(sora)).locked], [[], false])
  check('7: the preview of publishing it again counts what is left', ok(await setState([tide], 'published', { preview: true }), '7: preview again').unquoted_facts, 1)
  ok(await setState([tide], 'published'), '7: publish again')
  check('7: published again: the same list, the quoted fact locked again', [await listed(tide), (await fact(sora)).locked], [[nira], true])

  // A new version asks again about what the text didn't say; quoted facts stay locked on it.
  const tide2 = await save('01-tide.md', [...TEXT, '', 'Kael sails south in autumn.'])
  check('7: a new version asks again', await listed(tide2), [kael, nira])
  check('7: quoted facts are still locked on the new version', [(await fact(sora)).locked, (await fact(oren)).locked, (await fact(oren)).evidence.map(e => e.support === 'prior_source')], [true, true, [false]])
  check('7: "does not say this" from a page on the older version -> 409', (await send(tide, { fact_id: kael, absent: true })).status, 409)
  ok(await send(tide2, { fact_id: kael, quote: 'Kael sails south in autumn.' }), '7: the new version states it')
  check('7: locked by the new version', [(await fact(kael)).locked, await listed(tide2)], [true, [nira]])

  // A fact cited in two published books: listed on both while neither states it, on neither once one does.
  const isle = await save('02-isle.md', ['# Isle', '', 'Nira keeps the ledger of the harbour and its key.'], 'draft')
  {
    const w = new DatabaseSync(dbPath, { timeout: 5000 }) // no route cites one accepted fact in two documents
    const pas = w.prepare(`select id, text from passages where document_id = ? and text like 'Nira%'`).get(isle)
    w.prepare(`insert into evidence (id, fact_id, document_id, passage_id, quote, verified, support, project_id) values (?, ?, ?, ?, ?, 1, 'prior_source', ?)`).run(`ev_${run.padStart(16, '0').slice(-16)}`, nira, isle, pas.id, pas.text, p3)
    w.close()
  }
  check('7: the second book is not published yet: listed on the first only', [await listed(tide2), await listed(isle)], [[nira], []])
  ok(await setState([isle], 'published'), '7: publish the second book')
  check('7: two published books, no quote from either: listed on both', [await listed(tide2), await listed(isle)], [[nira], [nira]])
  ok(await send(isle, { fact_id: nira, quote: 'Nira keeps the ledger of the harbour and its key.' }), '7: the second book states it')
  check('7: locked by one book: off both lists', [(await fact(nira)).locked_source?.title, await listed(tide2), await listed(isle)], ['Isle', [], []])
  await unpublish(isle)
  check('7: that book unpublished: the first one asks', [(await fact(nira)).locked, await listed(tide2)], [false, [nira]])

  // "From here on": the added fact is not what this text says, so it is never asked for; its published side is locked already.
  const pair = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: bell, proposed_statement: 'The gull bell is cracked and silent.', rationale: 'Later.' } }), '7: propose from here')
  const added = ok(await api(`/api/changes/${pair.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Later.', mode: 'from_here', start_time: 'D9' } }), '7: apply from here').new_fact_id
  check('7: a from-here pair is not listed', [await listed(tide2), (await fact(added)).locked], [[nira], false])
  await unpublish(tide2)
  const bell2 = (await change(bell, 'The gull bell rings three times at dawn.')).r.data.new_fact_id
  ok(await setState([tide2], 'published'), '7: publish the first book again')
  check('7: the published side changed while unpublished is listed, the added fact still is not', await listed(tide2), [nira, bell2])

  // ==========================================================================================================================
  // 8. TAKE BACK "The text doesn't say this" (ask_again: true) — clears absent_version for THIS document only, audited
  //    citation.published_reopened; viewers see unquoted_absent without write access; MCP refused.
  // ==========================================================================================================================
  {
    const absentList = async (id, as = api) => ok(await as(`/api/documents/${id}`), '8: document').unquoted_absent
    // Re-publish isle so nira is listed on BOTH tide2 and isle (prior_source on both).
    // First remove the supporting citation on isle by working with a fresh pair of published books.
    const bookA = await save('03-takeback-a.md', ['# Book A', '', 'Perrin keeps a copper lantern.', '', 'Perrin carries an iron lantern.'], 'draft')
    const bookB = await save('04-takeback-b.md', ['# Book B', '', 'Perrin keeps a copper lantern.'], 'draft')
    const p0 = await author(bookA, 'Perrin keeps a copper lantern.', 'Perrin')
    const p1f = (await change(p0, 'Perrin keeps an iron lantern.')).r.data.new_fact_id
    {
      const w = new DatabaseSync(dbPath, { timeout: 5000 })
      const pas = w.prepare(`select id, text from passages where document_id = ? and text like 'Perrin%'`).get(bookB)
      w.prepare(`insert into evidence (id, fact_id, document_id, passage_id, quote, verified, support, project_id) values (?, ?, ?, ?, ?, 1, 'prior_source', ?)`).run(`ev_tb_${run.padStart(12, '0').slice(-12)}`, p1f, bookB, pas.id, pas.text, p3)
      w.close()
    }
    ok(await setState([bookA, bookB], 'published'), '8: publish both books')
    check('8: listed on both books before marking absent', [await listed(bookA), await listed(bookB)], [[p1f], [p1f]])
    ok(await send(bookA, { fact_id: p1f, absent: true }), '8: mark absent on Book A')
    ok(await send(bookB, { fact_id: p1f, absent: true }), '8: mark absent on Book B')
    check('8: absent on both books, viewer sees unquoted_absent too', [
      await listed(bookA), await absentList(bookA), await absentList(bookA, v),
      await listed(bookB), await absentList(bookB),
    ], [[], [p1f], [p1f], [], [p1f]])

    const beforeAskAgainRefuse = snap(p3)
    check('8: viewer refused ask_again (403)', (await send(bookA, { fact_id: p1f, ask_again: true }, v)).status, 403)
    check('8: ask_again on non-absent fact refused (409)', (await send(tide2, { fact_id: nira, ask_again: true })).status, 409)
    check('8: bearer token on route refused (401)', (await fetch(`${base}/api/documents/${bookA}/published-quote`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok3.secret}` },
      body: JSON.stringify({ fact_id: p1f, ask_again: true }),
    })).status, 401)
    assertUnchanged('8: ask_again refusals', beforeAskAgainRefuse, p3)

    // Take back on Book A ONLY: back on Book A's list, STILL absent on Book B!
    const reopened = ok(await send(bookA, { fact_id: p1f, ask_again: true }), '8: ask_again on Book A')
    check('8: reopened on Book A only, Book B still absent', [
      reopened.reopened,
      await listed(bookA), await absentList(bookA),
      await listed(bookB), await absentList(bookB),
    ], [true, [p1f], [], [], [p1f]])
    check('8: audited citation.published_reopened', log('citation.published_reopened').map(a => [a.actor, a.target_id, a.detail.document_id, a.detail.version]), [[me, p1f, bookA, 1]])
    // Saving a quote on Book A now locks it and clears Book B's absent list too (now locked by a published book)
    ok(await send(bookA, { fact_id: p1f, quote: 'Perrin carries an iron lantern.' }), '8: quote after ask_again locks it')
    check('8: locked after quote, off both lists and absent lists', [(await fact(p1f)).locked, await listed(bookA), await absentList(bookB)], [true, [], []])
  }

  // ==========================================================================================================================
  // 9. "FROM HERE ON" STARTING WITH A DOCUMENT (fact_overrides.start_kind = 'document'): listed on start document when
  //    published (and counted in publish preview), absent & ask_again work without touching other doc's evidence, new version
  //    asks again, and saving a quote locks it.
  // ==========================================================================================================================
  {
    const absentList = async (id, as = api) => ok(await as(`/api/documents/${id}`), '9: document').unquoted_absent
    const startDoc1 = await save('05-start-doc.md', ['# Book Next', '', 'The gull bell rings at midnight now.'], 'draft')
    // bell2 is currently canon & locked by tide2? Let's lock a fresh fact in tide2 first.
    const fStartBase = await author(tide2, 'The gull bell rings twice at dawn.', 'Gull bell')
    const cStart = ok(await api('/api/changes', { method: 'POST', body: {
      target_fact_id: fStartBase, proposed_statement: 'The gull bell rings at midnight now.', rationale: 'New era in Book Next.',
    } }), '9: propose from_here with start_document_id')
    const aStart = ok(await api(`/api/changes/${cStart.id}/decision`, { method: 'POST', body: {
      decision: 'accept', rationale: 'From Book Next on.', mode: 'from_here', start_document_id: startDoc1,
    } }), '9: apply from_here with start_document_id')
    const fStartAdded = aStart.new_fact_id

    // Publish preview counts it; draft lists none
    const prevStart = ok(await setState([startDoc1], 'published', { preview: true }), '9: publish preview')
    check('9: publish preview counts start_kind=document fact', prevStart.unquoted_facts, 1)
    check('9: draft lists none', await listed(startDoc1), [])

    // Publish Book Next -> listed in unquoted, exposed via unquoted_extra, not locked yet
    ok(await setState([startDoc1], 'published'), '9: publish start doc')
    const docStartRes = ok(await api(`/api/documents/${startDoc1}`), '9: get published start doc')
    check('9: start_kind=document fact listed on start doc and in unquoted_extra', [
      docStartRes.unquoted,
      (docStartRes.unquoted_extra ?? []).some(f => f.id === fStartAdded),
      (await fact(fStartAdded)).locked,
    ], [[fStartAdded], true, false])

    // "The text doesn't say this" works for it without touching prior_source evidence on tide2
    const priorBefore = getDb().prepare(`select absent_version from evidence where fact_id = ?`).all(fStartAdded)
    ok(await send(startDoc1, { fact_id: fStartAdded, absent: true }), '9: mark start_kind=document fact absent')
    const priorAfter = getDb().prepare(`select absent_version from evidence where fact_id = ?`).all(fStartAdded)
    check('9: absent hides start_kind=document fact, surfaces in unquoted_absent, leaves prior_source evidence untouched', [
      await listed(startDoc1), await absentList(startDoc1), priorAfter,
    ], [[], [fStartAdded], priorBefore])

    // Take back with ask_again: back on unquoted, off unquoted_absent
    ok(await send(startDoc1, { fact_id: fStartAdded, ask_again: true }), '9: ask_again on start_kind=document fact')
    check('9: ask_again puts start_kind=document fact back on list', [await listed(startDoc1), await absentList(startDoc1)], [[fStartAdded], []])

    // Mark absent again, then upload v2 -> asks again automatically
    ok(await send(startDoc1, { fact_id: fStartAdded, absent: true }), '9: mark absent again')
    const startDoc2 = await save('05-start-doc.md', ['# Book Next', '', 'The gull bell rings at midnight now.', '', 'The harbor sleeps.'])
    check('9: new version of start document asks again', [await listed(startDoc2), await absentList(startDoc2)], [[fStartAdded], []])

    // Quote from start document locks it and clears list
    ok(await send(startDoc2, { fact_id: fStartAdded, quote: 'The gull bell rings at midnight now.' }), '9: save quote on start doc')
    check('9: start_kind=document fact now locked and off list', [(await fact(fStartAdded)).locked, await listed(startDoc2)], [true, []])
  }

  await mcp3.close()
}

// ============================================================================================================================
// 10. ASK BEFORE A PROTECTED FACT MOVES TO ANOTHER TIMELINE: all three routes (facts/<id>/timeline, library/timeline,
//     DELETE timelines/<id>?move_to=), stale counts, non-integer types, unprotected/pending/same-timeline never ask, viewer 403,
//     MCP unchanged, audit published:<count>, conflict close & reopen, and 1,000-fact speed budget.
// ============================================================================================================================
{
  const p4 = await createProject(api, `Protected Move ${run}`)
  const tok4 = ok(await api('/api/agent-tokens', { method: 'POST', body: { name: `AgentMove ${run}`, level: 'full' } }), '10: full token')
  const mcp4 = await mcpClient(tok4.secret)
  const code = r => r.data?.statusMessage ?? r.data?.data?.code

  const v4 = client()
  ok(await v4('/api/auth/signup', { method: 'POST', body: { name: 'Move Viewer', email: `move-viewer-${run}@published-lock-probe.test`, password: 'correct horse battery staple' } }), '10: viewer signup')
  const vLink = ok(await api('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), '10: viewer invite')
  ok(await v4(`/api/invites/${vLink.token}/accept`, { method: 'POST' }), '10: viewer accept')
  ok(await v4(`/api/projects/${p4}/switch`, { method: 'POST' }), '10: viewer switch')

  const bookLines = [
    '# Book One', '',
    'Odo guards the Saltgate on Day 5 at 10:00.', '',
    'Mara wears a silver brooch.', '',
    'Tarin sails the northern sea.', '',
    'Sora keeps the brass astrolabe.', '',
    'Kael rides a grey mare.', '',
    'Nira lights the harbour beacon.',
  ]
  const pubBook = ok(await api('/api/documents', { method: 'POST', form: form([['01-book-one.md', bookLines.join('\n')]], { type: 'works', work_state: 'published' }) }), '10: import published book').results[0].document_id
  const drfBook = ok(await api('/api/documents', { method: 'POST', form: form([['02-draft-two.md', '# Draft Two\n\nOdo stands at the Harbor on Day 5 at 10:00.\n\nBram mends the sail.']], { type: 'works', work_state: 'draft' }) }), '10: import draft book').results[0].document_id

  const addCanon = async (document_id, quote, subject, predicate, statement, extra = {}) =>
    ok(await api('/api/facts', { method: 'POST', body: { to: 'canon', document_id, quote, kind: 'character', subject, predicate, statement, ...extra } }), `10: canon ${subject}`).id

  const fOdo = await addCanon(pubBook, 'Odo guards the Saltgate on Day 5 at 10:00.', 'Odo', 'located_at', 'Odo is at the Saltgate.', { kind: 'event', object: 'Saltgate', time_from: 'D5 10:00', precision: 'exact' })
  const fMara = await addCanon(pubBook, 'Mara wears a silver brooch.', 'Mara', 'item_is', 'Mara wears a silver brooch.', { value: 'silver brooch' })
  const fTarin = await addCanon(pubBook, 'Tarin sails the northern sea.', 'Tarin', 'states', 'Tarin sails the northern sea.')
  const fSora = await addCanon(pubBook, 'Sora keeps the brass astrolabe.', 'Sora', 'states', 'Sora keeps the brass astrolabe.')
  const fKael = await addCanon(pubBook, 'Kael rides a grey mare.', 'Kael', 'states', 'Kael rides a grey mare.')
  const fNira = await addCanon(pubBook, 'Nira lights the harbour beacon.', 'Nira', 'states', 'Nira lights the harbour beacon.')
  const fDraft = await addCanon(drfBook, 'Bram mends the sail.', 'Bram', 'states', 'Bram mends the sail.')
  // Create a conflict on Main after D2 (D5 10:00) so moving fOdo to Echo closes it and moving back reopens it
  const fOdoDraft = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'canon', document_id: drfBook, quote: 'Odo stands at the Harbor on Day 5 at 10:00.',
    kind: 'event', subject: 'Odo', predicate: 'located_at', object: 'Harbor',
    time_from: 'D5 10:00', precision: 'exact', statement: 'Odo is at the Harbor.',
    acknowledge_published: [fOdo],
  } }), '10: draft conflicting Odo').id
  // Pending candidate citing published Book One
  const fPendingPub = ok(await api('/api/facts', { method: 'POST', body: {
    to: 'review', document_id: pubBook, quote: 'Mara wears a silver brooch.',
    kind: 'character', subject: 'Mara', predicate: 'states', statement: 'Mara owns a silver brooch.',
  } }), '10: pending on published book').id

  const echo = ok(await api('/api/timelines', { method: 'POST', body: { name: 'Echo', branch_point: 'D2' } }), '10: create Echo')
  const shadow = ok(await api('/api/timelines', { method: 'POST', body: { name: 'Shadow', branch_point: 'D2' } }), '10: create Shadow')
  const getAudit = type => getDb().prepare(`select detail from audit_events where project_id = ? and event_type = ? order by rowid desc limit 1`).get(p4, type)

  // --- Route 1: POST /api/facts/<id>/timeline ---
  // Unprotected canon and pending candidate on published doc NEVER ask
  ok(await api(`/api/facts/${fDraft}/timeline`, { method: 'POST', body: { timeline_id: echo.id } }), '10.1: unprotected canon moves without asking')
  ok(await api(`/api/facts/${fDraft}/timeline`, { method: 'POST', body: { timeline_id: null } }), '10.1: unprotected canon back without asking')
  ok(await api(`/api/facts/${fPendingPub}/timeline`, { method: 'POST', body: { timeline_id: echo.id } }), '10.1: pending on published book moves without asking')
  // Moving protected fact to the timeline it is ALREADY on never asks
  ok(await api(`/api/facts/${fOdo}/timeline`, { method: 'POST', body: { timeline_id: 'main' } }), '10.1: setting protected fact to same timeline never asks')
  ok(await api(`/api/facts/${fOdo}/timeline`, { method: 'POST', body: { timeline_id: null } }), '10.1: setting protected fact to document timeline (still main) never asks')

  // Protected fact moving Main -> Echo: asks 409 PUBLISHED_MOVE_CONFIRM, DB unchanged
  const snapFactAsk = snap(p4)
  const ask1 = await api(`/api/facts/${fOdo}/timeline`, { method: 'POST', body: { timeline_id: echo.id } })
  check('10.1: fact move asks 409 PUBLISHED_MOVE_CONFIRM with data', [
    ask1.status, code(ask1), ask1.data?.data?.count, ask1.data?.data?.from, ask1.data?.data?.to,
    ask1.data?.data?.sources, ask1.data?.data?.facts?.map(x => x.id),
    String(ask1.data?.message ?? '').includes('Book One') && String(ask1.data?.message ?? '').includes('Echo'),
  ], [409, 'PUBLISHED_MOVE_CONFIRM', 1, 'Main timeline', 'Echo', [{ document_id: pubBook, title: 'Book One' }], [fOdo], true])
  // Non-integer / boolean / stale counts refused
  for (const bad of [true, '1', 0, 2]) {
    const r = await api(`/api/facts/${fOdo}/timeline`, { method: 'POST', body: { timeline_id: echo.id, confirm_published: bad } })
    check(`10.1: fact move refuses confirm_published=${JSON.stringify(bad)}`, [r.status, code(r)], [409, 'PUBLISHED_MOVE_CONFIRM'])
  }
  // Viewer 403
  check('10.1: viewer 403', (await v4(`/api/facts/${fOdo}/timeline`, { method: 'POST', body: { timeline_id: echo.id, confirm_published: 1 } })).status, 403)
  // MCP refused FORBIDDEN before any confirmation
  const mcpFactMove = await mcp4.call('ct_review', { action: 'move', fact_id: fOdo, timeline: echo.id })
  check('10.1: MCP ct_review move on canon fact stays FORBIDDEN', [mcpFactMove.isError, mcpFactMove.data?.error?.code], [true, 'FORBIDDEN'])
  assertUnchanged('10.1: refusals leave DB unchanged', snapFactAsk, p4)

  // Confirm with 1: moves, closes conflict, audits published: 1
  const moved1 = ok(await api(`/api/facts/${fOdo}/timeline`, { method: 'POST', body: { timeline_id: echo.id, confirm_published: 1 } }), '10.1: confirm fact move')
  check('10.1: fact moved to Echo and conflict closed', [moved1.timeline_id, moved1.conflicts_closed], [echo.id, 1])
  check('10.1: audit fact.timeline_moved records published: 1', JSON.parse(getAudit('fact.timeline_moved').detail).published, 1)

  // Move back to document timeline (Main): asks with Echo -> Main timeline, then confirm reopens conflict!
  const ask1Back = await api(`/api/facts/${fOdo}/timeline`, { method: 'POST', body: { timeline_id: null } })
  check('10.1: moving back to Main asks with Echo -> Main timeline', [ask1Back.status, code(ask1Back), ask1Back.data?.data?.from, ask1Back.data?.data?.to], [409, 'PUBLISHED_MOVE_CONFIRM', 'Echo', 'Main timeline'])
  const moved1Back = ok(await api(`/api/facts/${fOdo}/timeline`, { method: 'POST', body: { timeline_id: null, confirm_published: 1 } }), '10.1: confirm back to Main')
  check('10.1: moved back to Main and conflict reopened', [moved1Back.timeline_id, moved1Back.conflicts_reopened], ['main', 1])

  // --- Route 2: POST /api/library/timeline ---
  // Unprotected draft doc moves without asking
  ok(await api('/api/library/timeline', { method: 'POST', body: { document_ids: [drfBook], timeline_id: shadow.id } }), '10.2: draft doc moves without asking')
  ok(await api('/api/library/timeline', { method: 'POST', body: { document_ids: [drfBook], timeline_id: 'main' } }), '10.2: draft doc back without asking')
  // Published doc to same timeline (main) never asks
  const sameLib = ok(await api('/api/library/timeline', { method: 'POST', body: { document_ids: [pubBook], timeline_id: 'main' } }), '10.2: published doc to same timeline never asks')
  check('10.2: same timeline moves 0 documents', sameLib.documents, 0)

  // Published doc (6 protected facts) Main -> Echo: asks with count=6, first 5 facts, DB unchanged
  const snapLibAsk = snap(p4)
  const ask2 = await api('/api/library/timeline', { method: 'POST', body: { document_ids: [pubBook], timeline_id: echo.id } })
  check('10.2: library move asks 409 PUBLISHED_MOVE_CONFIRM with count=6 and first 5 facts', [
    ask2.status, code(ask2), ask2.data?.data?.count, ask2.data?.data?.facts?.length,
    ask2.data?.data?.sources, ask2.data?.data?.from, ask2.data?.data?.to,
  ], [409, 'PUBLISHED_MOVE_CONFIRM', 6, 5, [{ document_id: pubBook, title: 'Book One' }], 'Main timeline', 'Echo'])
  for (const bad of [true, '6', 5, 7]) {
    const r = await api('/api/library/timeline', { method: 'POST', body: { document_ids: [pubBook], timeline_id: echo.id, confirm_published: bad } })
    check(`10.2: library move refuses confirm_published=${JSON.stringify(bad)}`, [r.status, code(r)], [409, 'PUBLISHED_MOVE_CONFIRM'])
  }
  check('10.2: viewer 403', (await v4('/api/library/timeline', { method: 'POST', body: { document_ids: [pubBook], timeline_id: echo.id, confirm_published: 6 } })).status, 403)
  assertUnchanged('10.2: library refusals leave DB unchanged', snapLibAsk, p4)

  // MCP ct_library set_timeline on published doc keeps canon where it was (no 409, canon stays on main!)
  const mcpLib = await mcp4.call('ct_library', { action: 'set_timeline', documents: [pubBook], timeline: echo.id })
  check('10.2: MCP ct_library set_timeline pins canon on main without asking', [mcpLib.isError, mcpLib.data.canon_kept, mcpLib.data.canon_moved], [false, 6, 0])
  // Unpin the 6 facts back to follow pubBook and move pubBook back to main for the human test
  for (const fid of [fOdo, fMara, fTarin, fSora, fKael, fNira]) {
    // pubBook is on Echo now, facts are pinned on Main; move pubBook back to Main via MCP (no canon follows it) then clear pins
  }
  ok(await api('/api/library/timeline', { method: 'POST', body: { document_ids: [pubBook], timeline_id: 'main' } }), '10.2: move pubBook back to main while facts are pinned on main (0 canon changes -> no ask)')
  for (const fid of [fOdo, fMara, fTarin, fSora, fKael, fNira]) {
    ok(await api(`/api/facts/${fid}/timeline`, { method: 'POST', body: { timeline_id: null } }), '10.2: unpin fact (stays on main -> no ask)')
  }

  // Human confirms moving pubBook + drfBook together to Echo: asks for 6, confirms, moves both, conflict closes, audit published: 6 on pubBook only
  const moved2 = ok(await api('/api/library/timeline', { method: 'POST', body: { document_ids: [pubBook, drfBook], timeline_id: echo.id, confirm_published: 6 } }), '10.2: confirm library move')
  check('10.2: library move succeeded', [moved2.documents, moved2.canon_moved], [2, 8])
  const pubDocAudit = getDb().prepare(`select detail from audit_events where project_id = ? and event_type = 'document.timeline_set' and target_id = ? order by rowid desc limit 1`).get(p4, pubBook)
  const drfDocAudit = getDb().prepare(`select detail from audit_events where project_id = ? and event_type = 'document.timeline_set' and target_id = ? order by rowid desc limit 1`).get(p4, drfBook)
  check('10.2: document.timeline_set audit has published: 6 on published doc and omits it on draft doc', [
    JSON.parse(pubDocAudit.detail).published,
    JSON.parse(drfDocAudit.detail).published ?? null,
  ], [6, null])

  // Move draft doc back to Main so fOdo (on Echo) vs fOdoDraft (on Main) are separated (conflict closed)
  ok(await api('/api/library/timeline', { method: 'POST', body: { document_ids: [drfBook], timeline_id: 'main' } }), '10.2: move draft doc back to Main')
  const odoConfClosed = ok(await api('/api/conflicts'), '10.2: conflicts').find(c =>
    (c.left_fact_id === fOdo && c.right_fact_id === fOdoDraft) || (c.left_fact_id === fOdoDraft && c.right_fact_id === fOdo))
  check('10.2: conflict closed by timeline separation', odoConfClosed?.status, 'resolved_by_timeline')

  // --- Route 3: DELETE /api/timelines/<id>?move_to=... ---
  // Deleting a branch with ONLY unprotected canon never asks
  const tempTl = ok(await api('/api/timelines', { method: 'POST', body: { name: 'TempBranch', branch_point: 'D2' } }), '10.3: create TempBranch')
  ok(await api(`/api/facts/${fDraft}/timeline`, { method: 'POST', body: { timeline_id: tempTl.id } }), '10.3: put unprotected fact on TempBranch')
  ok(await api(`/api/timelines/${tempTl.id}?move_to=main`, { method: 'DELETE' }), '10.3: delete branch with unprotected canon never asks')

  // Deleting Echo (holds pubBook with 6 protected facts) without confirm_published -> 409 PUBLISHED_MOVE_CONFIRM, DB unchanged
  const snapDelAsk = snap(p4)
  const ask3 = await api(`/api/timelines/${echo.id}?move_to=main`, { method: 'DELETE' })
  check('10.3: timeline delete asks 409 PUBLISHED_MOVE_CONFIRM with count=6', [
    ask3.status, code(ask3), ask3.data?.data?.count, ask3.data?.data?.facts?.length,
    ask3.data?.data?.from, ask3.data?.data?.to,
  ], [409, 'PUBLISHED_MOVE_CONFIRM', 6, 5, 'Echo', 'Main timeline'])
  for (const bad of ['true', '5', '7', '6.5', 'abc']) {
    const r = await api(`/api/timelines/${echo.id}?move_to=main&confirm_published=${encodeURIComponent(bad)}`, { method: 'DELETE' })
    check(`10.3: timeline delete refuses confirm_published=${bad}`, [r.status, code(r)], [409, 'PUBLISHED_MOVE_CONFIRM'])
  }
  check('10.3: viewer 403', (await v4(`/api/timelines/${echo.id}?move_to=main&confirm_published=6`, { method: 'DELETE' })).status, 403)
  // MCP timeline_delete refused FORBIDDEN before any confirmation
  const mcpDel = await mcp4.call('ct_project', { action: 'timeline_delete', timeline: echo.id, move_to: 'main' })
  check('10.3: MCP timeline_delete with canon stays FORBIDDEN', [mcpDel.isError, mcpDel.data?.error?.code], [true, 'FORBIDDEN'])
  assertUnchanged('10.3: timeline delete refusals leave DB unchanged', snapDelAsk, p4)

  // Confirm delete with confirm_published=6: succeeds, audits published: 6, reopens conflict!
  const delOk = ok(await api(`/api/timelines/${echo.id}?move_to=main&confirm_published=6`, { method: 'DELETE' }), '10.3: confirm timeline delete')
  check('10.3: timeline deleted, moved to main, conflict reopened', [delOk.ok, delOk.moved_to, delOk.conflicts_reopened], [true, 'main', 1])
  check('10.3: timeline.deleted audit records published: 6', JSON.parse(getAudit('timeline.deleted').detail).published, 6)

  // --- Speed check: 1,000 canon facts from one published book ---
  {
    const pPerf = await createProject(api, `Move Perf ${run}`)
    const perfPub = ok(await api('/api/documents', { method: 'POST', form: form([['big-book.md', '# Big Book\n\nA line repeated in canon.']], { type: 'works', work_state: 'published' }) }), '10.perf: import published').results[0].document_id
    const perfDrf = ok(await api('/api/documents', { method: 'POST', form: form([['big-draft.md', '# Big Draft\n\nA draft line repeated in canon.']], { type: 'works', work_state: 'draft' }) }), '10.perf: import draft').results[0].document_id
    const perfTl = ok(await api('/api/timelines', { method: 'POST', body: { name: 'PerfEcho', branch_point: 'D1' } }), '10.perf: timeline')
    const w = new DatabaseSync(dbPath, { timeout: 5000 })
    const pubPas = w.prepare('select id from passages where document_id = ? limit 1').get(perfPub).id
    const drfPas = w.prepare('select id from passages where document_id = ? limit 1').get(perfDrf).id
    const insF = w.prepare(`insert into facts (id, kind, subject, predicate, statement, status, origin, version, created_at, project_id) values (?, 'character', ?, 'states', ?, 'canon', 'human', 1, '2026-12-22T00:00:00Z', ?)`)
    const insE = w.prepare(`insert into evidence (id, fact_id, document_id, passage_id, quote, verified, support, project_id) values (?, ?, ?, ?, ?, 1, 'states', ?)`)
    w.exec('begin')
    for (let i = 0; i < 1000; i++) {
      const pf = `fp_${run}_${i}`, df = `fd_${run}_${i}`
      insF.run(pf, `Char${i}`, `Published fact ${i}.`, pPerf)
      insE.run(`ep_${run}_${i}`, pf, perfPub, pubPas, 'A line repeated in canon.', pPerf)
      insF.run(df, `Draft${i}`, `Draft fact ${i}.`, pPerf)
      insE.run(`ed_${run}_${i}`, df, perfDrf, drfPas, 'A draft line repeated in canon.', pPerf)
    }
    w.exec('commit')
    w.close()
    // Warm up & compare unprotected 1000-fact move vs protected 1000-fact confirmed move
    const tDrf0 = performance.now()
    ok(await api('/api/library/timeline', { method: 'POST', body: { document_ids: [perfDrf], timeline_id: perfTl.id } }), '10.perf: move 1000-fact draft')
    const drfMs = Math.round((performance.now() - tDrf0) * 10) / 10
    const tPub0 = performance.now()
    const pubMoved = ok(await api('/api/library/timeline', { method: 'POST', body: { document_ids: [perfPub], timeline_id: perfTl.id, confirm_published: 1000 } }), '10.perf: move 1000-fact published')
    const pubMs = Math.round((performance.now() - tPub0) * 10) / 10
    const overhead = Math.round((pubMs - drfMs) * 10) / 10
    check('10.perf: 1000 protected canon facts moved with <= 50 ms overhead', [pubMoved.canon_moved, overhead <= 50], [1000, true])
    console.log(`timing 1000-fact library timeline move: draft=${drfMs} ms, published=${pubMs} ms, overhead=${overhead} ms`)
  }

  await mcp4.close()
}

// Final global invariant: NO active fact_overrides row points at a non-canon fact
const danglingCount = getDb().prepare(`select count(*) n from fact_overrides o
  join facts pf on pf.id = o.published_fact_id
  join facts nf on nf.id = o.new_fact_id
  where o.ended_at is null and (pf.status != 'canon' or nf.status != 'canon')`).get().n
check('fix 1 invariant: zero active overrides pointing at non-canon facts', danglingCount, 0)

await mcp2.close()
await mcp.close()
_db?.close()
console.log('ALL PUBLISHED-LOCK PROBE CHECKS PASSED')
