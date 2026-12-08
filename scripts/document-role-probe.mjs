// Document role probe (card c168): a document is a canon source (AI review reads it) or reference (research material: searchable,
// read by Research, never extracted). One rule everywhere a candidate can come from a document automatically.
//   Recorded mode (pnpm check's probe loop; it invites a viewer, so seats are raised):
//     node scripts/document-role-probe.mjs <url> <server cwd>/.data/storybible.db
//   Meta mode against scripts/meta-fake.mjs (a background extraction racing a switch; the calendar suggestion):
//     node scripts/document-role-probe.mjs <url> <db> <fake url>
// Recorded mode: Broken Tide (recorded extraction) in one project. An upload as reference stores no candidate and queues no
// extraction (a sample's own text, which would give candidates as a canon source), re-extract is 409 DOCUMENT_IS_REFERENCE and so
// is MCP ct_document extract; ct_library set_role is refused before any tool runs and a viewer gets 403. Switching a reviewed
// document to reference closes its pending candidates with the reason (one with a verified citation in another canon source
// stays pending; canon citing it stays canon; a person's rejection stays as it was), audited; Reopen works; switching back reads
// it again: closed candidates come back fresh, the rejection stands, no duplicates. Bulk over several documents (preview =
// result), a new version inherits the role (an agent naming one is TYPE_CHANGE_ON_WEB, c180), the palette search marks
// reference, Add fact still works on a reference document, and a review re-run skips reference documents. c168r: switching back
// two documents in one call (one with a finished background extraction) answers an outcome each; a document left half-done
// (canon, its reading never queued) is finished by a retry; reopening a role-closed candidate whose fresh twin is in Review is
// 409 ALREADY_IN_REVIEW; an MCP split import naming a role is refused TYPE_CHANGE_ON_WEB, one without stores every part as Notes.
// Meta mode also: a switch back during the critic step reads the document again after it; Research's search_reference tool
// returns the reference passage and its quote is verified (meta-fake's function call); a calendar suggestion whose reply lands
// after its document became reference stores nothing. c203: a switch to Works/World made with auto_extract off is never read by
// a re-read armed before it, a job queued before it (waiting for a slot, or being read) or a waiting calendar suggestion.
// The candidate with two citations gets its second (verified, word for word in another document) written straight into the
// database, as a recording's transcript adds one (extractInto), because recorded mode can't produce a second citation itself.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '')
const dbPath = process.argv[3]
const fake = process.argv[4]?.replace(/\/$/, '')
// restart-a | restart-b: a switch back whose job a restart cuts (the runner restarts the server between the two, same database).
const restartPhase = process.argv[5]
if (!dbPath) throw new Error('Usage: node scripts/document-role-probe.mjs <url> <db> [<fake url> [restart-a|restart-b]]')
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual).slice(0, 80)})`) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const sample = name => readFileSync(new URL(`../server/assets/broken-tide/docs/${name}`, import.meta.url), 'utf8')

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, { method, headers: form ? { cookie } : { 'content-type': 'application/json', cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const statePath = () => join(dirname(dbPath), 'document-role-restart.json')
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data }
async function account(name) {
  const c = client()
  const email = `${name.toLowerCase()}-${run}@document-role-probe.test`
  ok(await c('/api/auth/signup', { method: 'POST', body: { name, email, password: 'correct horse battery staple' } }), `sign up ${name}`)
  c.email = email
  return c
}
const form = (files, fields = {}) => {
  const f = new FormData()
  for (const [name, text] of files) f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  for (const [k, v] of Object.entries(fields)) f.append(k, v)
  return f
}
async function mcp(a, name) {
  const token = ok(await a('/api/agent-tokens', { method: 'POST', body: { name, level: 'full' } }), 'agent token')
  const c = new Client({ name: 'document-role-probe', version: '1.0.0' })
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
  return async (tool, args) => {
    const r = await c.callTool({ name: tool, arguments: args }, undefined, { timeout: 60_000 })
    return { isError: !!r.isError, data: JSON.parse(r.content[0].text) }
  }
}
// Waits until no extraction of these document ids is queued, reading or with the critic (done, failed, or not_run: c203).
async function settled(a, ids, ms = 60_000) {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(250)) {
    const rows = ok(await a('/api/extractions'), 'extractions').filter(r => ids.includes(r.document_id))
    if (rows.length >= ids.length && rows.every(r => ['done', 'failed', 'not_run'].includes(r.status))) return rows
  }
  throw new Error(`extraction of ${ids.join(', ')} did not finish`)
}
const pendingOf = async (a, docId) => ok(await a(`/api/facts?status=pending&doc=${docId}`), 'pending facts')
const norm = s => s.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?\s]+$/, '').trim()

if (restartPhase === 'restart-a') await restartA()
else if (restartPhase === 'restart-b') await restartB()
else if (fake) await metaPhase()
else await recordedPhase()
console.log('document-role-probe: all checks passed')
process.exit(0)

async function recordedPhase() {
  const a = await account('Ada')
  const studio = ok(await a('/api/studios', { method: 'POST', body: { name: 'Role Studio' } }), 'studio')
  const p2 = ok(await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Fresh (role probe)', studio_id: studio.id, medium: 'game' } }), 'project 2')
  const p1 = ok(await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Broken Tide (role probe)', studio_id: studio.id, medium: 'game' } }), 'project 1')

  // 1. Upload as reference: a sample's own text (recorded extraction gives it candidates as a canon source) stores none.
  ok(await a(`/api/projects/${p2.id}/switch`, { method: 'POST' }), 'switch to project 2')
  const refUp = ok(await a('/api/documents', { method: 'POST', form: form([['characters.md', sample('characters.md')]], { background: '1', role: 'reference' }) }), 'upload as reference').results[0]
  check('an upload as reference is stored as reference', [refUp.status, refUp.role], ['imported', 'reference'])
  check('a reference upload queues no extraction', refUp.extraction, null)
  await sleep(500)
  check('no extraction row for a reference document', ok(await a('/api/extractions'), 'extractions').some(r => r.document_id === refUp.document_id), false)
  check('a reference document gives no candidates', (await pendingOf(a, refUp.document_id)).length, 0)
  const re = await a(`/api/documents/${refUp.document_id}/extract`, { method: 'POST', body: { background: true } })
  check('re-extract of a reference document is 409 DOCUMENT_IS_REFERENCE', [re.status, re.data.statusMessage], [409, 'DOCUMENT_IS_REFERENCE'])
  check('the synchronous re-extract too', (await a(`/api/documents/${refUp.document_id}/extract`, { method: 'POST' })).data.statusMessage, 'DOCUMENT_IS_REFERENCE')
  const call2 = await mcp(a, 'Role agent (fresh)')
  const mx = await call2('ct_document', { action: 'extract', document: 'characters.md' })
  check('MCP ct_document extract of a reference is refused the same way', [mx.isError, mx.data.error?.reason], [true, 'DOCUMENT_IS_REFERENCE'])
  // Never extracted: switching it to a canon source reads it for the first time.
  const back = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [refUp.document_id], role: 'canon' } }), 'set as canon source')
  check('switch to canon queues an extraction', back.changed[0]?.extraction?.status, 'queued')
  const [firstRun] = await settled(a, [refUp.document_id])
  check('the first extraction of a document uploaded as reference finishes', firstRun.status, 'done')
  assert.ok((await pendingOf(a, refUp.document_id)).length > 0, 'candidates after the switch to canon')
  console.log('ok  a document uploaded as reference gives candidates once set as a canon source')

  // 1b. Switch back two documents in one call, one with a finished background extraction (c168r: a 500 after the first commit).
  const s01up = ok(await a('/api/documents', { method: 'POST', form: form([['S01.md', sample('S01.md')]], { background: '1' }) }), 'upload S01').results[0]
  await settled(a, [s01up.document_id])
  const pair = [refUp.document_id, s01up.document_id]
  const statementsOf = async ids => [...new Set((await Promise.all(ids.map(id => pendingOf(a, id)))).flat().map(f => norm(f.statement)))].sort()
  const pairBefore = await statementsOf(pair)
  assert.ok(pairBefore.length > 2, 'both documents have candidates')
  const pairRef = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: pair, role: 'reference' } }), 'pair to reference')
  check('two documents set as reference, an outcome each', [pairRef.documents, pairRef.changed.map(c => c.outcome)], [2, ['switched', 'switched']])
  check('their candidates are closed', (await statementsOf(pair)).length, 0)
  const pairBack = await a('/api/library/role', { method: 'POST', body: { document_ids: pair, role: 'canon' } })
  check('switching both back answers 200 with an outcome each', [pairBack.status, pairBack.data.changed?.map(c => [c.outcome, c.extraction?.status]), pairBack.data.failed], [200, [['queued', 'queued'], ['queued', 'queued']], 0])
  await settled(a, pair)
  check('both are read again: every closed candidate is back', await statementsOf(pair), pairBefore)

  // 1c. A document left half-done by a switch back that committed its role but never queued its reading (the c168r failure):
  // setting it as a canon source again finishes it.
  const s01Before = await statementsOf([s01up.document_id])
  ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [s01up.document_id], role: 'reference' } }), 'S01 to reference')
  {
    const db = new DatabaseSync(dbPath, { timeout: 5000 })
    // Role and library type are written together (card c180: the role follows the type), so the half-done state sets both.
    db.prepare(`update documents set role = 'canon', type = 'works', work_state = 'draft' where project_id = ? and filename = 'S01.md'`).run(p2.id)
    db.prepare('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)').run(`aud_${Math.random().toString(16).slice(2, 18).padEnd(16, '0')}`, 'document.role_set', 'document', s01up.document_id, 'probe', JSON.stringify({ filename: 'S01.md', from: 'reference', to: 'canon', reextract: true }), new Date().toISOString(), p2.id)
    db.close()
  }
  check('half-done: canon with nothing pending', (await statementsOf([s01up.document_id])).length, 0)
  const halfPreview = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [s01up.document_id], role: 'canon', preview: true } }), 'half-done preview')
  check('the preview counts it as one to read again', [halfPreview.changing, halfPreview.resuming, halfPreview.reading], [1, 1, 1])
  const resumed = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [s01up.document_id], role: 'canon' } }), 'retry half-done')
  check('a retry finishes it', resumed.changed.map(c => [c.outcome, c.extraction?.status]), [['resumed', 'queued']])
  await settled(a, [s01up.document_id])
  check('its candidates are back', await statementsOf([s01up.document_id]), s01Before)
  check('and nothing is left to finish', ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [s01up.document_id], role: 'canon', preview: true } }), 'preview after').changing, 0)

  // 1d. MCP split import of a reference book's new version (card c180: an agent never names a type or role): asking for canon
  // is refused TYPE_CHANGE_ON_WEB before anything is stored; without it every part keeps its document's type (Notes).
  const para = (n, w) => Array.from({ length: 6 }, (_, i) => `${w} ${n}.${i}: the keeper walked the north wall and counted the tides of the long grey harbour, one by one, until the lamp was lit and the bell rang over the water at dusk.`).join('\n\n')
  const chapter = (n, t, w) => `CHAPTER ${['I', 'II', 'III', 'IV'][n - 1]}.\n${t}\n\n${Array.from({ length: 6 }, (_, k) => para(`${n}${k}`, w)).join('\n\n')}`
  const bookText = (ws, front = 'A novel, for the probe.', extra = false) => `THE LAMP KEEPER\n\n${front}\n\nContents\n\nI. The Wall\nII. The Bell\nIII. The Dusk\n\n\n${[chapter(1, 'The Wall', ws[0]), chapter(2, 'The Bell', ws[1]), chapter(3, 'THE DUSK', ws[2]), ...(extra ? [chapter(4, 'The Tide', 'Wave')] : [])].join('\n\n\n')}\n\nTHE END\n`
  const refBook = ok(await a('/api/documents', { method: 'POST', form: form([['The Lamp Keeper.txt', bookText(['Line', 'Line', 'Line'])]], { background: '1', role: 'reference' }) }), 'reference book').results[0]
  check('a reference book is split, every part a reference', [refBook.status, refBook.parts.length > 2, refBook.parts.every(p => p.role === 'reference')], ['split', true, true])
  const docsBefore = ok(await a('/api/documents'), 'docs before').length
  const refused = await call2('ct_document', { action: 'import', filename: 'The Lamp Keeper.txt', text: bookText(['Verse', 'Verse', 'Verse'], 'A novel, revised for the probe.'), split: true, role: 'canon' })
  check('an MCP split import naming a role is refused TYPE_CHANGE_ON_WEB before any tool runs', [refused.isError, refused.data.error?.code, refused.data.error?.reason], [true, 'FORBIDDEN', 'TYPE_CHANGE_ON_WEB'])
  check('and stores nothing', ok(await a('/api/documents'), 'docs after').length, docsBefore)
  const agentBook = await call2('ct_document', { action: 'import', filename: 'The Lamp Keeper.txt', text: bookText(['Verse', 'Line', 'Line'], 'A novel, for the probe.', true), split: true })
  const agentParts = agentBook.data.parts ?? []
  check('an MCP split import without a role: every part stored as Notes (existing parts keep theirs, the new one is Notes)',
    [agentBook.isError, agentBook.data.added, agentParts.filter(p => p.status === 'imported').every(p => p.type === 'notes' && p.role === 'reference')], [false, 1, true])

  // 1e. Reopen refuses only a real duplicate (c168r round 2): two facts that share only kind, subject and predicate ("Leya sings
  // softly…", "Leya sings loudly…"), each quoting its own document, are different facts; the first reopens.
  const songA = ok(await a('/api/documents', { method: 'POST', form: form([['song-a.md', '# Night\n\nLeya sings softly to soothe the child.\n']]) }), 'song a').results[0]
  const songB = ok(await a('/api/documents', { method: 'POST', form: form([['song-b.md', '# Watch\n\nLeya sings loudly to wake the guard.\n']]) }), 'song b').results[0]
  const sing = (doc, quote) => a('/api/facts', { method: 'POST', body: { document_id: doc, quote, statement: quote, kind: 'claim', subject: 'Leya', predicate: 'sings', to: 'review' } })
  const singA = ok(await sing(songA.document_id, 'Leya sings softly to soothe the child.'), 'sing a')
  const singB = ok(await sing(songB.document_id, 'Leya sings loudly to wake the guard.'), 'sing b')
  ok(await a(`/api/facts/${singA.id}/review`, { method: 'POST', body: { decision: 'reject', rationale: 'Probe: reopen me.' } }), 'reject sing a')
  const reSing = await a(`/api/facts/${singA.id}/reopen`, { method: 'POST' })
  check('a fact that shares only its structure with a pending one (its own quote) reopens', [reSing.status, reSing.data.status], [200, 'pending'])
  check('both singing facts are pending', [(await pendingOf(a, songA.document_id)).map(f => f.id), (await pendingOf(a, songB.document_id)).map(f => f.id)], [[singA.id], [singB.id]])

  // 2. Project 1: Broken Tide, a reviewed document switched to reference.
  ok(await a(`/api/projects/${p1.id}/switch`, { method: 'POST' }), 'switch to project 1')
  ok(await a('/api/demo/load', { method: 'POST' }), 'demo load')
  const docs = ok(await a('/api/documents'), 'documents')
  const byName = n => docs.find(d => d.name === n)
  const chars = byName('characters.md')
  const s01 = byName('S01.md')
  check('every existing document is a canon source', docs.every(d => d.role === 'canon'), true)
  const before = await pendingOf(a, chars.id)
  assert.ok(before.length >= 4, `characters.md has ${before.length} pending candidates`)
  const verifiedOnes = before.filter(f => f.evidence.some(e => e.verified))
  const [toCanon, toReject, backed] = verifiedOnes
  ok(await a(`/api/facts/${toCanon.id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept one')
  ok(await a(`/api/facts/${toReject.id}/review`, { method: 'POST', body: { decision: 'reject', rationale: 'Not this one (probe).' } }), 'reject one')
  // `backed` gets a second verified citation, in S01 (a canon source), as a transcript restating it would add one.
  {
    const db = new DatabaseSync(dbPath, { timeout: 5000 })
    const p = db.prepare('select id, text from passages where document_id = ? order by ordinal limit 1 offset 1').get(s01.id)
    const quote = p.text.split(/(?<=\.)\s/)[0]
    db.prepare('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, project_id) values (?, ?, ?, ?, ?, 1, ?)')
      .run(`ev_${Math.random().toString(16).slice(2, 18).padEnd(16, '0')}`, backed.id, s01.id, p.id, quote, p1.id)
    db.close()
  }
  const pendingChars = await pendingOf(a, chars.id)
  const closable = pendingChars.filter(f => f.id !== backed.id)

  // Viewer and agents can't switch.
  const v = await account('Vic')
  const link = ok(await a('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), 'viewer invite')
  ok(await v(`/api/invites/${link.token}/accept`, { method: 'POST' }), 'viewer joins')
  ok(await v(`/api/projects/${p1.id}/switch`, { method: 'POST' }), 'viewer opens the project')
  check('viewer: set role 403', (await v('/api/library/role', { method: 'POST', body: { document_ids: [chars.id], role: 'reference' } })).status, 403)
  check('viewer reads the role in the Library', ok(await v('/api/documents'), 'viewer docs').find(d => d.id === chars.id).role, 'canon')
  const call = await mcp(a, 'Role agent')
  const setByAgent = await call('ct_library', { action: 'set_role', documents: ['characters.md'], role: 'reference' })
  check('MCP ct_library set_role is refused FORBIDDEN before any tool runs', [setByAgent.isError, setByAgent.data.error?.code, setByAgent.data.error?.human_only], [true, 'FORBIDDEN', true])
  check('bad role is 400', (await a('/api/library/role', { method: 'POST', body: { document_ids: [chars.id], role: 'lore' } })).status, 400)

  // Preview, then the switch.
  const preview = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [chars.id], role: 'reference', preview: true } }), 'preview')
  check('preview counts what closes, what stays and the canon citing it', [preview.changing, preview.closing, preview.keeping, preview.canon_citing], [1, closable.length, 1, 1])
  check('preview changes nothing', (await pendingOf(a, chars.id)).length, pendingChars.length)
  const sw = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [chars.id], role: 'reference' } }), 'set as reference')
  check('the switch closes the pending candidates it previewed', [sw.documents, sw.closed], [1, closable.length])
  const rejected = ok(await a('/api/facts?status=rejected'), 'rejected facts')
  const closed = rejected.filter(f => closable.some(c => c.id === f.id))
  const today = new Date().toISOString().slice(0, 10)
  check('closed candidates carry the reason', [...new Set(closed.map(f => f.rationale))], [`Source set to Notes by Ada on ${today}`])
  check('closed candidates carry the switch id and the person', closed.every(f => f.role_closed === sw.switch_id && f.decided_by_name === 'Ada'), true)
  check('the candidate backed by another canon source stays pending', (await pendingOf(a, chars.id)).map(f => f.id), [backed.id])
  check('canon citing it stays canon', ok(await a('/api/facts?status=canon'), 'canon').some(f => f.id === toCanon.id), true)
  check('the person\'s rejection is untouched', rejected.find(f => f.id === toReject.id).rationale, 'Not this one (probe).')
  const audit = ok(await a('/api/audit'), 'audit')
  check('audited document.role_set once', audit.filter(e => e.event_type === 'document.role_set' && e.detail.switch_id === sw.switch_id).map(e => [e.detail.from, e.detail.to, e.detail.closed, e.detail.kept_pending]), [['canon', 'reference', closable.length, 1]])
  check('audited candidate.role_closed per candidate', audit.filter(e => e.event_type === 'candidate.role_closed' && e.detail.switch_id === sw.switch_id).length, closable.length)
  check('the Library shows the role', ok(await a('/api/documents'), 'docs').find(d => d.id === chars.id).role, 'reference')
  check('the Library counts roles', ok(await a('/api/library'), 'library').roles, { canon: 12, reference: 1 })
  const listed = await call('ct_list_documents', { role: 'reference' })
  check('ct_list_documents filters and reads the role', listed.data.documents.map(d => [d.file, d.role]), [['characters.md', 'reference']])
  check('again: re-extract 409', (await a(`/api/documents/${chars.id}/extract`, { method: 'POST', body: { background: true } })).data.statusMessage, 'DOCUMENT_IS_REFERENCE')
  check('switching to the role it has changes nothing', ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [chars.id], role: 'reference' } }), 'noop').documents, 0)

  // Reopen one, then back to a canon source.
  const reopened = closed[0]
  ok(await a(`/api/facts/${reopened.id}/reopen`, { method: 'POST' }), 'reopen')
  check('Reopen brings a role-closed candidate back', (await pendingOf(a, chars.id)).some(f => f.id === reopened.id), true)
  const toCanonSw = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [chars.id], role: 'canon' } }), 'back to canon')
  check('back to canon queues the latest version', toCanonSw.changed.map(c => [c.id, c.extraction?.status]), [[chars.id, 'queued']])
  const [again] = await settled(a, [chars.id])
  check('it is read again', again.status, 'done')
  const after = await pendingOf(a, chars.id)
  const counts = new Map()
  for (const f of after) counts.set(norm(f.statement), (counts.get(norm(f.statement)) ?? 0) + 1)
  check('no duplicates after the switch back', [...counts.values()].every(n => n === 1), true)
  const wanted = before.filter(f => f.id !== toCanon.id && f.id !== toReject.id).map(f => norm(f.statement)).sort()
  check('every closed candidate came back (fresh), nothing else', [...counts.keys()].sort(), wanted)
  check('the closed ones came back fresh (new ids), the reopened and the backed ones as they were',
    after.filter(f => [reopened.id, backed.id].includes(f.id)).length === 2 && after.filter(f => closable.some(c => c.id === f.id)).length === 1, true)
  check('the person\'s rejection stands', after.some(f => norm(f.statement) === norm(toReject.statement)), false)
  check('canon is not proposed again', after.some(f => norm(f.statement) === norm(toCanon.statement)), false)
  // Reopening a role-closed candidate whose fresh twin came back with the re-read would make a duplicate: refused, naming it.
  const twinOld = closed.find(f => f.id !== reopened.id)
  const fresh = after.find(f => norm(f.statement) === norm(twinOld.statement))
  const dup = await a(`/api/facts/${twinOld.id}/reopen`, { method: 'POST' })
  check('reopening a role-closed candidate with a fresh twin in Review is 409 ALREADY_IN_REVIEW naming it', [dup.status, dup.data.data?.code, dup.data.data?.existing_id], [409, 'ALREADY_IN_REVIEW', fresh.id])
  check('nothing was duplicated', (await pendingOf(a, chars.id)).length, after.length)

  // 3. Bulk: preview = result, over several documents.
  const many = ['S04.md', 'S06.md', 'S07.md', 'S10.md'].map(byName)
  const pendingMany = (await Promise.all(many.map(d => pendingOf(a, d.id)))).flat()
  const bulkPreview = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: many.map(d => d.id), role: 'reference', preview: true } }), 'bulk preview')
  const bulk = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: many.map(d => d.id), role: 'reference' } }), 'bulk set')
  check('bulk: every document switched', bulk.documents, 4)
  check('bulk: closed what the preview said', [bulk.closed, bulkPreview.closing], [new Set(pendingMany.map(f => f.id)).size, new Set(pendingMany.map(f => f.id)).size])
  check('bulk: nothing pending cites them', (await Promise.all(many.map(d => pendingOf(a, d.id)))).flat().length, 0)
  const bulkPreviewBack = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: many.map(d => d.id), role: 'canon', preview: true } }), 'bulk preview back')
  check('bulk back: the preview says how many the AI reads', bulkPreviewBack.reading, 4)

  // 4. A new version inherits the role; an agent can't change it on import.
  const notes = '# Tide notes\n\nThe tide bell rings twice before the causeway floods.\n\nKeepers ring it from the harbour wall.\n'
  const n1 = ok(await a('/api/documents', { method: 'POST', form: form([['probe-tide-notes.md', notes]], { background: '1', role: 'reference' }) }), 'notes').results[0]
  check('notes uploaded as reference', n1.role, 'reference')
  const n2 = ok(await a('/api/documents', { method: 'POST', form: form([['probe-tide-notes.md', `${notes}\nThe bell is bronze.\n`]], { background: '1', role: 'canon' }) }), 'notes v2').results[0]
  check('a new version from the web keeps the document\'s role', [n2.version, n2.role, n2.extraction], [2, 'reference', null])
  const agentV3 = await call('ct_document', { action: 'import', filename: 'probe-tide-notes.md', text: `${notes}\nThe bell is old.\n`, role: 'canon' })
  check('an agent asking for another role on a new version is refused TYPE_CHANGE_ON_WEB (card c180)', [agentV3.isError, agentV3.data.error?.reason], [true, 'TYPE_CHANGE_ON_WEB'])
  const agentNew = await call('ct_document', { action: 'import', filename: 'probe-agent-ref.md', text: '# Agent notes\n\nHarbour cranes date from the second age.\n' })
  check('an agent\'s new document is Notes (a reference source)', [agentNew.isError, agentNew.data.type, agentNew.data.role, agentNew.data.extraction], [false, 'notes', 'reference', null])
  const agentSame = await call('ct_document', { action: 'import', filename: 'probe-agent-ref.md', text: '# Agent notes\n\nHarbour cranes date from the second age.\n\nThey are oiled each spring.\n' })
  check('an agent\'s new version keeps it', [agentSame.isError, agentSame.data.version, agentSame.data.role], [false, 2, 'reference'])
  const written = await call('ct_document', { action: 'write', title: 'Probe written reference', content: 'Written notes about the harbour wall and its bell.' })
  check('ct_document write of a new document is Notes', [written.isError, written.data.type, written.data.role, written.data.extraction], [false, 'notes', 'reference', null])

  // 5. Search, Add fact (Research's reference tool: live mode).
  const found = ok(await a('/api/search?q=tide bell'), 'search').documents
  check('the palette search marks a reference document', found.find(d => d.title === 'Tide notes')?.role, 'reference')
  const added = ok(await a('/api/facts', { method: 'POST', body: { document_id: n2.document_id, quote: 'The bell is bronze.', statement: 'The tide bell is bronze.', kind: 'claim', subject: 'tide bell', predicate: 'is_made_of', object: 'bronze', to: 'review' } }), 'add fact on reference')
  check('Add fact from a selection still works on a reference document', added.status, 'pending')

  // 6. A review re-run skips reference documents.
  const est = ok(await a(`/api/projects/${p1.id}/rerun-review`), 'rerun estimate').estimate
  const canonDocs = ok(await a('/api/documents'), 'docs').filter(d => d.role === 'canon').length
  check('the re-run estimate reads canon sources and counts reference ones as skipped', [est.documents, est.reference], [canonDocs, ok(await a('/api/documents'), 'docs').filter(d => d.role === 'reference').length])
  const started = ok(await a(`/api/projects/${p1.id}/rerun-review`, { method: 'POST', body: {} }), 'rerun start')
  check('the re-run reads only canon sources', started.run.documents.total, canonDocs)
  let r
  for (const t = Date.now(); Date.now() - t < 120_000; await sleep(500)) {
    r = ok(await a(`/api/projects/${p1.id}/rerun-review`), 'rerun status').run
    if (r.status !== 'running') break
  }
  check('the re-run finishes', r.status, 'done')
  const refIds = ok(await a('/api/documents'), 'docs').filter(d => d.role === 'reference').map(d => d.id)
  // The re-run closed every pending candidate (Add fact's too) and made new ones from canon sources only.
  check('no pending candidate cites a reference document after the re-run', (await Promise.all(refIds.map(id => pendingOf(a, id)))).flat().length, 0)
  assert.ok(r.created > 0, 'the re-run made candidates from canon sources')
}

