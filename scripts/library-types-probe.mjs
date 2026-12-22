// Library types probe (card c180, v1.1.0 contract § Library): every path that creates or versions a document ends with exactly one
// valid type (works | world | research | notes; a Works document's state draft | finished | published, none otherwise), and no
// path but the type route (POST /api/library/type, editor+) changes it.
//   node scripts/library-types-probe.mjs <url> <server cwd>/.data/storybible.db
// Recorded mode, with the other probes (it invites a viewer, so seats are raised). Paths tried: upload (sync and background, with
// and without a type, the legacy role), a manuscript split (chapters and front matter, and as one type), /write Save, research
// promote (the recorded research fixture), a recording (only where ffprobe is installed: the voice step prints SKIP otherwise),
// MCP import / write / ct_draft save (given, inferred from folder or Notes, versions keep their type), set_type (full access,
// only when no pending candidate would close), sample loads (Broken Tide, Lantern Row: scenes Works
// finished, the rest World) and a guest demo copy. Then everything that must NOT change a type: a new version asking for another,
// moving folders, renaming, a kind change, archive and unarchive, a timeline move, re-extraction, a viewer (403), an agent
// using a legacy role or trying to close a candidate. The web route: preview
// counts = result, Works state only (no role change, no extraction), Works → Notes closes pending candidates (c168's switch),
// Notes → World reads it again, every version row follows, audited document.type_set (+ document.role_set when the role
// changes); the c168 role route as its alias. Facts (/api/facts, /api/entities/<id>, MCP ct_get_fact / ct_get_entity) carry
// source { document_id, title, type, work_state } per evidence row from the cited document's latest version. Last, a database
// sweep: every document row of every project the probe made has one valid type per document, the state only on Works, and the
// role its type implies. Card c203: with the project's auto_extract off a switch to Works/World reads nothing (preview not_read,
// outcome switched with read: false, audit reextract 'off') and is never half-done, also after the setting is turned on.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '')
const dbPath = process.argv[3]
if (!dbPath) throw new Error('Usage: node scripts/library-types-probe.mjs <url> <server cwd>/.data/storybible.db')
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual).slice(0, 90)})`) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const sample = name => readFileSync(new URL(`../server/assets/broken-tide/docs/${name}`, import.meta.url), 'utf8')
const TYPES = ['works', 'world', 'research', 'notes']
const STATES = ['draft', 'finished', 'published']

function client() {
  let cookie = ''
  const c = async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, { method, headers: form ? { cookie } : { 'content-type': 'application/json', cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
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
async function account(name) {
  const c = client()
  c.email = `${name.toLowerCase()}-${run}@library-types-probe.test`
  ok(await c('/api/auth/signup', { method: 'POST', body: { name, email: c.email, password: 'correct horse battery staple' } }), `sign up ${name}`)
  return c
}
const form = (files, fields = {}) => {
  const f = new FormData()
  for (const [name, text] of files) f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  for (const [k, v] of Object.entries(fields)) f.append(k, v)
  return f
}
async function mcp(a, name, level = 'full') {
  const token = ok(await a('/api/agent-tokens', { method: 'POST', body: { name, level } }), 'agent token')
  const c = new Client({ name: 'library-types-probe', version: '1.0.0' })
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
  const call = async (tool, args) => {
    const r = await c.callTool({ name: tool, arguments: args }, undefined, { timeout: 60_000 })
    return { isError: !!r.isError, data: JSON.parse(r.content[0].text) }
  }
  call.listTools = async () => (await c.listTools()).tools
  return call
}
async function settled(a, ids, ms = 60_000) {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(250)) {
    const rows = ok(await a('/api/extractions'), 'extractions').filter(r => ids.includes(r.document_id))
    if (rows.length >= ids.length && rows.every(r => ['done', 'failed'].includes(r.status))) return rows
  }
  throw new Error(`extraction of ${ids.join(', ')} did not finish`)
}
const db = () => new DatabaseSync(dbPath, { timeout: 5000, readOnly: true })
// Every version row of one document, as stored.
function rowsOf(documentId) {
  const d = db()
  try {
    const key = d.prepare('select project_id, filename from documents where id = ?').get(documentId)
    return d.prepare('select version, type, work_state, role, kind, kind_source from documents where project_id = ? and filename = ? order by version').all(key.project_id, key.filename).map(r => ({ ...r }))
  }
  finally { d.close() }
}
// The type of a document as every one of its version rows holds it; fails when two rows disagree.
function typeOf(documentId) {
  const rows = rowsOf(documentId)
  const kinds = [...new Set(rows.map(r => `${r.type}/${r.work_state}/${r.role}`))]
  assert.equal(kinds.length, 1, `every version row of ${documentId} holds one type: ${JSON.stringify(rows)}`)
  return [rows[0].type, rows[0].work_state]
}
const refusedType = r => [r.isError, r.data.error?.code, r.data.error?.reason]
const projects = []

const a = await account('Ada')
const studio = ok(await a('/api/studios', { method: 'POST', body: { name: 'Types Studio' } }), 'studio')
const project = async (name, auto_extract = true, medium = 'game') => {
  const p = ok(await a('/api/projects', { method: 'POST', body: { name, studio_id: studio.id, medium, auto_extract } }), name)
  ok(await a(`/api/projects/${p.id}/switch`, { method: 'POST' }), `switch to ${name}`)
  projects.push(p.id)
  return p
}

// c219: an agent adds the next chapter alongside five chapters, some finished, some still drafts.
{
  await project('Before They Come', false, 'prose')
  const post = async (path, body) => ok(await a(path, { method: 'POST', body }), path)
  const book = await post('/api/library/folders', { name: 'Kitap 1' })
  const { id: folder_id } = await post('/api/library/folders', { name: 'Kısım 1', parent_id: book.id })
  for (let n = 1; n <= 5; n++) {
    const upload = form([[`bolum-${n}.md`, `# Bölüm ${n}\n\nGün ${n}. Ada limana döndü.`]], { folder_id, type: 'works', work_state: n < 4 ? 'finished' : 'draft' })
    const chapter = ok(await a('/api/documents', { method: 'POST', form: upload }), 'chapter').results[0]
    assert.equal(chapter.status, 'imported')
  }
  const agent = await mcp(a, 'Foton')
  const use = async (tool, args) => {
    const r = await agent(tool, args)
    assert.equal(r.isError, false, JSON.stringify(r.data.error))
    return r.data
  }
  const write = (title, content, fields = {}) => use('ct_document', { action: 'write', title, content, folder_id, ...fields })
  const six = await write('Bölüm 6 — Fener', 'Ada feneri yaktı.')
  check('Bölüm 6 joins five chapters as a draft', [typeOf(six.document_id), six.folder, six.type_text, six.type_from],
    [['works', 'draft'], 'Kitap 1 / Kısım 1', 'Chapter · draft', 'folder'])
  const seven = await write('Bölüm 7 — Dönüş', 'Ada eve döndü.', { type: 'chapter', state: 'finished' })
  check('Bölüm 7 uses the given state', [typeOf(seven.document_id), seven.type_text, seven.type_from], [['works', 'finished'], 'Chapter · finished', 'given'])
  const change = { action: 'set_type', documents: [six.document_id], type: 'world', label: 'character' }
  const propose = await mcp(a, 'Propose only', 'propose')
  const denied = await propose('ct_library', change)
  check('set_type needs full access', [denied.data.error?.code, denied.data.error?.needed_level, typeOf(six.document_id)], ['FORBIDDEN', 'full', ['works', 'draft']])
  const changed = await use('ct_library', change)
  check('Bölüm 6 becomes a World character', [typeOf(six.document_id), rowsOf(six.document_id)[0].kind, changed.changed[0].type_text],
    [['world', null], 'character', 'World · Character'])
  const events = async () => ok(await a('/api/audit'), 'audit').filter(e => e.event_type === 'document.type_set')
  const detail = (await events())[0].detail
  const token = ok(await a('/api/agent-tokens'), 'tokens').tokens.find(t => t.name === 'Foton')
  check('switch attributed to Foton', [detail.via, detail.token_id, detail.token_name], ['mcp', token.id, 'Foton'])
  const listed = await use('ct_list_documents', { folder: 'Kitap 1 / Kısım 1' })
  check('list and history use the same label', [listed.documents.find(d => d.id === six.document_id)?.type_text,
    (await use('ct_document', { action: 'history', document: six.document_id })).type_text], ['World · Character', 'World · Character'])
  const library = await use('ct_library', { action: 'get' })
  check('library counts retain their keys and give the project labels', [library.types.works, library.type_text.works, library.type_text.draft], [6, 'Chapter', 'Chapter · draft'])
  const mixed = await write('Mekânlar', 'Fener limanın batısında.')
  check('mixed folder defaults to Notes', [typeOf(mixed.document_id), mixed.type_text, mixed.type_from], [['notes', null], 'Notes', 'default'])
  const badScene = await agent('ct_document', { action: 'write', type: 'scene', title: 'Scene', content: 'A scene in prose.' })
  check('scene is for game and screen projects', badScene.data.error?.code, 'BAD_INPUT')
  const fact = await use('ct_propose_candidate', { document: six.document_id, quote: 'Ada feneri yaktı.', statement: 'Ada feneri yaktı.', kind: 'event', subject: 'Ada', predicate: 'lit' })
  const notes = { action: 'set_type', documents: [six.document_id], type: 'notes' }
  for (const args of [notes, { ...notes, type: 'research', documents: [seven.document_id, six.document_id] }]) {
    const refused = await agent('ct_library', args)
    check(`switch to ${args.type} would close a candidate`, refusedType(refused), [true, 'FORBIDDEN', 'TYPE_CHANGE_CLOSES_CANDIDATES'])
    assert.match(refused.data.error.message, /close 1 candidate waiting for review/)
  }
  check('whole batch unchanged, candidate still pending, no switch audited', [typeOf(six.document_id), typeOf(seven.document_id),
    ok(await a('/api/facts?status=pending'), 'pending').map(f => f.id), (await events()).length], [['world', null], ['works', 'finished'], [fact.fact_id], 1])
  await post(`/api/facts/${fact.fact_id}/review`, { decision: 'reject', rationale: 'Leave this in the notes.' })
  const moved = await use('ct_library', notes)
  check('without a pending candidate the switch succeeds', [typeOf(six.document_id), moved.closed, moved.changed[0].type_text], [['notes', null], 0, 'Notes'])
  await use('ct_library', { action: 'organise', documents: [six.document_id, mixed.document_id], archived: true })
  const eight = await use('ct_document', { action: 'import', filename: 'bolum-8.md', text: 'Ada sahile indi.', folder_id })
  check('archived siblings do not count for import', [eight.type_text, eight.type_from], ['Chapter · draft', 'folder'])
  const people = await post('/api/library/folders', { name: 'Kişiler' })
  const person = await write('Ada', 'Ada bir kaptandır.', { folder_id: people.id, type: 'world', label: 'character' })
  const draft = await use('ct_draft', { action: 'create', title: 'Liman', content: 'Liman eskidir.' })
  const saved = await use('ct_draft', { action: 'save', draft_id: draft.id, folder_id: people.id })
  check('draft save inherits World without copying the label', [person.type_text, saved.type_text, saved.type_from, saved.folder], ['World · Character', 'World', 'folder', 'Kişiler'])
  // Home's scene count: counts latest Works non-recordings (5 uploaded + Bölüm 7 + Bölüm 8 = 7), not plain World (Liman) or Notes (Mekânlar, archived Bölüm 6).
  check('stats.scenes counts Works non-recordings only, not plain World or Notes', ok(await a('/api/stats'), 'stats scenes').scenes, 7)
}

