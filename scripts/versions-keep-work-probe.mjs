// Versions keep accepted work (c181): node scripts/versions-keep-work-probe.mjs <baseUrl> <server cwd>/.data/storybible.db
// A new version of a document re-pins every canon citation whose quote it still holds exactly once (a NEW evidence row on the new
// version, verified; the old row stays and still opens its revision) and flags only the facts whose quote is gone or repeated
// (support_lost, derived from the citations: nothing stored, nothing rejected, superseded or deleted).
//  A. The Ashbell sample's S03 → its real v2 (server/assets/ashbell-pass/v2): accept the whole scene's verified candidates plus
//     another scene's, upload v2: exactly the gold's two facts (quote gone, quote now twice) lose support, every other S03 fact is
//     re-pinned, the other scene is untouched, canon count and statements are the same before and after. The same text again is a
//     duplicate (no rows, no audit). A revert to v1's text (v3) re-pins the two back (flag cleared, a new row each, no duplicate
//     tips); v2's text again (v4) flags the same two (no flapping). Keep and confirm still work.
//  B. A Bölüm-1-like chapter (Turkish, curly quotes) with one sentence changed: the facts citing that sentence (two of them) are
//     flagged, the other seven are re-pinned; a typography-only edit of another sentence re-pins with the new characters.
//  C. Canon is never touched by a version: no fact.rejected / change / supersede audit, same ids and statuses; the ledger of
//     evidence rows adds exactly the re-pins; MCP carries support_lost and the version a quote is pinned to (A2); the diff lists a
//     quote once even when it was re-pinned twice; a change on a re-pinned fact copies only the current citation; a version
//     imported after the change is applied, then the revert: the revert cites that newest version (c181r 4); the saved impact
//     report's evidence id still resolves (as history) to its quote on its own version, which the reader marks (c181r 3).
//  D. Emphasis put around the words (v1 "herring at dawn" → v2 "_red herring_ at dawn" → v3 = v1): never lost, and v3 cites the
//     original quote again, not the wider one (c181r 1).
//  E. One current citation per fact and passage: two current rows of one fact on v1 and v2 (the shape a late extraction leaves)
//     become one: a person's confirm joins the v2 row, an import of v3 makes one row for both (c181r 2).
//  F. Gold passage scoring compares the sample's own revision: Ashbell S03 with a heading prepended (every line moves by two),
//     the re-pinned gold facts still score on their v1 lines (/api/eval, as METRICS_ADMIN_EMAIL; c181r 6), one of them changed
//     before the heading and reverted after it (c181r2).
//  G. A revert after a re-pin keeps the original quote and passage (c181r2): v1 cite → apply → v2 re-pins (emphasis) → revert:
//     the restored fact cites v2 with its v1 row as history, the reader marks the quote on the v1 passage, and v1's text again
//     (v3) re-pins it with the original quote. Apply and translation copy the same history (one helper, recheck.ts copyCitations).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const base = process.argv[2] ?? 'http://localhost:3000'
const dbPath = process.argv[3]
if (!dbPath) throw new Error('usage: node scripts/versions-keep-work-probe.mjs <baseUrl> <server cwd>/.data/storybible.db')
const run = Date.now().toString(36)
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
const asset = f => readFileSync(new URL(`../server/assets/ashbell-pass/${f}`, import.meta.url), 'utf8')
const gold = JSON.parse(asset('gold.json'))
const v1Text = asset('docs/S03-the-kettle-and-coal.md')
const v2Text = asset('v2/S03-the-kettle-and-coal.md')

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
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual).slice(0, 110)})`) }
const sorted = a => [...a].sort()
const step = t => console.log(`\n-- ${t}`)
const fold = s => s.replace(/[“”„]/g, '"').replace(/[‘’]/g, "'").replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\s+/g, ' ')
const count = (text, q) => fold(text).split(fold(q)).length - 1
const form = (name, text, folder) => {
  const f = new FormData()
  if (folder) f.append('folder_id', folder)
  f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  return f
}
const rows = (sql, ...p) => db.prepare(sql).all(...p)
const auditCount = (type, project) => rows('select count(*) n from audit_events where event_type = ? and project_id = ?', type, project)[0].n
const evidenceRows = project => rows('select * from evidence where project_id = ?', project)

// /api/eval (section F) is site-admin only: as METRICS_ADMIN_EMAIL (scripts/check-all.mjs signs it up and lists its id), else Ada.
const METRICS_ADMIN = process.env.METRICS_ADMIN_EMAIL
const a = client()
assert.equal((METRICS_ADMIN
  ? await a('/api/auth/login', { method: 'POST', body: { email: METRICS_ADMIN, password: 'correct horse battery staple' } })
  : await a('/api/auth/signup', { method: 'POST', body: { name: 'Ada', email: `ada-${run}@probe.test`, password: 'correct horse' } })).status, 200)
const studio = (await a('/api/studios', { method: 'POST', body: { name: 'Versions Studio' } })).data
const project = (await a('/api/projects', { method: 'POST', body: { name: 'Ashbell', studio_id: studio.id } })).data
const projectId = project.id ?? rows('select id from projects where name = ? order by rowid desc limit 1', 'Ashbell')[0].id

// ───────────────────────────── A. Ashbell S03 → its real v2
step('A. The Ashbell Pass: S03 v1 → v2 (a real revision)')
assert.equal((await a('/api/demo/load', { method: 'POST', body: { set: 'ashbell-pass' } })).status, 200)
const file = gold.recheck.file
const s03 = (await a('/api/documents')).data.find(d => d.name === file)
const s03v1 = (await a(`/api/documents/${s03.id}`)).data
assert.equal(s03v1.content, v1Text, 'the loaded S03 is the sample v1')
const accept = async (f) => { assert.equal((await a(`/api/facts/${f.id}/review`, { method: 'POST', body: { decision: 'accept' } })).data.status, 'canon') }
const pending = (await a('/api/facts?status=pending')).data.filter(f => f.evidence.length && f.evidence.every(e => e.verified))
const onS03 = pending.filter(f => f.evidence.every(e => e.document_filename === file))
const onS04 = pending.filter(f => f.evidence.every(e => e.document_filename === 'S04-embers-and-oaths.md')).slice(0, 12)
for (const f of [...onS03, ...onS04]) await accept(f)
let canon = (await a('/api/facts?status=canon')).data
const byStatement = s => canon.find(f => f.statement === s)
const canonOnS03 = canon.filter(f => f.evidence.every(e => e.document_filename === file))
const idsS03 = sorted(canonOnS03.map(f => f.id))
console.log(`--  ${canonOnS03.length} canon facts on S03, ${onS04.length} on S04, ${canon.length} in all`)
assert.ok(canonOnS03.length >= 8 && onS04.length >= 5, 'a realistic amount of canon on the revised scene and beside it')
for (const s of [gold.recheck.outdated_gone, gold.recheck.outdated_twice, ...gold.recheck.unchanged]) assert.ok(byStatement(s), `gold fact is canon: ${s}`)
check('no support lost before a new version', canon.filter(f => f.support_lost).length, 0)
const before = {
  canon: canon.length, statements: new Map(canon.map(f => [f.id, f.statement])), ids: sorted(canon.map(f => f.id)),
  evidence: evidenceRows(projectId).length, repinAudit: auditCount('citation.repinned', projectId),
  s04Evidence: JSON.stringify(canon.filter(f => !idsS03.includes(f.id)).map(f => f.evidence.map(e => e.id))),
  other: JSON.stringify(rows(`select e.id, e.document_id, e.passage_id, e.quote, e.checked_version, e.repinned_to from evidence e join facts f on f.id = e.fact_id
    where f.project_id = ? and f.id not in (select value from json_each(?)) order by e.rowid`, projectId, JSON.stringify(idsS03))),
}
// What each quote does in v2, counted outside the server: once = re-pinned, otherwise lost.
const expectLost = canonOnS03.filter(f => f.evidence.some(e => count(v2Text, e.quote) !== 1))
check('v2: the gold names exactly two facts whose quote is gone or repeated', sorted(expectLost.map(f => f.statement)), sorted([gold.recheck.outdated_gone, gold.recheck.outdated_twice]))
const lostIds = sorted(expectLost.map(f => f.id))
const keptIds = idsS03.filter(id => !lostIds.includes(id))

const up2 = (await a('/api/documents', { method: 'POST', form: form(file, v2Text, s03.folder_id) })).data.results[0]
check('v2 is version 2 of the same document', [up2.status, up2.version], ['imported', 2])
check('the upload says: re-pinned = all but two, support lost = two, stale = every canon fact on the scene',
  [up2.repinned_facts, up2.support_lost_facts, up2.outdated_facts, up2.stale_facts], [keptIds.length, 2, 2, idsS03.length])
canon = (await a('/api/facts?status=canon')).data
const f2 = new Map(canon.map(f => [f.id, f]))
check('canon is the same before and after: count, ids, statements, status', [canon.length, sorted(canon.map(f => f.id)), canon.every(f => before.statements.get(f.id) === f.statement)], [before.canon, before.ids, true])
check('support lost: exactly the two facts (gone, repeated)', sorted(canon.filter(f => f.support_lost).map(f => f.id)), lostIds)
check('the gone one: 0 hits in v2, still cites v1, nothing else of it', [f2.get(byStatement(gold.recheck.outdated_gone).id).evidence.map(e => [e.document_version, e.recheck, e.recheck_count, e.support_lost, e.repinned_to]), f2.get(byStatement(gold.recheck.outdated_gone).id).evidence_history.length],
  [[[1, 'outdated', 0, true, null]], 0])
check('the repeated one: 2 hits in v2', f2.get(byStatement(gold.recheck.outdated_twice).id).evidence.map(e => [e.document_version, e.recheck_count, e.support_lost]), [[1, 2, true]])
const v2doc = (await a(`/api/documents/${up2.document_id}`)).data
for (const id of keptIds) {
  const f = f2.get(id)
  check(`re-pinned: ${f.statement.slice(0, 48)}`, [f.support_lost, f.recheck, f.evidence.map(e => [e.document_version, e.document_id, !!e.verified, e.repinned_to]), f.evidence_history.map(e => [e.document_version, !!e.repinned_to])],
    [false, null, f.evidence.map(e => [2, up2.document_id, true, null]), f.evidence_history.map(() => [1, true])])
  assert.ok(f.evidence.every(e => v2doc.passages.some(p => p.id === e.passage_id && p.text.includes(e.quote))), 'the new row cites its quote verbatim in a v2 passage')
  assert.ok(f.evidence_history.every(e => e.document_id === s03.id && e.repinned_to && f.evidence.some(c => c.id === e.repinned_to)), 'the old row names its replacement')
  assert.ok(f.evidence_history.every(e => s03v1.passages.some(p => p.id === e.passage_id && p.text.includes(e.quote))), 'the old quote still opens v1')
}
check('the other scene is untouched (same evidence rows, no re-pin)', [JSON.stringify(canon.filter(f => !idsS03.includes(f.id)).map(f => f.evidence.map(e => e.id))), canon.filter(f => !idsS03.includes(f.id)).every(f => !f.evidence_history.length && !f.support_lost)], [before.s04Evidence, true])
check('every other evidence row in the project is byte-for-byte the same', JSON.stringify(rows(`select e.id, e.document_id, e.passage_id, e.quote, e.checked_version, e.repinned_to from evidence e join facts f on f.id = e.fact_id
  where f.project_id = ? and f.id not in (select value from json_each(?)) order by e.rowid`, projectId, JSON.stringify(idsS03))), before.other)
const repinnedRows = keptIds.reduce((n, id) => n + f2.get(id).evidence.length, 0)
check('the ledger of evidence rows grew by exactly the re-pins', evidenceRows(projectId).length, before.evidence + repinnedRows)
check('every canon fact keeps at least one current verified citation; none cites the same quote twice at one version',
  canon.every(f => f.evidence.some(e => e.verified) && new Set(f.evidence.map(e => `${e.document_id}|${e.quote}`)).size === f.evidence.length), true)
check('audit: one citation.repinned per re-pinned fact, none for the flagged', auditCount('citation.repinned', projectId) - before.repinAudit, keptIds.length)
const stale2 = (await a('/api/audit')).data.find(e => e.event_type === 'citation.stale' && e.target_id === up2.document_id)
check('audit citation.stale: support lost vs re-pinned', [sorted(stale2.detail.support_lost_fact_ids), sorted(stale2.detail.repinned_fact_ids)], [lostIds, sorted(keptIds)])
check('no canon decision was made by the version', ['fact.rejected', 'fact.superseded', 'change.applied', 'candidate.auto_rejected'].map(t => auditCount(t, projectId)), [0, 0, 0, rows(`select count(*) n from audit_events where event_type = 'candidate.auto_rejected' and project_id = ?`, projectId)[0].n])
let stats = (await a('/api/stats')).data
check('stats: two to decide, nothing waiting for a confirm', [stats.recheck_outdated, stats.recheck_unchanged], [2, 0])
const lib = async () => (await a('/api/documents')).data.find(d => d.name === file)
check('Library row: two need a person', [(await lib()).stale_facts, (await lib()).outdated_facts], [2, 2])
let diff = (await a(`/api/documents/${up2.document_id}/diff?from=${s03.id}`)).data
check('diff v1 → v2: the two lost facts are listed (once each)', sorted(diff.rows.flatMap(r => r.facts).filter(x => x.outdated).map(x => x.id)), lostIds)
const mcpFact = (await a('/api/facts?status=canon')).data
assert.ok(mcpFact.length)

step('A2. The same text again, the confirm and keep still work')
const rowsBefore = evidenceRows(projectId).length
const auditBefore = rows('select count(*) n from audit_events where project_id = ?', projectId)[0].n
const again = (await a('/api/documents', { method: 'POST', form: form(file, v2Text, s03.folder_id) })).data.results[0]
check('the same v2 text is a duplicate: no new version', [again.status, again.same_as?.version], ['duplicate', 2])
check('...and no row, no audit event', [evidenceRows(projectId).length, rows('select count(*) n from audit_events where project_id = ?', projectId)[0].n], [rowsBefore, auditBefore])
check('a re-pinned fact has nothing to confirm', (await a('/api/facts/recheck', { method: 'POST', body: { action: 'confirm', fact_ids: [keptIds[0]] } })).data.skipped, [{ id: keptIds[0], reason: 'nothing_to_do' }])
// MCP reads it too: support_lost and the version each quote is pinned to; the replaced citations as history.
const tok = (await a('/api/agent-tokens', { method: 'POST', body: { name: 'Versions probe' } })).data.secret
assert.match(tok, /^sb_/)
let rpcId = 0
const tool = async (name, args) => {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }) })
  const text = await res.text()
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find(l => l.startsWith('data:')).slice(5))
  return JSON.parse(json.result.content[0].text)
}
const mcpLost = await tool('ct_get_fact', { fact_id: byStatement(gold.recheck.outdated_gone).id })
check('MCP: a support-lost fact says so and names the version it is pinned to', [mcpLost.support_lost, mcpLost.evidence.map(e => [e.support_lost, e.document_version, e.stale])], [true, [[true, 1, true]]])
const mcpKept = await tool('ct_get_fact', { fact_id: keptIds[0] })
check('MCP: a re-pinned fact is pinned to v2 and keeps its v1 quote as history', [mcpKept.support_lost, mcpKept.evidence.map(e => e.document_version), mcpKept.evidence_history.map(e => e.document_version)], [false, [2], [1]])
const goneFact = f2.get(byStatement(gold.recheck.outdated_gone).id)
const keep = (await a('/api/facts/recheck', { method: 'POST', body: { action: 'keep', evidence_ids: goneFact.evidence.map(e => e.id) } })).data
check('keep works on a support-lost citation', keep.done, goneFact.evidence.map(e => e.id))
canon = (await a('/api/facts?status=canon')).data
check('a kept citation no longer counts as lost support; the other still does', [canon.find(f => f.id === goneFact.id).support_lost, canon.filter(f => f.support_lost).length], [false, 1])

step('A3. Revert to v1 (v3), then v2 again (v4): no flapping')
const up3 = (await a('/api/documents', { method: 'POST', form: form(file, v1Text, s03.folder_id) })).data.results[0]
check('v1’s text again is a new version (v3)', [up3.status, up3.version], ['imported', 3])
canon = (await a('/api/facts?status=canon')).data
const f3 = new Map(canon.map(f => [f.id, f]))
check('v3: nothing lost, every S03 fact cites v3, canon unchanged', [canon.filter(f => f.support_lost).length, canon.length, idsS03.every(id => f3.get(id).evidence.every(e => e.document_version === 3 && !e.repinned_to))], [0, before.canon, true])
check('v3: the two came back with a new row each (history chain v1 → v3 for them, v1 → v2 → v3 for the rest)',
  [f3.get(lostIds[0]).evidence_history.map(e => e.document_version), f3.get(keptIds[0]).evidence_history.map(e => e.document_version)], [[1], [1, 2]])
check('v3: no flag, no duplicate tips', canon.every(f => new Set(f.evidence.map(e => `${e.document_id}|${e.quote}`)).size === f.evidence.length), true)
const rows3 = evidenceRows(projectId).length
const up4 = (await a('/api/documents', { method: 'POST', form: form(file, v2Text, s03.folder_id) })).data.results[0]
check('v2’s text again is a new version (v4); the same two lose support', [up4.version, up4.support_lost_facts, up4.repinned_facts], [4, 2, keptIds.length])
canon = (await a('/api/facts?status=canon')).data
check('v4: exactly the same two facts are flagged as in v2 (no flapping)', sorted(canon.filter(f => f.support_lost).map(f => f.id)), lostIds)
check('v4: rows grew by the re-pins only', evidenceRows(projectId).length - rows3, repinnedRows)
check('v4: canon count and statements unchanged', [canon.length, canon.every(f => before.statements.get(f.id) === f.statement)], [before.canon, true])
diff = (await a(`/api/documents/${up4.document_id}/diff?from=${up3.document_id}`)).data
check('diff v3 → v4 lists each lost quote once although they were re-pinned several times', sorted(diff.rows.flatMap(r => r.facts).filter(x => x.outdated).map(x => x.id)), lostIds)
const oldest = canon.find(f => f.id === keptIds[0])
const oldestRow = oldest.evidence_history.find(e => e.document_version === 1)
check('every old quote still opens the revision it came from (v1 passage holds it)', (await a(`/api/documents/${oldestRow.document_id}`)).data.passages.some(p => p.id === oldestRow.passage_id && p.text.includes(oldestRow.quote)), true)

// ───────────────────────────── B. A Bölüm-1-like chapter, one sentence changed
step('B. A chapter with one sentence changed')
const chapter = [
  '# Bölüm 1: Bern',
  'Thomas Brandt, Bern’deki CERN laboratuvarına 14 Mart sabahı vardığında kar yağıyordu.',
  'Odasının anahtarını yaşlı bekçi Weber verdi ve ona hiçbir şey sormadı.',
  '“Dedektör gece boyunca sessizdi,” dedi Elena, kahvesini karıştırarak.',
  'Thomas, sinyalin bir kara delikten geldiğini düşünmüyordu; ölçümler başka bir şey söylüyordu.',
  'Elena üç yıldır aynı ekipte çalışıyordu ve Thomas’a tam olarak güveniyordu.',
  'Akşam saat dokuzda sistem yeniden başladı ve ekranda tek bir çizgi belirdi.',
  'Weber gece nöbetini bırakıp eve gitmek istedi ama Thomas ondan kalmasını rica etti.',
  'Dedektörün kayıtları sabaha kadar Elena’nın dizüstü bilgisayarında saklandı.',
  'Ertesi gün Thomas kararını verdi: veriyi kimseyle paylaşmayacaktı.',
].join('\n\n')
const chapterName = `bolum-1-${run}.md`
const upC = (await a('/api/documents', { method: 'POST', form: form(chapterName, chapter) })).data.results[0]
assert.equal(upC.status, 'imported')
const mk = async (quote, statement) => {
  const r = (await a('/api/facts', { method: 'POST', body: { to: 'canon', document_id: upC.document_id, quote, kind: 'claim', subject: 'Scene', predicate: 'says', statement: `${statement} (${run})` } })).data
  assert.equal(r.status, 'canon', JSON.stringify(r))
  return r.id
}
const changed = 'Thomas, sinyalin bir kara delikten geldiğini düşünmüyordu; ölçümler başka bir şey söylüyordu.'
const quotes = [
  ['Bern’deki CERN laboratuvarına 14 Mart sabahı vardığında kar yağıyordu', 'Thomas arrives at CERN on 14 March.'],
  ['Odasının anahtarını yaşlı bekçi Weber verdi', 'Weber gives Thomas the key.'],
  ['“Dedektör gece boyunca sessizdi,” dedi Elena', 'Elena says the detector was silent overnight.'],
  ['sinyalin bir kara delikten geldiğini düşünmüyordu', 'Thomas does not think the signal is a black hole.'], // changed sentence, fact 1
  ['ölçümler başka bir şey söylüyordu', 'The measurements say something else.'], // changed sentence, fact 2
  ['Elena üç yıldır aynı ekipte çalışıyordu', 'Elena has worked on the team for three years.'],
  ['Akşam saat dokuzda sistem yeniden başladı', 'The system restarts at nine in the evening.'],
  ['Weber gece nöbetini bırakıp eve gitmek istedi', 'Weber wants to leave his night watch.'],
  ['Ertesi gün Thomas kararını verdi', 'Thomas decides the next day.'],
]
const bIds = []
for (const [q, s] of quotes) bIds.push(await mk(q, s))
const lostB = sorted([bIds[3], bIds[4]])
canon = (await a('/api/facts?status=canon')).data
const canonBefore = canon.length
const flaggedElsewhere = sorted(canon.filter(f => f.support_lost).map(f => f.id)) // A's two on S03 (v4), none on the chapter
const evBefore = evidenceRows(projectId).length
// One sentence changed (the one two facts cite), and a typography-only edit elsewhere: straight quotes for curly ones in a sentence
// that is NOT the changed one is not a change of words, so it stays re-pinned (with the characters v2 writes).
const chapter2 = chapter.replace(changed, 'Thomas, sinyalin bir kara delikten geldiğinden artık emindi; ölçümler bunu doğruluyordu.')
  .replace('“Dedektör gece boyunca sessizdi,” dedi Elena', '"Dedektör gece boyunca sessizdi," dedi Elena')
assert.notEqual(chapter2, chapter)
const upC2 = (await a('/api/documents', { method: 'POST', form: form(chapterName, chapter2) })).data.results[0]
check('B: v2 uploaded; nine canon facts on it, two lose support, seven are re-pinned', [upC2.version, upC2.stale_facts, upC2.support_lost_facts, upC2.repinned_facts], [2, 9, 2, 7])
canon = (await a('/api/facts?status=canon')).data
const fb = new Map(canon.map(f => [f.id, f]))
check('B: exactly the facts citing the changed sentence are flagged', sorted(canon.filter(f => f.support_lost && bIds.includes(f.id)).map(f => f.id)), lostB)
check('B: nothing else changed: the facts flagged elsewhere (Ashbell S03) are the same ones, canon count is the same', [sorted(canon.filter(f => f.support_lost && !bIds.includes(f.id)).map(f => f.id)), canon.length], [flaggedElsewhere, canonBefore])
check('B: the seven others cite v2 now and keep their v1 row as history', bIds.filter(id => !lostB.includes(id)).map(id => [fb.get(id).evidence.map(e => e.document_version), fb.get(id).evidence_history.map(e => e.document_version)]), Array(7).fill([[2], [1]]))
check('B: the typography-only edit re-pinned with the characters v2 writes', [fb.get(bIds[2]).support_lost, fb.get(bIds[2]).evidence[0].quote.startsWith('"')], [false, true])
check('B: the evidence ledger grew by seven', evidenceRows(projectId).length - evBefore, 7)
// A re-upload of the chapter after the one-sentence change keeps working: v3 = v1 again restores the sentence, no flag left.
const upC3 = (await a('/api/documents', { method: 'POST', form: form(chapterName, chapter) })).data.results[0]
check('B: back to the first wording (v3): flags cleared, nine re-pinned', [upC3.version, upC3.support_lost_facts, upC3.repinned_facts], [3, 0, 9])
canon = (await a('/api/facts?status=canon')).data
check('B: no fact on the chapter is flagged', canon.filter(f => bIds.includes(f.id) && f.support_lost).length, 0)

// ───────────────────────────── C. Other readers
step('C. Other readers of a fact: MCP, the one-quote-once invariant, a change on a re-pinned fact')
const lastRepinned = canon.find(f => f.id === bIds[0])
check('the fact page and facts list agree (support_lost, evidence_history present)', [typeof lastRepinned.support_lost, Array.isArray(lastRepinned.evidence_history), lastRepinned.evidence_history.map(e => e.document_version)], ['boolean', true, [1, 2]])
const change = (await a('/api/changes', { method: 'POST', body: { target_fact_id: bIds[0], proposed_statement: `Thomas arrives at CERN on 15 March. (${run})`, rationale: 'probe' } })).data
assert.ok(change.id, JSON.stringify(change))
check('impact names the chapter once although the fact has three evidence rows', change.impact.filter(i => i.target_type === 'document' && i.target_id === upC3.document_id).length, 1)
check('...and cites one evidence id for it (the current row)', change.impact.find(i => i.target_type === 'document').evidence_ids.length, 1)
const applied = await a(`/api/changes/${change.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'probe' } })
check('a change applied to a re-pinned fact cites its current citation, with that citation\'s history (no stale tip on the new version)', [applied.data.status, (await a('/api/facts?status=canon')).data.filter(f => f.supersedes_id === bIds[0]).map(f => [f.support_lost, f.evidence.map(e => e.document_version), f.evidence_history.map(e => e.document_version)])], ['applied', [[false, [3], [1, 2]]]])
// A version imported while the change is applied (an edit elsewhere in the chapter): the applied fact's copy of the citation is
// re-pinned to v4. A second proposal, still pending, saved its impact report with bIds[5]'s v3 row, which v4 re-pins: the report
// still names that row.
const pendingChange = (await a('/api/changes', { method: 'POST', body: { target_fact_id: bIds[5], proposed_statement: `Elena has worked on the team for four years. (${run})`, rationale: 'probe' } })).data
assert.ok(pendingChange.id, JSON.stringify(pendingChange))
const upC4 = (await a('/api/documents', { method: 'POST', form: form(chapterName, `${chapter}\n\nKar gece boyunca durmadı.`) })).data.results[0]
check('B: v4 (a sentence added at the end) re-pins the applied fact and the eight others', [upC4.version, upC4.support_lost_facts, upC4.repinned_facts], [4, 0, 9])
const savedImpact = (await a('/api/changes')).data.find(c => c.id === pendingChange.id).impact.find(i => i.target_type === 'document')
const allFacts = [...(await a('/api/facts?status=canon')).data, ...(await a('/api/facts?status=superseded')).data]
const savedRow = allFacts.flatMap(f => [...f.evidence, ...f.evidence_history]).find(e => e.id === savedImpact.evidence_ids[0])
check('the saved impact report still finds its source (as history on v3, re-pinned since)', [!!savedRow, savedRow?.document_version, !!savedRow?.repinned_to, allFacts.flatMap(f => f.evidence).some(e => e.id === savedImpact.evidence_ids[0])], [true, 3, true, false])
const readerV3 = (await a(`/api/documents/${upC3.document_id}`)).data
const marked = readerV3.facts.flatMap(f => [...f.evidence, ...f.evidence_history]).find(e => e.verified && e.passage_id === savedRow.passage_id)?.quote
check('the reader on v3 still marks that quote in its passage (the history row)', [marked, readerV3.passages.find(p => p.id === savedRow.passage_id).text.includes(marked)], [savedRow.quote, true])
const revert = await a(`/api/changes/${change.id}/revert`, { method: 'POST', body: { rationale: 'probe' } })
const reverted = (await a('/api/facts?status=canon')).data.filter(f => f.origin === `revert:${change.id}`)
check('...and its revert after v4 cites v4 (where the citation stands now), once, not lost, with its history (v1, v2, v3)', [revert.data.status, reverted.map(f => [f.support_lost, f.recheck, f.evidence.map(e => [e.document_version, e.document_id, e.support]), f.evidence_history.map(e => e.document_version)])],
  ['reverted', [[false, null, [[4, upC4.document_id, 'states']], [1, 2, 3]]]])