// Meta mode: the model is the fake; extraction is held so a switch overtakes it.
async function metaPhase() {
  const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
  await fetch(`${fake}/_queue`, { method: 'DELETE' })
  await fetch(`${fake}/_requests`)
  const a = await account('Meta')
  const studio = ok(await a('/api/studios', { method: 'POST', body: { name: 'Role Meta Studio' } }), 'studio')
  const p = ok(await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Race (role probe)', studio_id: studio.id, medium: 'game' } }), 'project')
  const db = new DatabaseSync(dbPath, { timeout: 5000, readOnly: true })

  // The calendar suggestion: a project whose first document is a reference never claims it (no call), and its first canon source does.
  ok(await a('/api/documents', { method: 'POST', form: form([['research-first.md', '# Research\n\nOn 12 March 2031 the harbour froze.\n']], { background: '1', role: 'reference' }) }), 'reference first')
  await sleep(500)
  check('a reference first document claims no calendar suggestion', db.prepare('select calendar_suggest from projects where id = ?').get(p.id).calendar_suggest, null)
  check('and makes no model call', (await (await fetch(`${fake}/_requests`)).json()).requests.length, 0)

  // The race: a canon upload's extraction is held 3 s by the model; the document is set to reference meanwhile.
  const candidate = { kind: 'claim', subject: 'Leya', predicate: 'walks_to', object: 'Harbor', statement: 'Leya walks down to the Harbor.', quote: 'Leya walks down to the Harbor', confidence: 0.9 }
  await queue([{ fixture: 'chat-json-schema', delay_ms: 3000, content: JSON.stringify({ document_kind: 'story', candidates: [candidate] }) }])
  const up = ok(await a('/api/documents', { method: 'POST', form: form([['race.md', '# Race\n\nAt dawn Leya walks down to the Harbor with her line.\n']], { background: '1' }) }), 'canon upload').results[0]
  check('the canon upload queues extraction', up.extraction?.status, 'queued')
  check('it claims the calendar suggestion (the project\'s first canon source)', db.prepare('select calendar_suggest from projects where id = ?').get(p.id).calendar_suggest, 'asking')
  await sleep(300)
  const sw = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [up.document_id], role: 'reference' } }), 'switch during extraction')
  check('the switch lands while the AI reads', sw.documents, 1)
  const [row] = await settled(a, [up.document_id], 30_000)
  check('the overtaken extraction stores nothing and says why', [row.status, /reference source/.test(row.error ?? '')], ['failed', true])
  check('no candidate came from the reference document', db.prepare(`select count(*) n from evidence e join facts f on f.id = e.fact_id where e.document_id = ?`).get(up.document_id).n, 0)
  await sleep(500)
  check('the claimed suggestion is not asked from a document that became reference', db.prepare('select calendar_suggest from projects where id = ?').get(p.id).calendar_suggest, 'none')
  check('the only model call was the overtaken extraction', (await (await fetch(`${fake}/_requests`)).json()).requests.map(r => r.path), ['/v1/chat/completions'])

  // Switch back during the critic step (c168r): the job already stored its candidates, the switch to reference closed them,
  // so the document is read again once that job ends. A second document (a reference never read) switches in the same call.
  const reply = (content, extra = {}) => ({ fixture: 'chat-json-schema', content: JSON.stringify(content), ...extra })
  const noOpinions = (extra = {}) => ({ fixture: 'chat-critic-schema', content: JSON.stringify({ opinions: [] }), ...extra })
  const candA = { ...candidate, subject: 'Odo', predicate: 'rings', object: 'bell', statement: 'Odo rings the bell twice.', quote: 'Odo rings the bell twice' }
  const candB = { ...candidate, subject: 'harbour', predicate: 'froze_on', object: '12 March 2031', statement: 'The harbour froze.', quote: 'the harbour froze' }
  await queue([reply({ document_kind: 'story', candidates: [candA] }), noOpinions({ delay_ms: 5000 })])
  const docA = ok(await a('/api/documents', { method: 'POST', form: form([['critic-phase.md', '# Bell\n\nAt noon Odo rings the bell twice.\n']], { background: '1' }) }), 'critic-phase upload').results[0]
  let phase
  for (const t = Date.now(); Date.now() - t < 10_000; await sleep(100)) {
    phase = ok(await a('/api/extractions'), 'extractions').find(r => r.document_id === docA.document_id)?.status
    if (phase === 'critic' || phase === 'done' || phase === 'failed') break
  }
  check('the job is in its critic step', phase, 'critic')
  const aBefore = (await pendingOf(a, docA.document_id)).map(f => f.id)
  check('the job stored its candidate before the critic', aBefore.length, 1)
  const aRef = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [docA.document_id], role: 'reference' } }), 'A to reference')
  check('the switch to reference closes what the job stored', aRef.closed, 1)
  const refFirst = ok(await a('/api/documents'), 'docs').find(d => d.name === 'research-first.md')
  await queue([reply({ document_kind: 'story', candidates: [candB] }), noOpinions(), reply({ document_kind: 'story', candidates: [candA] }), noOpinions()])
  const backBoth = await a('/api/library/role', { method: 'POST', body: { document_ids: [docA.document_id, refFirst.id], role: 'canon' } })
  check('switching both back during the critic step answers 200 with an outcome each', [backBoth.status, backBoth.data.changed?.map(c => c.outcome)], [200, ['queued_after_current', 'queued']])
  let back = []
  for (const t = Date.now(); Date.now() - t < 30_000 && !back.length; await sleep(250)) back = await pendingOf(a, docA.document_id)
  await settled(a, [docA.document_id, refFirst.id], 30_000)
  check('the document is read again after the critic step: its candidate is back, fresh', (await pendingOf(a, docA.document_id)).map(f => [f.statement, f.id !== aBefore[0]]), [['Odo rings the bell twice.', true]])
  check('the other document is read too', (await pendingOf(a, refFirst.id)).map(f => f.statement), ['The harbour froze.'])
  const calls = await (await fetch(`${fake}/_requests`)).json()
  check('model calls: the held critic, the second document, then the re-read, queue drained', [calls.requests.length, calls.queued], [6, []])

  // A switch made on v1, then a v2 read by its own (synchronous) import: setting v2 as a canon source again changes nothing and
  // reads nothing (c168r round 2: the recovery once matched the old switch by file name and read v2 twice).
  const candC = { ...candidate, subject: 'Mara', predicate: 'mends', object: 'net', statement: 'Mara mends the net.', quote: 'Mara mends the net' }
  const candC2 = { ...candidate, subject: 'Mara', predicate: 'mends', object: 'sail', statement: 'Mara mends the sail.', quote: 'Mara mends the sail' }
  const v1 = ok(await a('/api/documents', { method: 'POST', form: form([['versions.md', '# Nets\n\nAt dusk Mara mends the net.\n']], { background: '1', role: 'reference' }) }), 'v1 as reference').results[0]
  await fetch(`${fake}/_requests`)
  await queue([reply({ document_kind: 'story', candidates: [candC] }), noOpinions()])
  ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [v1.document_id], role: 'canon' } }), 'v1 to canon')
  await settled(a, [v1.document_id])
  await queue([reply({ document_kind: 'story', candidates: [candC2] }), noOpinions()])
  const v2 = ok(await a('/api/documents', { method: 'POST', form: form([['versions.md', '# Nets\n\nAt dusk Mara mends the net.\n\nAt dawn Mara mends the sail.\n']]) }), 'v2 sync').results[0]
  check('v2 is read by its own import', [v2.version, v2.candidates], [2, 1])
  const v2Preview = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [v2.document_id], role: 'canon', preview: true } }), 'v2 preview')
  check('setting v2 as a canon source again: nothing to change or resume', [v2Preview.changing, v2Preview.resuming], [0, 0])
  check('and applying it changes nothing', ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [v2.document_id], role: 'canon' } }), 'v2 apply').documents, 0)
  await sleep(500)
  const v2calls = await (await fetch(`${fake}/_requests`)).json()
  const extractCalls = v2calls.requests.filter(r => r.body?.response_format?.json_schema?.name !== 'critic_opinions' && JSON.stringify(r.body?.messages ?? '').includes('At dawn Mara mends the sail'))
  check('v2 was extracted once (v1 and v2 each read once, queue drained)', [extractCalls.length, v2calls.requests.length, v2calls.queued], [1, 4, []])

  // Research reads reference documents through its search_reference tool (meta-fake's recorded function call, our arguments)
  // and verifies a reference quote; a canon source cited as reference is not verified.
  const notes = ok(await a('/api/documents', { method: 'POST', form: form([['tide-notes.md', '# Tide notes\n\nThe tide bell rings twice before the causeway floods.\n']], { background: '1', role: 'reference' }) }), 'notes').results[0]
  const draft = { kind: 'answer', verdict: 'established', answer: 'The notes say the tide bell rings twice before the causeway floods.', why: 'The project reference says so.', claims: [
    { text: 'The tide bell rings twice before the causeway floods.', basis: 'source', tool: null, sources: [{ document: 'tide-notes.md', title: 'Tide notes', quote: 'The tide bell rings twice before the causeway floods.' }] },
    { text: 'Odo rings the bell twice.', basis: 'source', tool: null, sources: [{ document: 'critic-phase.md', title: 'Bell', quote: 'At noon Odo rings the bell twice.' }] },
  ] }
  await queue([{ fixture: 'responses-stateless-turn1', call: { name: 'search_reference', arguments: JSON.stringify({ query: 'tide bell' }) } }, { fixture: 'responses-stateless-turn2', content: JSON.stringify(draft) }])
  const research = ok(await a('/api/research', { method: 'POST', body: { question: 'What do our tide notes say about the bell?' } }), 'research')
  const srcs = research.notes[0].sources
  check('Research cites the reference passage with a verified quote', [srcs[0].kind, srcs[0].status, srcs[0].document_id === notes.document_id, !!srcs[0].passage_id], ['reference', 'verified', true, true])
  check('a canon source is no reference: not verified', [srcs[1].kind, srcs[1].status, srcs[1].reason], ['reference', 'unverified', 'Not one of this project\'s reference documents.'])
  const rq = (await (await fetch(`${fake}/_requests`)).json()).requests
  const toolOut = (rq[1]?.body?.input ?? []).filter(i => i.type === 'function_call_output').map(i => i.output).join(' ')
  check('the run offered search_reference, and the tool returned the reference passage',
    [rq.length, (rq[0]?.body?.tools ?? []).some(t => t.name === 'search_reference'), toolOut.includes('The tide bell rings twice before the causeway floods.')], [2, true, true])

  // Only Notes are a reference source (c180r, PM decision Q2): a research promote's basis document (a model's answer) and a
  // document a person typed Research are never offered by search_reference nor verified as a cited reference, so a model-only
  // answer never becomes a verified source for a later answer.
  await fetch(`${fake}/_queue`, { method: 'DELETE' })
  const prom = ok(await a(`/api/research/${research.notes[0].id}/promote`, { method: 'POST', body: { as: 'fact', subject: 'Tide bell', predicate: 'rings', statement: 'The tide bell rings twice before the causeway floods.', quote: 'The notes say the tide bell rings twice before the causeway floods.' } }), 'promote')
  const basisType = db.prepare('select type, role from documents where id = ?').get(prom.document_id)
  check('the promoted note\'s basis document is Research', [basisType.type, basisType.role], ['research', 'reference'])
  const typedResearch = ok(await a('/api/documents', { method: 'POST', form: form([['salt-research.md', '# Salt\n\nThe salt wind turns north at Harl.\n']], { type: 'research' }) }), 'research upload').results[0]
  check('an upload typed Research is Research', db.prepare('select type from documents where id = ?').get(typedResearch.document_id).type, 'research')
  const draft2 = { kind: 'answer', verdict: 'established', answer: 'The bell rings twice; the salt wind turns north.', why: 'Earlier research says so.', claims: [
    { text: 'The tide bell rings twice before the causeway floods.', basis: 'source', tool: null, sources: [{ document: prom.document_id, title: 'Research', quote: 'The notes say the tide bell rings twice before the causeway floods.' }] },
    { text: 'The salt wind turns north at Harl.', basis: 'source', tool: null, sources: [{ document: 'salt-research.md', title: 'Salt', quote: 'The salt wind turns north at Harl.' }] },
  ] }
  await queue([{ fixture: 'responses-stateless-turn1', call: { name: 'search_reference', arguments: JSON.stringify({ query: 'say salt wind' }) } }, { fixture: 'responses-stateless-turn2', content: JSON.stringify(draft2) }])
  const research2 = ok(await a('/api/research', { method: 'POST', body: { question: 'What did earlier research say about the bell and the salt wind?' } }), 'research 2')
  const srcs2 = research2.notes[0].sources
  const rq2 = (await (await fetch(`${fake}/_requests`)).json()).requests
  const toolOut2 = (rq2[1]?.body?.input ?? []).filter(i => i.type === 'function_call_output').map(i => i.output).join(' ')
  check('search_reference never returns a Research document (promote basis or typed Research)',
    [toolOut2.includes('The notes say'), toolOut2.includes('salt wind'), toolOut2.includes('No reference passage holds these words')], [false, false, true])
  check('a promote basis document cited as a reference: not verified', [srcs2[0].status, srcs2[0].reason], ['unverified', 'Not one of this project\'s reference documents.'])
  check('a Research document cited as a reference: not verified', [srcs2[1].status, srcs2[1].reason], ['unverified', 'Not one of this project\'s reference documents.'])
  check('so the answer is not established on them', research2.notes[0].verdict === 'established', false)

  // A calendar suggestion whose reply lands after its document was set to reference stores nothing (c168r).
  const p3 = ok(await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Calendar (role probe)', studio_id: studio.id, medium: 'game' } }), 'project 3')
  await queue([reply({ document_kind: 'story', candidates: [] }), reply({ kind: 'gregorian', quotes: ['On 12 March 2031 the harbour froze.'], start: '2031-03-12', months: [], start_day: null, start_month: null, start_year: null, era: null }, { delay_ms: 3000 })])
  const dated = ok(await a('/api/documents', { method: 'POST', form: form([['dated.md', '# Dated\n\nOn 12 March 2031 the harbour froze.\n']], { background: '1' }) }), 'dated upload').results[0]
  check('the first canon source claims the calendar suggestion', db.prepare('select calendar_suggest from projects where id = ?').get(p3.id).calendar_suggest, 'asking')
  await settled(a, [dated.document_id], 15_000)
  await sleep(400)
  ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [dated.document_id], role: 'reference' } }), 'switch while the calendar is asked')
  let cal
  for (const t = Date.now(); Date.now() - t < 15_000; await sleep(200)) {
    cal = db.prepare('select calendar_suggest, calendar_suggestion from projects where id = ?').get(p3.id)
    if (cal.calendar_suggest !== 'asking') break
  }
  check('the suggestion that lands after the switch is not stored', [cal.calendar_suggest, cal.calendar_suggestion], ['none', null])
  const calReq = await (await fetch(`${fake}/_requests`)).json()
  check('the calendar was asked (extraction, then the suggestion), queue drained', [calReq.requests.length, calReq.queued], [2, []])
  await offSwitchCases(studio, a, db, queue, reply, noOpinions, candidate)
  db.close()
  await fetch(`${fake}/_queue`, { method: 'DELETE' })
}