// ---------------------------------------------------------------- 1. Every path that creates or versions a document
// c184 composition: upload needs both a canon-source type and auto_extract; an explicit re-extract ignores auto_extract.
for (const auto of [false, true]) {
  for (const type of TYPES) {
    const p = await project(`${type}, auto_extract ${auto}`, auto)
    const uploaded = ok(await a('/api/documents', { method: 'POST', form: form([['S01.md', sample('S01.md')]], { type }) }), 'matrix upload').results[0]
    const canonSource = ['works', 'world'].includes(type)
    check(`${type}, auto_extract ${auto}: automatic candidates only with both gates`, uploaded.candidates > 0, canonSource && auto)
    check(`${type}, auto_extract ${auto}: no background job`, uploaded.extraction ?? null, null)
    const explicit = await a(`/api/documents/${uploaded.document_id}/extract`, { method: 'POST' })
    if (canonSource) {
      check(`${type}, auto_extract ${auto}: explicit re-extract allowed`, explicit.status, 200)
      check(`${type}, auto_extract ${auto}: explicit extraction produces candidates`, ok(await a('/api/facts?status=pending'), 'matrix candidates').length > 0, true)
    } else {
      check(`${type}, auto_extract ${auto}: explicit re-extract refused`, [explicit.status, explicit.data.statusMessage], [409, 'DOCUMENT_IS_REFERENCE'])
    }
    const d = db()
    try { check(`${type}, auto_extract ${auto}: type retained`, d.prepare('select type from documents where project_id = ?').get(p.id).type, type) }
    finally { d.close() }
  }
}
const p1 = await project('Paths (types probe)')
const up = async (files, fields, label) => ok(await a('/api/documents', { method: 'POST', form: form(files, fields) }), label).results
// Upload, synchronous, no type: by kind (a scene name is Works, a reference-like name World), as the legacy mapping says.
const [scene] = await up([['S01-harbour.md', '# Harbour\n\nMara mends the nets on the harbour wall at dusk.\n']], {}, 'scene upload')
check('upload without a type: a scene is Works (draft)', [scene.type, scene.work_state, scene.role, typeOf(scene.document_id)], ['works', 'draft', 'canon', ['works', 'draft']])
const [lore] = await up([['lore-tides.md', '# Tides\n\nThe tide bell rings twice before the causeway floods.\n']], {}, 'lore upload')
check('upload without a type: lore is World (no state)', [lore.type, lore.work_state, lore.role, typeOf(lore.document_id)], ['world', null, 'canon', ['world', null]])
// Upload, background, with a type and state.
const [fin] = await up([['S02-bell.md', '# Bell\n\nOdo rings the bell at noon.\n']], { background: '1', type: 'works', work_state: 'finished' }, 'finished upload')
check('background upload as Works finished', [fin.type, fin.work_state, fin.extraction?.status, typeOf(fin.document_id)], ['works', 'finished', 'queued', ['works', 'finished']])
const [res] = await up([['cern-notes.md', '# CERN\n\nThe LHC ring is 27 kilometres around.\n']], { background: '1', type: 'research' }, 'research upload')
check('upload as Research: a reference source, never extracted', [res.type, res.work_state, res.role, res.extraction, typeOf(res.document_id)], ['research', null, 'reference', null, ['research', null]])
const [legacyRef] = await up([['brainstorm.md', '# Ideas\n\nMaybe the bell is older than the town.\n']], { role: 'reference' }, 'legacy role upload')
check('the legacy role=reference is Notes', [legacyRef.type, legacyRef.role, typeOf(legacyRef.document_id)], ['notes', 'reference', ['notes', null]])
const [worldUp] = await up([['S03-dock.md', '# Dock\n\nThe dock floods at high tide.\n']], { type: 'world', role: 'reference' }, 'type wins')
check('type wins over the legacy role', [worldUp.type, worldUp.role], ['world', 'canon'])
const bad = async (fields, label) => (await a('/api/documents', { method: 'POST', form: form([[`bad-${label}.md`, 'x is here.']], fields) })).status
check('a bad type is 400', await bad({ type: 'lore' }, 'type'), 400)
check('a state on a non-Works type is 400', await bad({ type: 'world', work_state: 'finished' }, 'state'), 400)
check('a bad state is 400', await bad({ type: 'works', work_state: 'final' }, 'state2'), 400)
check('World upload rejects a non-label', await bad({ type: 'world', kind: 'scene' }, 'label'), 400)
check('Notes upload rejects a World label', await bad({ type: 'notes', kind: 'character' }, 'label-on-notes'), 400)
const [location] = await up([['jetty.md', '# Jetty\n\nLeya built the jetty in spring.']], { type: 'world', kind: 'location' }, 'World label')
const labelsOf = id => rowsOf(id).map(r => [r.kind, r.kind_source])
check('World label stored on upload', labelsOf(location.document_id), [['location', 'person']])
const [plainWorld] = await up([['lore-island.md', '# Island\n\nThe eastern shore has three coves.']], { type: 'world' }, 'plain World')
check('plain World does not pick a label from the upload name', labelsOf(plainWorld.document_id), [['scene', 'person']])
// A new version keeps its document's type and state whatever the upload asks.
const [v2] = await up([['S02-bell.md', '# Bell\n\nOdo rings the bell at noon and at dusk.\n']], { type: 'notes' }, 'v2 asking notes')
check('a new version keeps its document\'s type (an upload asking another is ignored)', [v2.version, v2.type, v2.work_state, typeOf(v2.document_id)], [2, 'works', 'finished', ['works', 'finished']])
await settled(a, [fin.document_id]) // v2 was a synchronous upload: no background row