check('the reverted citation holds the original quote in a v4 passage', (await a(`/api/documents/${upC4.document_id}`)).data.passages.some(p => p.id === reverted[0].evidence[0].passage_id && p.text.includes(reverted[0].evidence[0].quote)), true)
const orphan = rows(`select count(*) n from evidence e join facts f on f.id = e.fact_id where f.project_id = ? and f.status = 'canon' and e.verified = 1
  and not exists (select 1 from evidence x where x.fact_id = e.fact_id and x.repinned_to is null)`, projectId)[0].n
check('every canon fact has a current (not re-pinned) row', orphan, 0)
check('no row points at itself or at a row of another fact', rows(`select count(*) n from evidence e left join evidence t on t.id = e.repinned_to where e.repinned_to is not null and (t.id is null or t.fact_id != e.fact_id or t.id = e.id)`)[0].n, 0)

// ───────────────────────────── D. Emphasis put around the words, then taken away
step('D. v1 "herring at dawn" → v2 "_red herring_ at dawn" → v3 = v1')
const herringName = `herring-${run}.md`
const h1 = 'Ves watches the herring at dawn from the Bell Gate.\n\nThe gate stays shut until the bell.'
const h2 = 'Ves watches the _red herring_ at dawn from the Bell Gate.\n\nThe gate stays shut until the bell.'
const upH1 = (await a('/api/documents', { method: 'POST', form: form(herringName, h1) })).data.results[0]
const hFact = (await a('/api/facts', { method: 'POST', body: { to: 'canon', document_id: upH1.document_id, quote: 'herring at dawn', kind: 'claim', subject: 'Ves', predicate: 'watches', statement: `Ves watches the herring at dawn. (${run})` } })).data
check('D: the fact cites "herring at dawn" on v1', [hFact.status, (await a('/api/facts?status=canon')).data.find(f => f.id === hFact.id).evidence.map(e => e.quote)], ['canon', ['herring at dawn']])
const upH2 = (await a('/api/documents', { method: 'POST', form: form(herringName, h2) })).data.results[0]
check('D: v2 (italics around the words) re-pins it, nothing lost', [upH2.version, upH2.repinned_facts, upH2.support_lost_facts], [2, 1, 0])
let hf = (await a('/api/facts?status=canon')).data.find(f => f.id === hFact.id)
// v2 spells the words only with the emphasis taken in, so the row stores v2's own characters (the reader marks them by plain search).
check('D: on v2 the citation holds v2\'s characters, verbatim in its passage', [hf.support_lost, hf.evidence.map(e => [e.document_version, e.quote])], [false, [[2, '_red herring_ at dawn']]])
const upH3 = (await a('/api/documents', { method: 'POST', form: form(herringName, h1) })).data.results[0]
check('D: v3 = v1\'s text is a new version; re-pinned, nothing lost (the original quote is looked for, not v2\'s wider one)', [upH3.version, upH3.repinned_facts, upH3.support_lost_facts], [3, 1, 0])
hf = (await a('/api/facts?status=canon')).data.find(f => f.id === hFact.id)
check('D: v3 cites the original quote again, unchanged', [hf.support_lost, hf.evidence.map(e => [e.document_version, e.quote]), hf.evidence_history.map(e => [e.document_version, e.quote])],
  [false, [[3, 'herring at dawn']], [[1, 'herring at dawn'], [2, '_red herring_ at dawn']]])