// c203 (attempt 2): a switch to Works/World made while the project's auto_extract is off never makes the AI read the document.
// Three automatic paths read it anyway before the fix, each a case here (each failed on 8047df5):
//   1. a re-read armed by an earlier switch (made with auto_extract on) during the critic step, firing after the off switch;
//   2. a job queued before the off switch: one waiting for an extraction slot (2a), one the AI is reading (2b, the storing check);
//   3. a calendar suggestion left waiting, asked again after another extraction finished.
async function offSwitchCases(studio, a, db, queue, reply, noOpinions, candidate) {
  const requests = async () => (await fetch(`${fake}/_requests`)).json()
  const fresh = async () => { await fetch(`${fake}/_queue`, { method: 'DELETE' }); await requests() }
  // A project that extracts uploads; story days set first (a person's choice) so no calendar suggestion call is counted.
  const project = async (name, days = true) => {
    const pr = ok(await a('/api/projects', { method: 'POST', body: { auto_extract: true, name, studio_id: studio.id, medium: 'game' } }), name)
    if (days) ok(await a(`/api/projects/${pr.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } }), `${name}: story days`)
    return pr
  }
  const autoExtract = async (pr, on) => check(`auto_extract ${on ? 'on' : 'off'}`, ok(await a(`/api/projects/${pr.id}`, { method: 'PATCH', body: { auto_extract: on } }), 'auto_extract').auto_extract, on)
  const switchTo = async (id, type) => ok(await a('/api/library/type', { method: 'POST', body: { document_ids: [id], type } }), `to ${type}`).changed[0]
  const upload = async (name, text, fields = { background: '1' }) => ok(await a('/api/documents', { method: 'POST', form: form([[name, text]], fields) }), name).results[0]
  const rowOf = async id => ok(await a('/api/extractions'), 'extractions').find(r => r.document_id === id)
  const waitFor = async (id, status, ms = 10_000) => {
    let st
    for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) if ((st = (await rowOf(id))?.status) === status) break
    return st
  }
  const factsFrom = id => db.prepare('select count(*) n from evidence e join facts f on f.id = e.fact_id where e.document_id = ? and f.status = \'pending\'').get(id).n

  // 1. The re-read armed during the critic step (extractAfterCurrent) queues nothing once a later switch was made with auto_extract off.
  await fresh()
  const p1 = await project('Off: re-read armed (role probe)')
  const candD = { ...candidate, subject: 'Tam', predicate: 'lights', object: 'lamp', statement: 'Tam lights the lamp.', quote: 'Tam lights the lamp' }
  await queue([reply({ document_kind: 'story', candidates: [candD] }), noOpinions({ delay_ms: 5000 })])
  const d1 = await upload('armed.md', '# Lamp\n\nAt dusk Tam lights the lamp.\n')
  check('off 1: the job is in its critic step', await waitFor(d1.document_id, 'critic'), 'critic')
  check('off 1: to Notes closes what it stored', (await switchTo(d1.document_id, 'notes')).closed, 1)
  const armed = await switchTo(d1.document_id, 'world')
  check('off 1: back to World with auto_extract on arms the re-read', [armed.outcome, armed.read], ['queued_after_current', true])
  await autoExtract(p1, false)
  await switchTo(d1.document_id, 'notes')
  const off1 = await switchTo(d1.document_id, 'world')
  check('off 1: Notes, then World with auto_extract off: not read', [off1.outcome, off1.read], ['switched', false])
  await settled(a, [d1.document_id], 15_000)
  await sleep(1500)
  const r1 = await requests()
  check('off 1: when the critic ends, the armed re-read queues nothing (only the extraction and its critic called the AI)', [r1.requests.length, r1.queued], [2, []])
  check('off 1: its row is the finished job, nothing queued after it', (await rowOf(d1.document_id)).status, 'done')
  check('off 1: no pending candidate from it', factsFrom(d1.document_id), 0)

  // 2a. A job waiting for an extraction slot when the off switch lands is not run: no model call, row not_run with no error.
  await fresh()
  const p2 = await project('Off: queued job (role probe)')
  await queue([1, 2, 3].map(() => reply({ document_kind: 'story', candidates: [] }, { delay_ms: 4000 })))
  const blockers = []
  for (const i of [1, 2, 3]) blockers.push((await upload(`blocker-${i}.md`, `# Blocker ${i}\n\nAt noon blocker ${i} waits.\n`)).document_id)
  await sleep(500)
  const d2 = await upload('waiting.md', '# Door\n\nAt night Ivo bars the door.\n')
  check('off 2a: the job waits for a slot', (await rowOf(d2.document_id)).status, 'queued')
  await autoExtract(p2, false)
  await switchTo(d2.document_id, 'notes')
  check('off 2a: Notes, then World with auto_extract off: not read', (await switchTo(d2.document_id, 'world')).read, false)
  await settled(a, [...blockers, d2.document_id], 20_000)
  const row2 = await rowOf(d2.document_id)
  check('off 2a: the queued job is not run, not failed', [row2.status, row2.error], ['not_run', null])
  const r2 = await requests()
  check('off 2a: no model call for it (the three blockers only)', [r2.requests.length, r2.queued], [3, []])
  check('off 2a: no candidate from it, no job.failed', [factsFrom(d2.document_id), db.prepare('select count(*) n from audit_events where event_type = \'job.failed\' and target_id = ?').get(d2.document_id).n], [0, 0])

  // 2b. A job the AI is reading when the off switch lands stores nothing (the storing transaction's check).
  await fresh()
  await autoExtract(p2, true)
  const candF = { ...candidate, subject: 'Ivo', predicate: 'mends', object: 'lock', statement: 'Ivo mends the lock.', quote: 'Ivo mends the lock' }
  await queue([reply({ document_kind: 'story', candidates: [candF] }, { delay_ms: 3000 })])
  const d3 = await upload('reading.md', '# Lock\n\nAt dawn Ivo mends the lock.\n')
  check('off 2b: the AI is reading it', await waitFor(d3.document_id, 'reading'), 'reading')
  await autoExtract(p2, false)
  await switchTo(d3.document_id, 'notes')
  check('off 2b: Notes, then World with auto_extract off while the AI reads: not read', (await switchTo(d3.document_id, 'world')).read, false)
  await settled(a, [d3.document_id], 15_000)
  const row3 = await rowOf(d3.document_id)
  check('off 2b: the overtaken job stores nothing and reads as not run', [row3.status, row3.error, factsFrom(d3.document_id)], ['not_run', null, 0])
  const r3 = await requests()
  check('off 2b: the one model call was the read it overtook (no critic)', [r3.requests.length, r3.queued], [1, []])

  // 3. A calendar suggestion left waiting is not asked from a document whose latest switch was made with auto_extract off.
  await fresh()
  const p3 = await project('Off: calendar (role probe)', false)
  await autoExtract(p3, false)
  const g = await upload('dated-notes.md', '# Dated\n\nOn 12 March 2031 the harbour froze.\n', { background: '1', type: 'notes' })
  check('off 3: Notes, then World with auto_extract off: not read', (await switchTo(g.document_id, 'world')).read, false)
  // The state a wallet refusal leaves a claimed suggestion in ('waiting', its document named), which a probe can't cause here
  // (the wallet is off on this server): written as the app writes it.
  const rw = new DatabaseSync(dbPath, { timeout: 5000 })
  rw.prepare('update projects set calendar_suggest = \'waiting\', calendar_suggest_doc = ? where id = ?').run(g.document_id, p3.id)
  rw.close()
  await autoExtract(p3, true)
  await queue([reply({ document_kind: 'story', candidates: [] })])
  const h = await upload('other.md', '# Other\n\nAt dusk the gulls leave.\n')
  await settled(a, [h.document_id], 15_000)
  await sleep(1500)
  const r4 = await requests()
  check('off 3: the other document\'s extraction is the only model call (no calendar call)', [r4.requests.length, r4.queued], [1, []])
  check('off 3: the suggestion stays waiting', db.prepare('select calendar_suggest from projects where id = ?').get(p3.id).calendar_suggest, 'waiting')
}

// Restart, part A (live mode): three blockers fill the extraction slots (their replies held two minutes), then the target is
// switched back to a canon source: its job is queued and never starts. The runner then restarts the server (c168r round 2).
async function restartA() {
  const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
  await fetch(`${fake}/_queue`, { method: 'DELETE' })
  const a = await account('Restart')
  const studio = ok(await a('/api/studios', { method: 'POST', body: { name: 'Role Restart Studio' } }), 'studio')
  const p = ok(await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Restart (role probe)', studio_id: studio.id, medium: 'game' } }), 'project')
  const up = async (name, text) => ok(await a('/api/documents', { method: 'POST', form: form([[name, text]], { background: '1', role: 'reference' }) }), name).results[0]
  const blockers = [await up('block-1.md', '# One\n\nThe first gate opens.\n'), await up('block-2.md', '# Two\n\nThe second gate opens.\n'), await up('block-3.md', '# Three\n\nThe third gate opens.\n')]
  const target = await up('restart-target.md', '# Target\n\nAt dawn Leya walks down to the Harbor.\n')
  const held = { fixture: 'chat-json-schema', delay_ms: 120_000, content: JSON.stringify({ document_kind: 'story', candidates: [] }) }
  await queue([held, held, held])
  ok(await a('/api/library/role', { method: 'POST', body: { document_ids: blockers.map(b => b.document_id), role: 'canon' } }), 'blockers to canon')
  await sleep(500)
  const sw = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [target.document_id], role: 'canon' } }), 'target to canon')
  check('restart A: the switch back queues the target', sw.changed.map(c => [c.outcome, c.extraction?.status]), [['queued', 'queued']])
  const db = new DatabaseSync(dbPath, { timeout: 5000, readOnly: true })
  check('restart A: committed as Astra saw it: canon, queued, never started', [db.prepare('select role from documents where id = ?').get(target.document_id).role, ...Object.values(db.prepare('select status, started_at from extractions where document_id = ?').get(target.document_id))], ['canon', 'queued', null])
  db.close()
  writeFileSync(statePath(), JSON.stringify({ email: a.email, project_id: p.id, target: target.document_id, blockers: blockers.map(b => b.document_id) }))
}