// Manuscript split: chapters are Works (draft), the front matter World; with a type, every new part takes it.
const para = (n, w) => Array.from({ length: 6 }, (_, i) => `${w} ${n}.${i}: the keeper walked the north wall and counted the tides of the long grey harbour, one by one, until the lamp was lit and the bell rang over the water at dusk.`).join('\n\n')
const chapter = (n, t, w) => `CHAPTER ${['I', 'II', 'III'][n - 1]}.\n${t}\n\n${Array.from({ length: 6 }, (_, k) => para(`${n}${k}`, w)).join('\n\n')}`
const book = (title, w) => `${title}\n\nA novel, for the probe.\n\nContents\n\nI. The Wall\nII. The Bell\nIII. The Dusk\n\n\n${[chapter(1, 'The Wall', w), chapter(2, 'The Bell', w), chapter(3, 'THE DUSK', w)].join('\n\n\n')}\n\nTHE END\n`
const [split] = await up([['The Lamp Keeper.txt', book('THE LAMP KEEPER', 'Line')]], { background: '1' }, 'manuscript')
const chapters = split.parts.filter(p => /-ch-(?!000)\d{3}/.test(p.filename))
const front = split.parts.filter(p => /-ch-000/.test(p.filename))
check('a split book: every chapter is Works (draft), the front matter World',
  [split.status, chapters.length >= 3, chapters.every(p => p.type === 'works' && p.work_state === 'draft'), front.map(p => [p.type, p.work_state])], ['split', true, true, [['world', null]]])
const [splitNotes] = await up([['The Salt Road.txt', book('THE SALT ROAD', 'Verse')]], { background: '1', type: 'notes' }, 'manuscript as notes')
check('a split book uploaded as Notes: every part is Notes, none extracted', [splitNotes.parts.every(p => p.type === 'notes' && p.extraction === null), splitNotes.parts.length >= 4], [true, true])

// /write Save: a new written document (default by its kind; or as chosen), and an edit (a new version keeps the type).
const draft = async (body) => ok(await a('/api/drafts', { method: 'POST', body }), 'draft')
const saveDraft = async (id, body = {}) => ok(await a(`/api/drafts/${id}/save`, { method: 'POST', body }), 'save draft')
const w1 = await saveDraft((await draft({ title: `Written scene ${run}`, kind: 'scene', content: 'Leya waits by the lighthouse until the fog lifts.' })).id)
check('Save to story: a written scene is Works (draft)', [w1.type, w1.work_state, typeOf(w1.document_id)], ['works', 'draft', ['works', 'draft']])
const w2 = await saveDraft((await draft({ title: `Written rules ${run}`, kind: 'lore', content: 'No ship leaves the harbour while the tide bell rings.' })).id, { type: 'world' })
check('Save to story as World', [w2.type, w2.work_state, typeOf(w2.document_id)], ['world', null, ['world', null]])
const character = await saveDraft((await draft({ title: 'The keeper', content: 'Leya grew up by the old harbour wall.' })).id, { type: 'world', kind: 'character' })
check('Save to story sets a World label', labelsOf(character.document_id), [['character', 'person']])
const edit = await draft({ document_id: w1.document_id })
ok(await a(`/api/drafts/${edit.id}`, { method: 'PUT', body: { content: 'Leya waits by the lighthouse until the fog lifts at dawn.' } }), 'edit draft')
const w4 = await saveDraft(edit.id, { type: 'research' })
check('a written new version keeps Works (draft)', [w4.version, w4.type, w4.work_state, typeOf(w4.document_id)], [2, 'works', 'draft', ['works', 'draft']])

// Research promote: the basis document is Research.
const QUESTION = 'How far does Europa orbit from Jupiter, and what is the one-way light delay from Earth to Europa at 628 million km?'
const ans = ok(await a('/api/research', { method: 'POST', body: { question: QUESTION } }), 'recorded research')
const note = ok(await a(`/api/research/${ans.noteIds[0]}`), 'note')
const prom = ok(await a(`/api/research/${note.id}/promote`, { method: 'POST', body: { as: 'rule', subject: 'Earth–Europa signals', statement: 'A message between Earth and Europa takes about 35 minutes one way.', quote: note.answer.split(/(?<=[.!?])\s+/)[0] } }), 'promote')
check('research promote: its basis document is Research (a reference source)', [typeOf(prom.document_id), rowsOf(prom.document_id)[0].role], [['research', null], 'reference'])

// Recording: Works (draft), like a scene. Needs ffprobe/ffmpeg (as the voice probe); without them this step is skipped.
if (spawnSync('ffprobe', ['-version']).status === 0) {
  const f = new FormData()
  f.append('file', new Blob([readFileSync(new URL('../public/samples/harl-crier-take.wav', import.meta.url))]), 'harl-crier-take.wav')
  const rec = ok(await a('/api/recordings', { method: 'POST', form: f }), 'recording').results[0]
  check('a recording\'s transcript is Works (draft)', [rec.status, rec.type, typeOf(rec.document_id)], ['imported', 'works', ['works', 'draft']])
} else console.log('SKIP recording path: ffprobe is not installed here (the voice probe has the same requirement)')