// ───────────────────────────── E. One current citation per fact and passage
step('E. Two current rows of one fact (v1 and v2, a late extraction\'s shape) become one')
const twiceName = `logs-${run}.md`
const t1 = 'Elena keeps the detector logs on her laptop.\n\nWeber locks the door at night.'
const upT1 = (await a('/api/documents', { method: 'POST', form: form(twiceName, t1) })).data.results[0]
const tFact = (await a('/api/facts', { method: 'POST', body: { to: 'canon', document_id: upT1.document_id, quote: 'Elena keeps the detector logs on her laptop', kind: 'claim', subject: 'Elena', predicate: 'keeps', statement: `Elena keeps the logs. (${run})` } })).data
assert.equal(tFact.status, 'canon')
const upT2 = (await a('/api/documents', { method: 'POST', form: form(twiceName, `${t1}\n\nThe snow keeps falling.`) })).data.results[0]
assert.equal(upT2.repinned_facts, 1)
const v1Row = rows('select id from evidence where fact_id = ? and document_id = ?', tFact.id, upT1.document_id)[0].id
// The shape c181r found after a late recording extraction: the v1 row current again beside the v2 row (same words, no re-pin yet).
const unpin = () => {
  const w = new DatabaseSync(dbPath, { timeout: 5000 })
  try { w.prepare('update evidence set repinned_to = null where id = ?').run(v1Row) } finally { w.close() }
}
const current = id => rows('select count(*) n, count(distinct passage_id) p, count(distinct quote) q from evidence where fact_id = ? and repinned_to is null', id)[0]
unpin()
check('E: two current rows (v1, v2) on one fact', [current(tFact.id).n, (await a('/api/facts?status=canon')).data.find(f => f.id === tFact.id).evidence.map(e => e.document_version)], [2, [1, 2]])
const tRows = evidenceRows(projectId).length
check('E: a person confirms the v1 row', (await a('/api/facts/recheck', { method: 'POST', body: { action: 'confirm', fact_ids: [tFact.id] } })).data.done, [tFact.id])
check('E: ...it joins the v2 row: no new row, one current citation', [evidenceRows(projectId).length - tRows, { ...current(tFact.id) }, rows('select repinned_to from evidence where id = ?', v1Row)[0].repinned_to],
  [0, { n: 1, p: 1, q: 1 }, rows('select id from evidence where fact_id = ? and document_id = ?', tFact.id, upT2.document_id)[0].id])