// Restart, part B: the restart marked the jobs failed; setting them as canon sources again reads them.
async function restartB() {
  const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
  await fetch(`${fake}/_queue`, { method: 'DELETE' })
  await fetch(`${fake}/_requests`)
  const st = JSON.parse(readFileSync(statePath(), 'utf8'))
  const a = client()
  ok(await a('/api/auth/login', { method: 'POST', body: { email: st.email, password: 'correct horse battery staple' } }), 'log in again')
  ok(await a(`/api/projects/${st.project_id}/switch`, { method: 'POST' }), 'open the project')
  const row = ok(await a('/api/extractions'), 'extractions').find(r => r.document_id === st.target)
  check('restart B: the restart marked the target\'s job failed, nothing pending', [row?.status, /restart/i.test(row?.error ?? ''), (await pendingOf(a, st.target)).length], ['failed', true, 0])
  const preview = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [st.target, ...st.blockers], role: 'canon', preview: true } }), 'preview after restart')
  check('restart B: the preview counts all four as ones to read again', [preview.changing, preview.resuming, preview.reading], [4, 4, 4])
  const candidate = { kind: 'claim', subject: 'Leya', predicate: 'walks_to', object: 'Harbor', statement: 'Leya walks down to the Harbor.', quote: 'Leya walks down to the Harbor', confidence: 0.9 }
  await queue([{ fixture: 'chat-json-schema', content: JSON.stringify({ document_kind: 'story', candidates: [candidate] }) }, { fixture: 'chat-critic-schema', content: JSON.stringify({ opinions: [] }) }])
  const again = ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [st.target], role: 'canon' } }), 'retry after restart')
  check('restart B: the retry re-queues it', again.changed.map(c => [c.outcome, c.extraction?.status]), [['resumed', 'queued']])
  const [done] = await settled(a, [st.target], 30_000)
  check('restart B: it is read and its candidate is pending', [done.status, (await pendingOf(a, st.target)).map(f => f.statement)], ['done', ['Leya walks down to the Harbor.']])
  check('restart B: nothing is left to finish for it', ok(await a('/api/library/role', { method: 'POST', body: { document_ids: [st.target], role: 'canon', preview: true } }), 'preview after').changing, 0)
  const calls = await (await fetch(`${fake}/_requests`)).json()
  check('restart B: one extraction and its critic, queue drained', [calls.requests.length, calls.queued], [2, []])
}