// MCP: only the supported actions accept type, state and label. Legacy role writes stay forbidden.
const call = await mcp(a, 'Types agent')
const docCount = async () => ok(await a('/api/documents?archived=1'), 'docs').length
const before = await docCount()
for (const [tool, args, label] of [
  ['ct_document', { action: 'import', filename: `agent-state-${run}.md`, text: 'An agent says this is finished.', work_state: 'finished' }, 'import with work_state'],
  ['ct_document', { action: 'import', filename: 'wrong.md', text: 'State without a chapter.', state: 'finished' }, 'state without type'],
  ['ct_document', { action: 'write', title: 'Wrong', content: 'A label on Notes.', type: 'notes', label: 'character' }, 'write with label on Notes'],
  ['ct_library', { action: 'set_type', documents: ['S02-bell.md'], kind: 'character' }, 'ct_library set_type naming only a kind'],
  ['ct_library', { action: 'set_type', documents: ['S02-bell.md'], type: 'world', state: 'published' }, 'state on World'],
  ['ct_library', { action: 'organise', documents: ['S02-bell.md'], type: 'notes' }, 'ct_library organise naming a type'],
]) check(`MCP ${label}: invalid input`, (await call(tool, args)).data.error?.code, 'BAD_INPUT')
for (const [tool, args] of [
  ['ct_document', { action: 'import', filename: `agent-role-${run}.md`, text: 'An agent says this is canon.', role: 'canon' }],
  ['ct_library', { action: 'set_role', documents: ['S02-bell.md'], role: 'reference' }],
  ['ct_library', { action: 'set_role' }],
]) check(`MCP ${tool} ${args.action}: legacy role refused`, refusedType(await call(tool, args)), [true, 'FORBIDDEN', 'LEGACY_ROLE'])
for (const action of ['merge', 'unmerge']) {
  const r = await call('ct_entity', { action })
  check(`MCP ct_entity ${action}: human-only guard retained before argument validation`, [r.isError, r.data.error?.code, r.data.error?.human_only], [true, 'FORBIDDEN', true])
}
// ct_research promote makes a basis document: naming a type, a state or a role there is refused the same way (c180r), before the
// route runs, so no basis document and no candidate. A fresh note (no basis document yet) shows nothing was made.
const ans2 = ok(await a('/api/research', { method: 'POST', body: { question: QUESTION } }), 'recorded research 2')
const note2 = ok(await a(`/api/research/${ans2.noteIds[0]}`), 'note 2')
const promArgs = { action: 'promote', note_id: note2.id, as: 'fact', subject: 'Europa', statement: 'Europa orbits Jupiter.', quote: note2.answer.split(/(?<=[.!?])\s+/)[0] }
const factCount = () => db().prepare('select count(*) n from facts where origin = ?').get(`research:${note2.id}`).n
for (const [k, v] of [['type', 'world'], ['work_state', 'finished'], ['role', 'canon']])
  check(`MCP ct_research promote with ${k}: refused`, (await call('ct_research', { ...promArgs, [k]: v })).data.error?.code, k === 'role' ? 'FORBIDDEN' : 'BAD_INPUT')
check('the refused promotes made no basis document and no candidate', [db().prepare('select document_id from research_notes where id = ?').get(note2.id).document_id, factCount()], [null, 0])
const dr = ok(await a('/api/drafts', { method: 'POST', body: { title: `Agent draft ${run}`, content: 'Drafted for an agent.' } }), 'draft for agent')
check('none of those stored a document', await docCount(), before)
const typedDraft = await call('ct_draft', { action: 'save', draft_id: dr.id, type: 'chapter', state: 'published' })
check('MCP ct_draft save with a type', [typedDraft.data.type_text, typeOf(typedDraft.data.document_id)], ['Scene · published', ['works', 'published']])
const typedImport = await call('ct_document', { action: 'import', filename: `agent-typed-${run}.md`, text: 'An agent says this is canon.', type: 'chapter' })
check('MCP import with a type', typedImport.data.type_text, 'Scene · draft')
const typedWrite = await call('ct_document', { action: 'write', title: `Agent typed ${run}`, content: 'Typed by an agent.', type: 'world' })
check('MCP write with a type', typedWrite.data.type_text, 'World')
const switched = await call('ct_library', { action: 'set_type', documents: [typedWrite.data.document_id], type: 'notes' })
check('MCP set_type without candidates', switched.data.changed[0].type_text, 'Notes')
const requested = await call('ct_document', { action: 'import', filename: 'S02-bell.md', text: '# Bell\\n\\nOdo rings it thrice.\\n', type: 'notes' })
check('MCP import requesting another type keeps the existing one', [requested.data.version, requested.data.type_text], [3, 'Scene · finished'])
check('S02 is still Works finished', typeOf(fin.document_id), ['works', 'finished'])
// Review of c219: set_type chapter without a state keeps the document's state (as the web control does), and a field an older
// agent adds that the tool doesn't know is ignored, not an error.
const kept = await call('ct_library', { action: 'set_type', documents: [fin.document_id], type: 'chapter', note_from_agent: 'keep it' })
check('MCP set_type chapter without a state keeps finished; unknown fields ignored', [kept.isError ?? false, typeOf(fin.document_id)], [false, ['works', 'finished']])
const agentNew = await call('ct_document', { action: 'import', filename: `agent-${run}.md`, text: '# Agent notes\n\nHarbour cranes date from the second age.\n' })
check('MCP import of a new document lands as Notes (no extraction)', [agentNew.isError, agentNew.data.type, agentNew.data.work_state, agentNew.data.extraction, typeOf(agentNew.data.document_id)], [false, 'notes', null, null, ['notes', null]])
const agentScene = await call('ct_document', { action: 'import', filename: `S09-agent-${run}.md`, text: '# Agent scene\n\nThe ferry leaves at dawn.\n' })
check('even a scene-named file from an agent is Notes', [agentScene.data.type, agentScene.data.role], ['notes', 'reference'])
const agentWrite = await call('ct_document', { action: 'write', title: `Agent written ${run}`, content: 'Written by an agent about the ferry.' })
check('MCP write of a new document lands as Notes', [agentWrite.isError, agentWrite.data.type, typeOf(agentWrite.data.document_id)], [false, 'notes', ['notes', null]])
const agentDraft = await call('ct_draft', { action: 'create', title: `Agent draft two ${run}`, content: 'Another agent draft about the bell.' })
const agentSaved = await call('ct_draft', { action: 'save', draft_id: agentDraft.data.id })
check('MCP ct_draft save of a new document lands as Notes', [agentSaved.isError, agentSaved.data.type, typeOf(agentSaved.data.document_id)], [false, 'notes', ['notes', null]])
const agentV4 = await call('ct_document', { action: 'import', filename: 'S02-bell.md', text: '# Bell\n\nOdo rings the bell at noon, at dusk and at midnight.\n' })
check('an agent\'s new version of a Works document keeps Works finished (and is extracted)', [agentV4.isError, agentV4.data.version, agentV4.data.type, agentV4.data.work_state, agentV4.data.extraction?.status, typeOf(fin.document_id)], [false, 4, 'works', 'finished', 'queued', ['works', 'finished']])
const agentW = await call('ct_document', { action: 'write', document: w2.document_id, content: 'No ship leaves the harbour while the tide bell rings, not even the ferry.' })
check('an agent\'s written version of a World document keeps World', [agentW.isError, agentW.data.version, agentW.data.type], [false, 2, 'world'])
// Item 4: kind on existing documents is refused BAD_INPUT pointing to ct_library set_type; new documents keep accepting it.
const tools = await call.listTools()
check('MCP schemas describe kind refusal on existing docs and label "none" on ct_library', [
  /ct_library set_type/.test(tools.find(t => t.name === 'ct_document').inputSchema.properties.kind.description),
  /ct_library set_type/.test(tools.find(t => t.name === 'ct_draft').inputSchema.properties.kind.description),
  tools.find(t => t.name === 'ct_library').inputSchema.properties.label.enum.includes('none'),
], [true, true, true])
for (const [tool, args, label] of [
  ['ct_document', { action: 'import', document: fin.document_id, filename: `rev-${run}.md`, text: 'Updated text.', kind: 'lore' }, 'import existing by document with kind'],
  ['ct_document', { action: 'import', filename: 'S02-bell.md', text: 'Updated bell text.', kind: 'lore' }, 'import existing by filename with kind'],
  ['ct_document', { action: 'write', document: w2.document_id, content: 'Updated world text.', kind: 'lore' }, 'write existing with kind'],
  ['ct_draft', { action: 'create', document: w2.document_id, kind: 'lore' }, 'draft create on existing with kind'],
]) {
  const r = await call(tool, args)
  check(`MCP ${label} refused BAD_INPUT`, [r.isError, r.data.error?.code, /ct_library set_type/.test(r.data.error?.message ?? '')], [true, 'BAD_INPUT', true])
}
const editDr = await call('ct_draft', { action: 'create', document: w2.document_id })
for (const [args, label] of [
  [{ action: 'update', draft_id: editDr.data.id, kind: 'lore', content: 'Edited draft text.' }, 'draft update on existing with kind'],
  [{ action: 'save', draft_id: editDr.data.id, kind: 'lore' }, 'draft save on existing with kind'],
]) {
  const r = await call('ct_draft', args)
  check(`MCP ${label} refused BAD_INPUT`, [r.isError, r.data.error?.code, /ct_library set_type/.test(r.data.error?.message ?? '')], [true, 'BAD_INPUT', true])
}
await call('ct_draft', { action: 'delete', draft_id: editDr.data.id })
check('MCP new import with kind still accepted', (await call('ct_document', { action: 'import', filename: `kind-new-${run}.md`, text: 'Brand new with kind.', kind: 'lore' })).isError, false)
check('MCP new write with kind still accepted', (await call('ct_document', { action: 'write', title: `Kind new write ${run}`, content: 'Brand new written with kind.', kind: 'lore' })).isError, false)
const kindDr = await call('ct_draft', { action: 'create', title: `Kind new draft ${run}`, kind: 'lore', content: 'Brand new draft with kind.' })
check('MCP new draft create/update/save with kind still accepted', [
  kindDr.isError,
  (await call('ct_draft', { action: 'update', draft_id: kindDr.data.id, kind: 'lore', content: 'Updated brand new draft.' })).isError,
  (await call('ct_draft', { action: 'save', draft_id: kindDr.data.id, kind: 'lore' })).isError,
], [false, false, false])
const agentSplit = await call('ct_document', { action: 'import', filename: 'The Tide Book.txt', text: book('THE TIDE BOOK', 'Wave'), split: true })
check('an agent\'s split book: every new part is Notes', [agentSplit.isError, agentSplit.data.parts?.every(p => p.type === 'notes')], [false, true])
await settled(a, [agentV4.data.document_id])