unpin()
const upT3 = (await a('/api/documents', { method: 'POST', form: form(twiceName, `${t1}\n\nThe snow stops.`) })).data.results[0]
check('E: v3 re-pins the fact once', [upT3.version, upT3.repinned_facts, upT3.support_lost_facts], [3, 1, 0])
const v3Row = rows('select id from evidence where fact_id = ? and document_id = ? and repinned_to is null', tFact.id, upT3.document_id)
check('E: one current row on v3; both old rows point at it', [{ ...current(tFact.id) }, v3Row.length, rows('select count(*) n from evidence where fact_id = ? and repinned_to = ?', tFact.id, v3Row[0]?.id)[0].n], [{ n: 1, p: 1, q: 1 }, 1, 2])
const tf = (await a('/api/facts?status=canon')).data.find(f => f.id === tFact.id)
check('E: the fact reads one citation on v3, not lost', [tf.support_lost, tf.evidence.map(e => e.document_version), sorted(tf.evidence_history.map(e => e.document_version))], [false, [3], [1, 2]])
check('every canon fact in the project has exactly one current row per passage and quote', rows(`select count(*) n from (select e.fact_id, e.passage_id, e.quote, count(*) c from evidence e join facts f on f.id = e.fact_id
  where f.project_id = ? and f.status = 'canon' and e.repinned_to is null and e.verified = 1 group by 1, 2, 3 having c > 1)`, projectId)[0].n, 0)