// MCP reads the type.
const listed = await call('ct_list_documents', { type: 'works', work_state: 'finished' })
check('ct_list_documents filters by type and state', listed.data.documents.map(d => [d.file, d.type, d.work_state]), [['S02-bell.md', 'works', 'finished']])
check('ct_list_documents gives every document its type', (await call('ct_list_documents', { limit: 100 })).data.documents.every(d => TYPES.includes(d.type) && (d.type === 'works') === STATES.includes(d.work_state)), true)
check('ct_document history reads it', [(await call('ct_document', { action: 'history', document: 'S02-bell.md' })).data.type, (await call('ct_document', { action: 'history', document: 'S02-bell.md' })).data.work_state], ['works', 'finished'])
const lib = ok(await a('/api/library'), 'library')
const docsNow = ok(await a('/api/documents?archived=1'), 'docs')
const counted = Object.fromEntries(TYPES.map(t => [t, docsNow.filter(d => d.type === t).length]))
check('the Library counts types like its rows', lib.types, counted)
check('the Library and MCP agree on every document\'s type', (await call('ct_list_documents', { limit: 100 })).data.documents.map(d => [d.id, d.type, d.work_state]).sort(),
  docsNow.filter(d => !d.archived_at).map(d => [d.id, d.type, d.work_state]).sort())

// ---------------------------------------------------------------- 2. Samples and the guest copy
const p2 = await project('Broken Tide (types probe)')
ok(await a('/api/demo/load', { method: 'POST' }), 'Broken Tide load')
const bt = ok(await a('/api/documents'), 'bt docs')
check('Broken Tide: scenes are Works finished, the rest World', bt.map(d => [d.name, d.type, d.work_state]).sort(),
  bt.map(d => [d.name, /^S\d/.test(d.name) ? 'works' : 'world', /^S\d/.test(d.name) ? 'finished' : null]).sort())
const pLr = await project('Lantern Row (types probe)')
ok(await a('/api/demo/load', { method: 'POST', body: { set: 'lantern-row' } }), 'Lantern Row load')
check('Lantern Row: scenes Works finished, the guide World', ok(await a('/api/documents'), 'lr docs').map(d => [d.name, d.type, d.work_state]).sort(),
  [['S1-the-curfew.md', 'works', 'finished'], ['S2-the-bell.md', 'works', 'finished'], ['lantern-row-guide.md', 'world', null]])
const guest = client()
ok(await guest('/api/auth/guest', { method: 'POST' }), 'guest demo')
const gp = ok(await guest('/api/me'), 'guest me').projects.map(p => p.id)
projects.push(...gp)
{
  const d = db()
  const rows = d.prepare(`select project_id, name, kind, type, work_state, role from documents where project_id in (select value from json_each(?))`).all(JSON.stringify(gp))
  d.close()
  check('the guest copy: three projects, every document typed', [gp.length, rows.length > 50, rows.every(r => TYPES.includes(r.type))], [3, true, true])
  check('the guest copy: Works (finished) and World only, both kinds present', [rows.every(r => (r.type === 'works' ? r.work_state === 'finished' : r.type === 'world' && r.work_state === null)), rows.some(r => r.type === 'works'), rows.some(r => r.type === 'world')], [true, true, true])
  check('the guest copy: every scene of a sample with a manifest is Works', rows.filter(r => r.kind === 'scene' && r.type !== 'works' && !/^S\d/.test(r.name)).length, 0)
}

// ---------------------------------------------------------------- 3. Nothing but the person's route changes a type
ok(await a(`/api/projects/${p2.id}/switch`, { method: 'POST' }), 'back to Broken Tide')
const byName = n => bt.find(d => d.name === n)
const s04 = byName('S04.md')
const chars = byName('characters.md')
const folder = ok(await a('/api/library/folders', { method: 'POST', body: { name: 'Act 1' } }), 'folder')
const org = body => a('/api/library/organise', { method: 'POST', body: { document_ids: [s04.id], ...body } })
for (const [body, label] of [[{ folder_id: folder.id }, 'moving it into a folder'], [{ folder_id: null }, 'moving it back'], [{ title: 'Renamed scene' }, 'renaming it'],
  [{ kind: 'lore' }, 'changing its kind'], [{ archived: true }, 'archiving it'], [{ archived: false }, 'unarchiving it'], [{ folder_id: folder.id, type: 'notes' }, 'organise with a stray type field']]) {
  ok(await org(body), label)
  check(`${label} keeps its type`, typeOf(s04.id), ['works', 'finished'])
}
const tl = ok(await a('/api/timelines', { method: 'POST', body: { name: `Branch ${run}`, branch_point: 'D2' } }), 'timeline')
ok(await a('/api/library/timeline', { method: 'POST', body: { document_ids: [s04.id], timeline_id: tl.id } }), 'timeline move')
check('a timeline move keeps its type', typeOf(s04.id), ['works', 'finished'])
ok(await a(`/api/documents/${s04.id}/extract`, { method: 'POST' }), 're-extract')
check('re-extraction (the AI reading it, kind included) keeps its type', typeOf(s04.id), ['works', 'finished'])
// A viewer cannot change a type. An agent cannot close pending candidates.
const v = await account('Vic')
const link = ok(await a('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), 'viewer invite')
ok(await v(`/api/invites/${link.token}/accept`, { method: 'POST' }), 'viewer joins')
ok(await v(`/api/projects/${p2.id}/switch`, { method: 'POST' }), 'viewer opens Broken Tide')
check('a viewer: the type route is 403', (await v('/api/library/type', { method: 'POST', body: { document_ids: [s04.id], type: 'notes' } })).status, 403)
check('a viewer: the role alias is 403', (await v('/api/library/role', { method: 'POST', body: { document_ids: [s04.id], role: 'reference' } })).status, 403)
check('a viewer reads the type', ok(await v('/api/documents'), 'viewer docs').find(d => d.id === s04.id)?.type, 'works')
const btCall = await mcp(a, 'Types agent (Broken Tide)')
check('an agent: ct_library set_type would close pending candidates', refusedType(await btCall('ct_library', { action: 'set_type', documents: ['S04.md'], type: 'notes' })), [true, 'FORBIDDEN', 'TYPE_CHANGE_CLOSES_CANDIDATES'])
check('after all of that S04 is still Works finished', typeOf(s04.id), ['works', 'finished'])
check('bad type on the route is 400', (await a('/api/library/type', { method: 'POST', body: { document_ids: [s04.id], type: 'canon' } })).status, 400)
check('a state with World is 400', (await a('/api/library/type', { method: 'POST', body: { document_ids: [s04.id], type: 'world', work_state: 'draft' } })).status, 400)

// ---------------------------------------------------------------- 4. The person's route
// Hidden old kind: S04 is Works finished with kind "lore" (organised above); Works finished is unchanged, a real state change tidies kind.
const s04NoopPreview = ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s04.id], type: 'works', work_state: 'finished', preview: true } }), 's04 hidden-kind noop preview')
check('Works(kind=lore) -> Works finished previews as unchanged', [s04NoopPreview.changing, s04NoopPreview.unchanged], [0, 1])
check('Works(kind=lore) -> Works finished changes nothing', ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s04.id], type: 'works', work_state: 'finished' } }), 's04 hidden-kind noop').documents, 0)
const s04Tidy = ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s04.id], type: 'works', work_state: 'published' } }), 's04 state change tidies kind')
check('real state change on Works(kind=lore) tidies kind to scene', [s04Tidy.documents, typeOf(s04.id), rowsOf(s04.id)[0].kind], [1, ['works', 'published'], 'scene'])
const pendingOf = async id => ok(await a(`/api/facts?status=pending&doc=${id}`), 'pending')
// Works state only: no role change, nothing closed, nothing read again.
const s05 = byName('S05.md')
const s05Pending = (await pendingOf(s05.id)).length
const pubPreview = ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s05.id], type: 'works', work_state: 'published', preview: true } }), 'publish preview')
check('preview: one changes, no role change, nothing closed or read', [pubPreview.changing, pubPreview.role_changing, pubPreview.closing, pubPreview.reading, pubPreview.types.works], [1, 0, 0, 0, 1])
const pub = ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s05.id], type: 'works', work_state: 'published' } }), 'publish')
check('Works finished → published: switched, no extraction', pub.changed.map(c => [c.type_from, c.state_from, c.type_to, c.state_to, c.from, c.to, c.outcome, c.extraction ?? null]), [['works', 'finished', 'works', 'published', 'canon', 'canon', 'switched', null]])
check('its pending candidates stay', (await pendingOf(s05.id)).length, s05Pending)
check('every version row follows', typeOf(s05.id), ['works', 'published'])
// Works → Notes: c168's switch to reference closes pending candidates; audited type_set and role_set.
const s06 = byName('S06.md')
const s06Pending = (await pendingOf(s06.id)).length
assert.ok(s06Pending > 0, 'S06 has pending candidates')
const notesPreview = ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s06.id, s05.id], type: 'notes', preview: true } }), 'notes preview')
const toNotes = ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s06.id, s05.id], type: 'notes', unpublish: true, reason: 'Moving published scene to notes in probe.' } }), 'to notes')
check('preview = result: two documents to Notes, the pending candidates closed', [notesPreview.changing, notesPreview.role_changing, notesPreview.closing, toNotes.documents, toNotes.closed], [2, 2, toNotes.closed, 2, s06Pending + s05Pending])
check('nothing pending cites them', [(await pendingOf(s06.id)).length, (await pendingOf(s05.id)).length], [0, 0])
check('both Notes, no state', [typeOf(s06.id), typeOf(s05.id)], [['notes', null], ['notes', null]])
const audit = ok(await a('/api/audit'), 'audit')
check('audited document.type_set per document', audit.filter(e => e.event_type === 'document.type_set' && e.detail.switch_id === toNotes.switch_id).map(e => [e.detail.type_from, e.detail.type_to, e.detail.role_from, e.detail.role_to]).sort(),
  [['works', 'notes', 'canon', 'reference'], ['works', 'notes', 'canon', 'reference']])
check('and document.role_set, since the role changed', audit.filter(e => e.event_type === 'document.role_set' && e.detail.switch_id === toNotes.switch_id).length, 2)
check('the state-only switch wrote no role_set', audit.filter(e => e.event_type === 'document.role_set' && e.detail.switch_id === pub.switch_id).length, 0)
check('a re-extract of a Notes document is 409 DOCUMENT_IS_REFERENCE', (await a(`/api/documents/${s06.id}/extract`, { method: 'POST' })).data.statusMessage, 'DOCUMENT_IS_REFERENCE')
// Notes → World: read again (queued).
const toWorld = ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s06.id], type: 'world' } }), 'to world')
check('Notes → World reads it again', toWorld.changed.map(c => [c.type_to, c.to, c.outcome, c.extraction?.status]), [['world', 'canon', 'queued', 'queued']])
await settled(a, [s06.id])
check('its candidates come back', (await pendingOf(s06.id)).length, s06Pending)
// A World label alone is visible, previewed, audited and leaves the role and pending candidates untouched.
const setLabel = (fields, preview = false) => a('/api/library/type', { method: 'POST', body: { document_ids: [s06.id], preview, ...fields } })
for (const fields of [{ kind: 'quest' }, { kind: null }, { type: 'world', kind: 'recording' }, { type: 'world', kind: 'scene' }, { type: 'notes', kind: 'quest' }, { type: 'notes', kind: null }, { type: 'works', kind: 'other' }, { type: 'works', kind: null }]) {
  for (const preview of [true, false]) {
    const r = await setLabel(fields, preview)
    check(`invalid label ${fields.type}/${fields.kind} preview=${preview}`, [r.status, r.data.statusMessage], [400, 'BAD_KIND'])
  }
}
const worldLabel = { type: 'world', kind: 'quest' }
const labelPreview = ok(await setLabel(worldLabel, true), 'label preview')
check('label-only preview changes one, closes and reads nothing', [labelPreview.changing, labelPreview.role_changing, labelPreview.closing, labelPreview.reading], [1, 0, 0, 0])
check('preview left kind alone', rowsOf(s06.id)[0].kind, 'scene')
const relabel = ok(await setLabel(worldLabel), 'change label')
check('label-only change switches, without extraction', relabel.changed.map(c => [c.outcome, c.read, c.closed, c.kind_from, c.kind_to]), [['switched', false, 0, 'scene', 'quest']])
check('World keeps a label when none is specified', ok(await setLabel({ type: 'world' }), 'keep label').documents, 0)
check('label stored and candidates kept', [labelsOf(s06.id), (await pendingOf(s06.id)).length], [[['quest', 'person']], s06Pending])
const labelAudit = ok(await a('/api/audit'), 'label audit').filter(e => e.detail.switch_id === relabel.switch_id)
check('one type audit without a role audit', labelAudit.map(e => [e.event_type, e.detail.kind_from, e.detail.kind_to]), [['document.type_set', 'scene', 'quest']])
// Clearing a World label: kind: null stores neutral scene as a person's choice, without closing or re-reading.
const clearPreview = ok(await setLabel({ type: 'world', kind: null }, true), 'clear label preview')
check('clear-label preview changes one, closes and reads nothing', [clearPreview.changing, clearPreview.role_changing, clearPreview.closing, clearPreview.reading], [1, 0, 0, 0])
const cleared = ok(await setLabel({ type: 'world', kind: null }), 'clear label')
check('clear-label switches to plain World without extraction', cleared.changed.map(c => [c.outcome, c.read, c.closed, c.kind_from, c.kind_to]), [['switched', false, 0, 'quest', 'scene']])
check('cleared label stored as scene by person and candidates kept', [labelsOf(s06.id), (await pendingOf(s06.id)).length], [[['scene', 'person']], s06Pending])
check('clearing an already plain World document changes nothing', ok(await setLabel({ type: 'world', kind: null }), 'clear noop').documents, 0)
// MCP ct_library set_type: label "none" clears a World label, omitted keeps it, non-World refuses "none".
ok(await setLabel(worldLabel), 're-apply quest for MCP clear')
const mcpKeep = await btCall('ct_library', { action: 'set_type', documents: [s06.id], type: 'world' })
check('MCP set_type world without label keeps existing label', [mcpKeep.isError, mcpKeep.data.documents, rowsOf(s06.id)[0].kind], [false, 0, 'quest'])
const mcpClear = await btCall('ct_library', { action: 'set_type', documents: [s06.id], type: 'world', label: 'none' })
check('MCP set_type world label=none clears the World label', [mcpClear.isError, mcpClear.data.changed[0].type_text, labelsOf(s06.id)], [false, 'World', [['scene', 'person']]])
check('MCP set_type notes label=none is refused', (await btCall('ct_library', { action: 'set_type', documents: [s06.id], type: 'notes', label: 'none' })).data.error?.code, 'BAD_INPUT')
// World → Works without a state starts as a draft.
const toWorks = ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s06.id], type: 'works' } }), 'to works')
check('World → Works starts as a draft, no role change', toWorks.changed.map(c => [c.type_to, c.state_to, c.outcome]), [['works', 'draft', 'switched']])
check('setting Works restores the scene kind', labelsOf(s06.id), [['scene', 'person']])
check('setting the type it has changes nothing', ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s06.id], type: 'works' } }), 'noop').documents, 0)
// The c168 role route is an alias: reference = Notes; canon = Works for a scene, World otherwise.
const roleRef = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [chars.id], role: 'reference' } }), 'role alias reference')
check('role alias: reference = Notes', [roleRef.role, roleRef.changed.map(c => [c.type_to, c.from, c.to]), typeOf(chars.id)], ['reference', [['world', 'canon', 'reference']].map(([, f, t]) => ['notes', f, t]), ['notes', null]])
const roleBack = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [chars.id, s05.id], role: 'canon' } }), 'role alias canon')
check('role alias: canon = World for lore, Works (draft) for a scene', roleBack.changed.map(c => [c.id, c.type_to, c.state_to]).sort(), [[chars.id, 'world', null], [s05.id, 'works', 'draft']].sort())
check('role alias audits the type too', ok(await a('/api/audit'), 'audit').some(e => e.event_type === 'document.type_set' && e.detail.switch_id === roleBack.switch_id && e.detail.via === 'role'), true)
await settled(a, [chars.id, s05.id])