// ───────────────────────────── G. A revert after a re-pin keeps the original quote and passage
// (c181r2: the revert carried the current citation but not its history, so the restored fact lost the quote as first cited.)
step('G. v1 cite → apply a change → v2 re-pins (emphasis) → revert → v1 text again')
const gName = `gate-${run}.md`
const g1 = 'Ves watches the herring at dawn from the Salt Gate.\n\nThe tide turns at noon.'
const g2 = 'Ves watches the _red herring_ at dawn from the Salt Gate.\n\nThe tide turns at noon.'
const upG1 = (await a('/api/documents', { method: 'POST', form: form(gName, g1) })).data.results[0]
const gFact = (await a('/api/facts', { method: 'POST', body: { to: 'canon', document_id: upG1.document_id, quote: 'herring at dawn', kind: 'claim', subject: 'Ves', predicate: 'watches', statement: `Ves watches the herring at dawn by the gate. (${run})` } })).data
assert.equal(gFact.status, 'canon')
const gChange = (await a('/api/changes', { method: 'POST', body: { target_fact_id: gFact.id, proposed_statement: `Ves watches the herring at noon by the gate. (${run})`, rationale: 'probe' } })).data
assert.equal((await a(`/api/changes/${gChange.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'probe' } })).data.status, 'applied')
const upG2 = (await a('/api/documents', { method: 'POST', form: form(gName, g2) })).data.results[0]
check('G: v2 (italics) re-pins the applied fact', [upG2.version, upG2.repinned_facts, upG2.support_lost_facts], [2, 1, 0])
assert.equal((await a(`/api/changes/${gChange.id}/revert`, { method: 'POST', body: { rationale: 'probe' } })).data.status, 'reverted')
const gRestored = () => a('/api/facts?status=canon').then(r => r.data.find(f => f.origin === `revert:${gChange.id}`))
let gf = await gRestored()
check('G: the restored fact cites v2 now and keeps the v1 citation (the quote as first cited) as history',
  [gf.support_lost, gf.evidence.map(e => [e.document_version, e.quote, e.support]), gf.evidence_history.map(e => [e.document_version, e.quote])],
  [false, [[2, '_red herring_ at dawn', 'states']], [[1, 'herring at dawn']]])
const readerG1 = (await a(`/api/documents/${upG1.document_id}`)).data
const gPassage = readerG1.passages.find(p => p.text.includes('herring at dawn')).id
const canonCites = readerG1.facts.filter(f => f.status === 'canon').flatMap(f => [...f.evidence, ...f.evidence_history ?? []])
check('G: the reader on the v1 passage marks the quote (as the page computes activeQuote, canon facts only)', canonCites.find(e => e.verified && e.passage_id === gPassage)?.quote, 'herring at dawn')
const upG3 = (await a('/api/documents', { method: 'POST', form: form(gName, g1) })).data.results[0]
check('G: v3 = v1\'s text re-pins the restored fact, nothing lost', [upG3.version, upG3.repinned_facts, upG3.support_lost_facts], [3, 1, 0])
gf = await gRestored()
check('G: v3 cites the original quote again', [gf.support_lost, gf.evidence.map(e => [e.document_version, e.quote]), gf.evidence_history.map(e => [e.document_version, e.quote])],
  [false, [[3, 'herring at dawn']], [[1, 'herring at dawn'], [2, '_red herring_ at dawn']]])

// ───────────────────────────── F. Gold passage scoring compares the sample's own revision
step('F. Ashbell S03 with a heading prepended: gold passages score on v1 lines')
assert.ok((await a('/api/projects', { method: 'POST', body: { name: `Ashbell eval ${run}`, studio_id: studio.id } })).data.id)
assert.equal((await a('/api/demo/load', { method: 'POST', body: { set: 'ashbell-pass' } })).status, 200)
const goldS03 = gold.passages.filter(g => g.file === file)
check('F: the gold names four passages on S03', goldS03.length, 4)
const pendingF = (await a('/api/facts?status=pending')).data
for (const g of goldS03) {
  const f = pendingF.find(x => x.statement === g.statement && x.evidence.some(e => e.verified))
  assert.ok(f, `gold S03 candidate is pending: ${g.statement}`)
  await accept(f)
}
const evalPassages = async () => (await a('/api/eval', { method: 'POST' })).data.results.find(r => r.key === 'passages')
const s03F = (await a('/api/documents')).data.find(d => d.name === file)
const onV1 = (await a('/api/facts?status=canon')).data
check('F: before: each gold S03 fact cites its gold line on v1 (so the score counts them)', goldS03.map(g => onV1.find(x => x.statement === g.statement).evidence.some(e => e.document_version === 1 && e.start_line <= g.line && g.line <= e.end_line)), goldS03.map(() => true))
const before6 = METRICS_ADMIN ? await evalPassages() : null
// One of them goes through a change before the new version and a revert after it (c181r2): the restored fact must still score.
const fChangeOn = onV1.find(x => x.statement === goldS03[0].statement)
const fChange = (await a('/api/changes', { method: 'POST', body: { target_fact_id: fChangeOn.id, proposed_statement: `${goldS03[0].statement} (changed ${run})`, rationale: 'probe' } })).data
assert.equal((await a(`/api/changes/${fChange.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'probe' } })).data.status, 'applied')
const upF = (await a('/api/documents', { method: 'POST', form: form(file, `# Draft: the inn at night\n\n${v1Text}`, s03F.folder_id) })).data.results[0]
check('F: S03 v2 (a heading prepended) re-pins the four, nothing lost', [upF.version, upF.support_lost_facts, upF.repinned_facts >= 4], [2, 0, true])
assert.equal((await a(`/api/changes/${fChange.id}/revert`, { method: 'POST', body: { rationale: 'probe' } })).data.status, 'reverted')
const canonF = (await a('/api/facts?status=canon')).data
check('F: the reverted gold fact is back in its gold wording', canonF.filter(x => x.statement === goldS03[0].statement).map(x => x.origin), [`revert:${fChange.id}`])
check('F: every gold S03 fact now cites v2, two lines lower than the gold line, with its v1 row as history',
  goldS03.map(g => { const f = canonF.find(x => x.statement === g.statement); return [f.support_lost, f.evidence.map(e => [e.document_version, e.start_line - g.line]), f.evidence_history.map(e => e.document_version)] }),
  goldS03.map(() => [false, [[2, 2]], [1]]))
if (METRICS_ADMIN) {
  const after6 = await evalPassages()
  check('F: /api/eval passages: the same before and after the change, the heading and the revert', [after6.num, after6.den], [before6.num, before6.den])
} else console.log('SKIP F: /api/eval needs METRICS_ADMIN_EMAIL (a listed site admin); check-all sets it')

console.log('\nversions-keep-work probe: all checks passed')