// ---------------------------------------------------------------- 5. Facts carry their source's type and state (latest version)
// A timed one, so ct_get_timeline lists it (its brief source is checked below).
const canonOne = (await pendingOf(byName('S07.md').id)).find(f => f.evidence.some(e => e.verified) && f.t_from != null)
assert.ok(canonOne, 'S07 has a timed verified pending candidate (Broken Tide recording)')
ok(await a(`/api/facts/${canonOne.id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept one')
const s07 = byName('S07.md')
const srcOf = async () => ok(await a('/api/facts?status=canon'), 'canon').find(f => f.id === canonOne.id).evidence.find(e => e.verified).source
check('/api/facts: evidence carries source { document_id, title, type, work_state }', await srcOf(), { document_id: s07.id, title: s07.title, type: 'works', work_state: 'finished' })
ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [s07.id], type: 'works', work_state: 'published' } }), 'S07 published')
check('the source follows the document\'s type now (derived, not stored on the fact)', (await srcOf()).work_state, 'published')
// A newer version: the source is the latest version (its id), even for evidence citing v1.
const s07v2 = (await up([['S07.md', `${sample('S07.md')}\nThe gulls circle the bell tower.\n`]], {}, 'S07 v2'))[0]
check('a new version keeps published', [s07v2.version, s07v2.type, s07v2.work_state], [2, 'works', 'published'])
const srcAfter = await srcOf()
check('evidence citing v1 reads its source from the latest version', [srcAfter.document_id, srcAfter.type, srcAfter.work_state], [s07v2.document_id, 'works', 'published'])
// v2 still holds the quote, so the import re-pinned the citation there (c181): the current row cites v2, the v1 row stays as history.
// Each keeps the id of the version it cites; source always names the latest.
const factAfter = ok(await a('/api/facts?status=canon'), 'canon').find(f => f.id === canonOne.id)
const evAfter = factAfter.evidence.find(e => e.verified)
const evV1 = factAfter.evidence_history.find(e => e.verified)
check('/api/facts: the quote keeps the cited version\'s id (v2 re-pinned, v1 as history), source names the latest',
  [evAfter.document_id, evAfter.source.document_id, evV1?.document_id, evV1?.source.document_id], [s07v2.document_id, s07v2.document_id, s07.id, s07v2.document_id])
const entities = ok(await a('/api/entities'), 'entities')
const ent = (Array.isArray(entities) ? entities : entities.entities ?? []).find(e => e.name === canonOne.subject) ?? null
if (ent) {
  const page = ok(await a(`/api/entities/${ent.id}`), 'entity page')
  const ev = page.facts.find(f => f.id === canonOne.id)?.evidence.find(e => e.verified)
  check('/api/entities/<id>: facts carry the same source', [ev?.source?.type, ev?.source?.work_state], ['works', 'published'])
} else console.log(`note: no wiki page named ${canonOne.subject}; the entity page check uses ct_get_entity only`)
const mcpFact = await btCall('ct_get_fact', { fact_id: canonOne.id })
check('MCP ct_get_fact: evidence carries the source', [mcpFact.data.evidence[0]?.source?.type, mcpFact.data.evidence[0]?.source?.work_state, mcpFact.data.evidence[0]?.source?.document_id], ['works', 'published', s07v2.document_id])
check('MCP ct_get_fact: the quote keeps the cited version\'s id (current on v2, the v1 citation as history with the latest as source)',
  [mcpFact.data.evidence[0]?.document_id, mcpFact.data.evidence_history?.[0]?.document_id, mcpFact.data.evidence_history?.[0]?.source?.document_id], [s07v2.document_id, s07.id, s07v2.document_id])
// The one-line source of lists (brief: ct_get_timeline, ct_check_facts): the cited id with the quote, the latest in source.source,
// never the cited id beside the latest version's title and type (c180r).
const tlMcp = await btCall('ct_get_timeline', { entity: canonOne.subject })
const tlEvent = tlMcp.isError ? null : tlMcp.data.events.find(e => e.fact_id === canonOne.id)
check('MCP ct_get_timeline: the quote keeps the cited id, source.source is the latest version',
  [tlEvent?.source?.document_id, tlEvent?.source?.source?.document_id, tlEvent?.source?.source?.title, tlEvent?.source?.source?.type, tlEvent?.source?.source?.work_state],
  [s07v2.document_id, s07v2.document_id, s07v2.title ?? s07.title, 'works', 'published'])
// v3 drops the cited quote: the fact keeps citing v2 (where its quote still is, support lost on v3), source.source names v3.
// This tells the cited id from "always the latest" (a brief() that returned the latest id gives [v3, v3]; c181r3).
const citedQuote = evAfter.quote
const v2Text = `${sample('S07.md')}\nThe gulls circle the bell tower.\n`
assert.ok(v2Text.includes(citedQuote), 'the cited quote is in the S07 v2 text as stored')
const s07v3 = (await up([['S07.md', v2Text.split(citedQuote).join('')]], {}, 'S07 v3 without the quote'))[0]
check('S07 v3 is a new version that flags the fact', [s07v3.version, s07v3.support_lost_facts], [3, 1])
const tlV3 = await btCall('ct_get_timeline', { entity: canonOne.subject })
const tlV3Event = tlV3.isError ? null : tlV3.data.events.find(e => e.fact_id === canonOne.id)
check('MCP ct_get_timeline after v3 without the quote: cites v2, source.source is v3',
  [tlV3Event?.source?.document_id, tlV3Event?.source?.source?.document_id], [s07v2.document_id, s07v3.document_id])
const mcpEnt = await btCall('ct_get_entity', { entity: canonOne.subject })
check('MCP ct_get_entity: canon facts carry the source', mcpEnt.isError ? 'no page' : mcpEnt.data.canon.facts.find(f => f.id === canonOne.id)?.evidence[0]?.source?.type, mcpEnt.isError ? 'no page' : 'works')

// ---------------------------------------------------------------- 5b. A switch to Works/World with auto_extract off (card c203)
// Off: the type and role change, nothing is read (no extraction row, no model call, no candidate), the preview says reading 0 /
// not_read 1, the audit says reextract 'off', and such a switch is never half-done: not after another round trip, not after the
// setting is turned on. A new switch with it on reads.
{
  const pOff = await project('Switch, auto_extract off (types probe)', false)
  const offDoc = (await up([['S01.md', sample('S01.md')]], { type: 'notes' }, 'notes upload, auto_extract off'))[0]
  const callsOf = () => { const d = db(); try { return d.prepare('select count(*) n from model_calls where project_id = ?').get(pOff.id).n } finally { d.close() } }
  const nothingRead = async (label) => {
    await sleep(500)
    check(`${label}: no extraction row`, ok(await a('/api/extractions'), 'extractions').filter(r => r.document_id === offDoc.document_id).length, 0)
    check(`${label}: no model call`, callsOf(), 0)
    check(`${label}: no candidate`, ok(await a('/api/facts?status=pending'), 'pending').length, 0)
  }
  const toType = (type, preview = false) => a('/api/library/type', { method: 'POST', body: { document_ids: [offDoc.document_id], type, ...(preview && { preview: true }) } })
  const roleSets = async () => ok(await a('/api/audit'), 'audit').filter(e => e.event_type === 'document.role_set' && e.detail.filename === 'S01.md')
  await nothingRead('a Notes upload with auto_extract off')
  const offPreview = ok(await toType('world', true), 'off preview')
  check('off: the preview reads nothing and says what isn\'t read', [offPreview.changing, offPreview.role_changing, offPreview.reading, offPreview.not_read, offPreview.resuming], [1, 1, 0, 1, 0])
  const offSwitch = ok(await toType('world'), 'off switch')
  check('off: Notes → World switched, read: false, no extraction', offSwitch.changed.map(c => [c.from, c.to, c.type_to, c.outcome, c.read, c.extraction ?? null]), [['reference', 'canon', 'world', 'switched', false, null]])
  check('off: the type and role changed', [typeOf(offDoc.document_id), rowsOf(offDoc.document_id)[0].role], [['world', null], 'canon'])
  await nothingRead('off: after the switch to World')
  const firstSet = (await roleSets()).find(e => e.detail.switch_id === offSwitch.switch_id)
  check('off: document.role_set says reextract off', [firstSet?.detail.from, firstSet?.detail.to, firstSet?.detail.reextract], ['reference', 'canon', 'off'])
  check('off: document.type_set says it too', ok(await a('/api/audit'), 'audit').find(e => e.event_type === 'document.type_set' && e.detail.switch_id === offSwitch.switch_id)?.detail.reextract, 'off')
  // Never half-done: the same type again changes nothing and reads nothing.
  check('off: a preview of World again has nothing to change or resume', (({ changing, resuming, reading, not_read }) => ({ changing, resuming, reading, not_read }))(ok(await toType('world', true), 'again preview')), { changing: 0, resuming: 0, reading: 0, not_read: 0 })
  check('off: World again changes nothing', ok(await toType('world'), 'world again').changed, [])
  // Back to Notes, then World again: still nothing read.
  check('off: back to Notes switched', ok(await toType('notes'), 'to notes').changed.map(c => [c.to, c.outcome]), [['reference', 'switched']])
  const second = ok(await toType('world'), 'world again after notes')
  check('off: World again switched, read: false', second.changed.map(c => [c.to, c.outcome, c.read, c.extraction ?? null]), [['canon', 'switched', false, null]])
  await nothingRead('off: after Notes → World again')
  check('off: every switch to canon recorded reextract off', (await roleSets()).filter(e => e.detail.to === 'canon').map(e => e.detail.reextract), ['off', 'off'])
  // Turn auto_extract on: those switches are still not half-done (decided from what they recorded, not from the setting now).
  check('auto_extract turned on', ok(await a(`/api/projects/${pOff.id}`, { method: 'PATCH', body: { auto_extract: true } }), 'auto_extract on').auto_extract, true)
  const onSame = ok(await toType('world', true), 'on, same preview')
  check('on: a fresh preview of World counts no resuming', [onSame.changing, onSame.resuming, onSame.reading, onSame.not_read], [0, 0, 0, 0])
  const onWorks = ok(await toType('works', true), 'on, works preview')
  check('on: a preview of World → Works counts no resuming and reads nothing', [onWorks.changing, onWorks.role_changing, onWorks.resuming, onWorks.reading, onWorks.not_read], [1, 0, 0, 0, 0])
  const works = ok(await toType('works'), 'on, to works')
  check('on: World → Works switched without a read', works.changed.map(c => [c.type_to, c.outcome, c.read, c.extraction ?? null]), [['works', 'switched', false, null]])
  await nothingRead('on: after World → Works (an off switch is never resumed)')
  // A new switch with it on reads.
  ok(await toType('notes'), 'on, to notes')
  const onPreview = ok(await toType('world', true), 'on, world preview')
  check('on: the preview reads it', [onPreview.reading, onPreview.not_read], [1, 0])
  const onSwitch = ok(await toType('world'), 'on, to world')
  check('on: Notes → World queued, read: true', onSwitch.changed.map(c => [c.to, c.outcome, c.read, c.extraction?.status]), [['canon', 'queued', true, 'queued']])
  const [onRun] = await settled(a, [offDoc.document_id])
  check('on: the extraction finishes', onRun.status, 'done')
  check('on: the AI read it (model call, candidates)', [callsOf() > 0, ok(await a('/api/facts?status=pending'), 'pending').length > 0], [true, true])
  check('on: document.role_set says reextract true', (await roleSets()).find(e => e.detail.switch_id === onSwitch.switch_id)?.detail.reextract, true)
}

// ---------------------------------------------------------------- 6. The sweep: one valid type per document, everywhere the probe went
{
  const d = db()
  const rows = d.prepare(`select project_id, filename, type, work_state, role from documents where project_id in (select value from json_each(?))`).all(JSON.stringify(projects))
  const perDoc = d.prepare(`select project_id, filename, count(distinct coalesce(type, '?') || '/' || coalesce(work_state, '-')) n from documents
    where project_id in (select value from json_each(?)) group by project_id, filename having n > 1`).all(JSON.stringify(projects))
  d.close()
  check('sweep: every document row has a valid type', rows.filter(r => !TYPES.includes(r.type)).length, 0)
  check('sweep: a state only on Works, always on Works', rows.filter(r => (r.type === 'works') !== STATES.includes(r.work_state)).length, 0)
  check('sweep: the role its type implies', rows.filter(r => r.role !== (['works', 'world'].includes(r.type) ? 'canon' : 'reference')).length, 0)
  check('sweep: one type per document across its versions', perDoc.length, 0)
  console.log(`    (${rows.length} document rows in ${projects.length} projects)`)
}
console.log('library-types-probe: all checks passed')
process.exit(0)
