// Merge two pending candidates, possible-duplicate suggestions and "Not the same", against a running server (mock mode):
//   node scripts/review-merge-probe.mjs <baseUrl> [<server cwd>/.data/storybible.db]
// Throwaway accounts, own project, Sherlock Holmes + fresh projects for master invariants:
//   - dup_with on the 7 planted Sherlock pairs and not on Watson;
//   - merge keeping a wording (survivor pending, absorbed rejected with merged_into { id, statement, status }, citations copied
//     with merged_from, audit row, re-extraction does not make absorbed again);
//   - own wording + malformed corrected + stale fingerprint (covering time/value) + sole story time kept;
//   - merge and accept through the single accept path (including CONTRADICTS_PUBLISHED & acknowledge_published; merge stays when
//     accept is refused);
//   - reopen undoes a merge (pending/rejected survivor loses donated citations, canon survivor keeps them, chained merges 409
//     MERGE_ORDER, genuine duplicate 409 ALREADY_IN_REVIEW, two-connection lock races);
//   - Not the same (idempotent, audited, survives review re-run);
//   - bulk accept-verified skips possible_duplicate and Not the same brings them back in;
//   - master invariants: fact_entities links (participants, speaker, linked_from "Also on", missingLinks === 0), evidence.repinned_to
//     chains copied whole (never a second current row for same fact/passage/quote), spoken claims never paired with plain sentences
//     or another speaker, role/type switch and new document version closing/moving one of the two, entity runs' result counts,
//     entity merge/unmerge (canonical names), guest copy (snapshotProject) and project reset;
//   - viewer 403, another project 404, MCP refused FORBIDDEN before any tool runs.
// PROBE_SOFT=1 reports every failed check and exits 1 at the end.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { candidateFingerprint } from '../shared/utils/review.ts'
import { missingLinks } from '../server/utils/fact-links-core.ts'
import { copyTablesOf, snapshotProject } from '../server/utils/project-copy.ts'

const base = process.argv[2] ?? 'http://localhost:3000'
const dbPath = process.argv[3]
const run = Date.now().toString(36)

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const soft = process.env.PROBE_SOFT === '1'
let softFails = 0
const failed = (e) => { if (!soft) throw e; softFails++; console.log(`FAIL ${String(e.message).split('\n')[0].slice(0, 260)}`) }
const check = (label, actual, expected) => { try { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual).slice(0, 90)})`) } catch (e) { failed(e) } }
const ok = (label, cond, detail) => { try { assert.ok(cond, `${label}: ${JSON.stringify(detail)?.slice(0, 300)}`); console.log(`ok  ${label}`) } catch (e) { failed(e) } }
async function account(name, project) {
  const c = client()
  assert.equal((await c('/api/auth/signup', { method: 'POST', body: { name, email: `${name.toLowerCase()}-${run}@probe.test`, password: 'correct horse' } })).status, 200)
  if (project) {
    const studio = (await c('/api/studios', { method: 'POST', body: { name: `${name} Studio` } })).data
    await c('/api/projects', { method: 'POST', body: { name: project, studio_id: studio.id, auto_extract: true } })
  }
  return c
}
const norm = s => s.replace(/\s+/g, ' ').trim()
const code = r => r.data?.data?.code ?? r.data?.statusMessage

const ada = await account('Ada', 'Merge probe')
const pid = (await ada('/api/me')).data.current.project.id
check('Sherlock sample loads', (await ada('/api/demo/load', { method: 'POST', body: { set: 'sherlock-holmes' } })).status, 200)
const link = (await ada('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } })).data
const vic = await account('Vic')
check('a viewer joins', (await vic(`/api/invites/${link.token}/accept`, { method: 'POST' })).status, 200)
await vic(`/api/projects/${pid}/switch`, { method: 'POST' })
const sam = await account('Sam', 'Somebody else')

const pending = async (c = ada) => (await c('/api/facts?status=pending')).data
const rejected = async (c = ada) => (await c('/api/facts?status=rejected')).data
const canon = async (c = ada) => (await c('/api/facts?status=canon')).data
const fp = f => candidateFingerprint(f)
const rows = await pending()
const find = (list, s) => list.find(f => norm(f.statement) === norm(s))
const need = (list, s) => { const f = find(list, s); assert.ok(f, `missing candidate: ${s}`); return f }
const auditOf = async (type, target, c = ada) => (await c('/api/audit')).data.filter(e => e.event_type === type && (!target || e.target_id === target))
const db = dbPath ? new DatabaseSync(dbPath, { timeout: 5000 }) : null

// ---------- The suggestions: every pending row has dup_with; the planted pairs are offered, Watson's is not ----------
ok('every pending row carries dup_with (an array)', rows.length > 100 && rows.every(f => Array.isArray(f.dup_with)), rows.length)
ok('rejected and canon rows carry merged_into null', (await rejected()).every(f => f.merged_into === null) && (await canon()).every(f => f.merged_into === null), null)
const PLANTED = [
  ['Holmes is a consulting detective.', 'Holmes is the only unofficial consulting detective.'],
  ['Half of the treasure rightfully belongs to Mary.', 'Mary owns half of the Agra treasure.'],
  ["Drebber's body was discovered in an empty house in the Brixton Road.", 'Drebber was found in the Brixton Road at two in the morning.'],
  ['Stangerson is secretary to Drebber.', "Stangerson's employer is Drebber as his private secretary."],
  ['Jefferson Hope is engaged to Lucy Ferrier.', 'Lucy was to have married Jefferson Hope.'],
  ['Lucy Ferrier is adopted by John Ferrier.', 'John Ferrier is the adoptive father of Lucy.'],
  ['The steam launch Aurora is owned by Mordecai Smith.', 'Mordecai Smith left in the steam launch Aurora.'],
]
const pair = (list, i) => PLANTED[i].map(s => need(list, s))
// The Drebber pair (index 2) says two different things about one place, so it isn't offered; a person can still merge it below.
const NOT_OFFERED = 2
for (const [i, [a]] of PLANTED.entries()) {
  const [x, y] = pair(rows, i)
  if (i === NOT_OFFERED) { ok('the Drebber pair is not offered', !x.dup_with.includes(y.id) && !y.dup_with.includes(x.id), [x.dup_with, y.dup_with]); continue }
  ok(`planted pair ${i + 1} is offered both ways: ${a.slice(0, 40)}…`, x.dup_with.includes(y.id) && y.dup_with.includes(x.id), [x.dup_with, y.dup_with])
}
const wShoulder = need(rows, "Watson's wound is on his shoulder.")
const wLeg = need(rows, "Watson's wound is in his leg.")
ok('Watson shoulder/leg (same subject and predicate, different value) is not offered', !wShoulder.dup_with.includes(wLeg.id) && !wLeg.dup_with.includes(wShoulder.id), wShoulder.dup_with)
ok('a suggestion points only at other pending candidates of the project', rows.every(f => f.dup_with.every(id => id !== f.id && rows.some(r => r.id === id))), null)

const merge = (c, body) => c('/api/facts/merge', { method: 'POST', body })
const bodyOf = (keep, absorb, extra = {}) => ({ keep_id: keep.id, absorb_id: absorb.id, fingerprints: { keep: fp(keep), absorb: fp(absorb) }, ...extra })

// ---------- Bulk accept-verified skips possible_duplicate ----------
{
  const [h1, h2] = pair(rows, 0)
  const bulkDup = await ada('/api/facts/accept-verified', { method: 'POST', body: { items: [{ id: h1.id, fingerprint: fp(h1) }, { id: h2.id, fingerprint: fp(h2) }] } })
  check('accept-verified skips open duplicate pairs with possible_duplicate', [bulkDup.status, bulkDup.data.accepted, bulkDup.data.skipped], [200, [], [{ id: h1.id, reason: 'possible_duplicate' }, { id: h2.id, reason: 'possible_duplicate' }]])
}

// ---------- Refusals write nothing ----------
const [h1, h2] = pair(rows, 0)
const auditBefore = (await ada('/api/audit')).data.length
check('viewer: merge 403', (await merge(vic, bodyOf(h1, h2))).status, 403)
check('viewer: dismiss 403', (await vic('/api/facts/duplicates/dismiss', { method: 'POST', body: { a_id: h1.id, b_id: h2.id } })).status, 403)
check('another project: merge 404', (await merge(sam, bodyOf(h1, h2))).status, 404)
check('another project: dismiss 404', (await sam('/api/facts/duplicates/dismiss', { method: 'POST', body: { a_id: h1.id, b_id: h2.id } })).status, 404)
check('signed out: merge 401', (await client()('/api/facts/merge', { method: 'POST', body: bodyOf(h1, h2) })).status, 401)
check('no ids: 400', (await merge(ada, {})).status, 400)
check('the same id twice: 400', code(await merge(ada, bodyOf(h1, h1))), 'SAME_CANDIDATE')
check('no fingerprints: 400', code(await merge(ada, { keep_id: h1.id, absorb_id: h2.id })), 'FINGERPRINTS_REQUIRED')
check('an unknown id: 404', (await merge(ada, { ...bodyOf(h1, h2), absorb_id: 'fact_0000000000000000' })).status, 404)
check('evidence_ids that are not the absorbed one’s verified rows: 400', code(await merge(ada, bodyOf(h1, h2, { evidence_ids: [h1.evidence[0].id] }))), 'BAD_EVIDENCE')
const stale = await merge(ada, { ...bodyOf(h1, h2), fingerprints: { keep: fp(h1), absorb: 'x' + fp(h2) } })
check('stale fingerprint: 409 CANDIDATE_CHANGED naming the absorbed one', [stale.status, code(stale), stale.data.data.changed], [409, 'CANDIDATE_CHANGED', [h2.id]])
const staleBoth = await merge(ada, { ...bodyOf(h1, h2), fingerprints: { keep: 'x', absorb: 'y' } })
check('both stale: both named', staleBoth.data.data.changed.sort(), [h1.id, h2.id].sort())
const after = await pending()
check('nothing was written by any refusal', [find(after, h1.statement).id, find(after, h2.statement).id, (await ada('/api/audit')).data.length], [h1.id, h2.id, auditBefore])

// ---------- Merge A: keep this wording; survivor pending, absorbed rejected with merged_into, citations copied ----------
const keepEvidenceBefore = h1.evidence.length
const mA = await merge(ada, bodyOf(h1, h2))
check('merge keeping a wording: survivor stays pending, its citations copied', [mA.status, mA.data.keep_id, mA.data.absorbed_id, mA.data.status, mA.data.copied, mA.data.accept_error], [200, h1.id, h2.id, 'pending', h2.evidence.filter(e => e.verified).length, undefined])
const afterA = await pending()
const survivorA = afterA.find(f => f.id === h1.id)
ok('survivor: same wording, still pending, no longer offered the absorbed one', survivorA.statement === h1.statement && !survivorA.dup_with.includes(h2.id), survivorA.dup_with)
check('survivor holds both citations', survivorA.evidence.length, keepEvidenceBefore + mA.data.copied)
ok('absorbed is not pending', !afterA.some(f => f.id === h2.id), null)
const absorbedA = (await rejected()).find(f => f.id === h2.id)
check('absorbed: rejected, merged_into names survivor + status, reason, person decided', [absorbedA.status, absorbedA.merged_into, absorbedA.rationale, !!absorbedA.decided_by, absorbedA.decided_by_name], ['rejected', { id: h1.id, statement: h1.statement, status: 'pending' }, `Merged into: ${h1.statement}`, true, 'Ada'])
const evA = survivorA.evidence.filter(e => !h1.evidence.some(o => o.id === e.id))
check('copied citations are the absorbed one’s verified quotes in its passages', evA.map(e => [e.quote, e.passage_id, e.verified]).sort(), h2.evidence.filter(e => e.verified).map(e => [e.quote, e.passage_id, 1]).sort())
if (db) {
  const merged = db.prepare('select merged_from, count(*) n from evidence where fact_id = ? and merged_from is not null group by merged_from').all(h1.id)
  check('db: copied rows carry merged_from = the absorbed id', merged.map(r => [r.merged_from, Number(r.n)]), [[h2.id, mA.data.copied]])
  check('db: missingLinks is empty after merge', missingLinks(db, pid), [])
}
const auditA = (await auditOf('candidate.merged', h1.id))[0]
ok('audit candidate.merged on survivor', auditA && auditA.detail.absorbed_id === h2.id && auditA.detail.keep_id === h1.id && auditA.detail.before.keep === h1.statement && auditA.detail.before.absorbed === h2.statement && auditA.detail.kept === 'keep' && auditA.detail.evidence_copied === mA.data.copied && auditA.actor_name === 'Ada', auditA)
check('merging again: absorbed is no longer pending, 409', [(await merge(ada, bodyOf(h1, h2))).status], [409])

// Extraction never makes the absorbed candidate again: a person's rejection stands.
const docOf = f => f.evidence[0].document_id
const reextract = await ada(`/api/documents/${docOf(h2)}/extract`, { method: 'POST' })
ok('re-extracting the absorbed one’s document works', reextract.status === 200, reextract.data)
const all = [...await pending(), ...await rejected(), ...await canon()]
check('…and makes no second copy of the absorbed candidate', all.filter(f => norm(f.statement) === norm(h2.statement)).map(f => [f.id, f.status]), [[h2.id, 'rejected']])

// ---------- Merge B: own wording, written in place on the pending survivor + relinkFact ----------
const [m1, m2] = pair(afterA, 1)
const mB = await merge(ada, bodyOf(m1, m2, { statement: 'Mary owns half of the Agra treasure outright.', corrected: { object: 'Agra treasure' } }))
check('merge with own wording', [mB.status, mB.data.status, mB.data.copied], [200, 'pending', m2.evidence.filter(e => e.verified).length])
const survivorB = (await pending()).find(f => f.id === m1.id)
check('survivor: new wording and object, still pending', [survivorB.statement, survivorB.object, survivorB.status], ['Mary owns half of the Agra treasure outright.', 'Agra treasure', 'pending'])
const absorbedB = (await rejected()).find(f => f.id === m2.id)
check('absorbed: reason names new wording', absorbedB.rationale, 'Merged into: Mary owns half of the Agra treasure outright.')
const auditB = (await auditOf('candidate.merged', m1.id))[0]
ok('audit says own wording and what it was before', auditB.detail.kept === 'own' && auditB.detail.after === 'Mary owns half of the Agra treasure outright.' && auditB.detail.before.keep === m1.statement, auditB.detail)
check('a bad corrected time: 400 BAD_TIME', code(await merge(ada, bodyOf(...pair(afterA, 5), { corrected: { time_from: 'whenever' } }))), 'BAD_TIME')
if (db) check('db: missingLinks is empty after own-wording merge', missingLinks(db, pid), [])

// ---------- Merge and accept: the single accept path ----------
const [d1, d2] = pair(afterA, 2)
const canonBefore = (await canon()).length
const mC = await merge(ada, bodyOf(d1, d2, { accept: true }))
check('merge and accept: survivor is canon', [mC.status, mC.data.status, mC.data.accept_error], [200, 'canon', undefined])
const canonNow = await canon()
const accepted = canonNow.find(f => f.id === d1.id)
check('canon grew by one; survivor carries both verified citations', [canonNow.length, accepted.evidence.length, accepted.evidence.every(e => e.verified)], [canonBefore + 1, d1.evidence.length + mC.data.copied, true])
ok('same accept path ran: candidate.accepted audit by Ada', (await auditOf('candidate.accepted', d1.id)).some(e => e.actor_name === 'Ada'), null)
check('absorbed is rejected, merged into canon fact with status canon', (await rejected()).find(f => f.id === d2.id)?.merged_into, { id: d1.id, statement: d1.statement, status: 'canon' })
ok('Drebber pair: only absorbed wording has a story time', !d1.time_label && !!d2.time_label, [d1.time_label, d2.time_label])
check('sole story time is kept on canon fact', [accepted.time_label, accepted.t_from, accepted.t_to, accepted.precision], [d2.time_label, d2.t_from, d2.t_to, d2.precision])

// Accept refused (unverified): merge stays, accept_error says why.
const blocked = (await pending()).find(f => !f.evidence.some(e => e.verified))
ok('the sample has an unverified (blocked) candidate', !!blocked, null)
const donor = (await pending()).find(f => f.id !== blocked.id && f.evidence.some(e => e.verified) && !f.dup_with.length)
const auditAcceptRefused = (await auditOf('candidate.accept_refused', blocked.id)).length
const mD = await merge(ada, bodyOf(blocked, donor, { accept: true, evidence_ids: [] }))
check('accept refused: merge stays, accept_error says why, nothing copied', [mD.status, mD.data.status, mD.data.copied, mD.data.accept_error?.code], [200, 'pending', 0, 'UNVERIFIED_EVIDENCE'])
ok('accept_error carries plain message', /verbatim/.test(mD.data.accept_error.message), mD.data.accept_error)
check('…absorbed was merged, survivor still pending and not canon', [(await rejected()).find(f => f.id === donor.id)?.merged_into?.id, (await pending()).some(f => f.id === blocked.id), (await canon()).some(f => f.id === blocked.id)], [blocked.id, true, false])
check('…and refusal is audited like single route', (await auditOf('candidate.accept_refused', blocked.id)).length, auditAcceptRefused + 1)

// ---------- MCP: nothing to merge or dismiss through an agent ----------
const token = (await ada('/api/agent-tokens', { method: 'POST', body: { name: 'Merge agent', level: 'full' } })).data
const agent = new Client({ name: 'review-merge-probe', version: '1.0.0' })
await agent.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${token.secret ?? token.token}` } } }))
const review = (await agent.listTools()).tools.find(t => t.name === 'ct_review')
ok('ct_review offers no merge or dismiss action', !['merge', 'dismiss_duplicate'].some(a => review.inputSchema.properties.action.enum.includes(a)), review.inputSchema.properties.action.enum)
const [s1, s2] = pair(await pending(), 3)
for (const args of [{ action: 'merge', keep_id: s1.id, absorb_id: s2.id }, { action: 'dismiss_duplicate', a_id: s1.id, b_id: s2.id }]) {
  const r = await agent.callTool({ name: 'ct_review', arguments: args })
  const body = JSON.parse(r.content[0].text)
  ok(`ct_review ${args.action} refused FORBIDDEN before any tool runs`, r.isError && body.error?.code === 'FORBIDDEN' && body.error.human_only === true, body)
}
check('…and nothing changed', [(await pending()).filter(f => f.id === s1.id || f.id === s2.id).length], [2])
const bearer = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token.secret ?? token.token}` }, body: JSON.stringify(body) })
check('project token on merge route: refused (401)', (await bearer('/api/facts/merge', bodyOf(s1, s2))).status, 401)
await agent.close()

// ---------- Reopen undoes a merge ----------
const reopen = (c, id) => c(`/api/facts/${id}/reopen`, { method: 'POST', body: {} })
const row = (list, id) => list.find(f => f.id === id)
const taken = new Set()
const planted = new Set(PLANTED.flat().map(norm))
const free = async (n, pred = () => true) => {
  const got = (await pending()).filter(f => !taken.has(f.id) && f.evidence.some(e => e.verified) && !planted.has(norm(f.statement)) && f.id !== blocked.id && f.id !== donor.id && pred(f)).slice(0, n)
  assert.equal(got.length, n, `need ${n} free candidates`)
  for (const f of got) taken.add(f.id)
  return got
}
const untimed = f => !f.time_label
const hasVerified = f => f.evidence.some(e => e.verified)
const beforeReopen = (await pending()).find(f => f.id === h1.id)
const rA = await reopen(ada, h2.id)
check('reopen absorbed (pending survivor): citations come off', [rA.status, rA.data.status, rA.data.merge_undone], [200, 'pending', { survivor_id: h1.id, evidence_removed: mA.data.copied, survivor_status: 'pending' }])
const reopened = await pending()
check('survivor: back to its own citations', find(reopened, h1.statement).evidence.map(e => e.id).sort(), h1.evidence.map(e => e.id).sort())
ok('absorbed: pending again, merged_into cleared, offered again with survivor', find(reopened, h2.statement).merged_into === null && find(reopened, h2.statement).dup_with.includes(h1.id) && beforeReopen.evidence.length > h1.evidence.length, null)
ok('audit candidate.reopened says merge was undone', (await auditOf('candidate.reopened', h2.id))[0].detail.merge_undone?.evidence_removed === mA.data.copied, null)
check('reopening absorbed that is pending again: 409', (await reopen(ada, h2.id)).status, 409)

const canonEvidence = (await canon()).find(f => f.id === d1.id).evidence.length
const rC = await reopen(ada, d2.id)
check('reopen absorbed of canon survivor it is a twin of: 409 ALREADY_IN_REVIEW', [rC.status, code(rC), rC.data?.data?.existing_id, rC.data?.data?.existing_status], [409, 'ALREADY_IN_REVIEW', d1.id, 'canon'])
check('canon fact unchanged', (await canon()).find(f => f.id === d1.id).evidence.length, canonEvidence)

const [cs1, cs2] = await free(2, untimed)
const mcs = await merge(ada, bodyOf(cs1, cs2, { accept: true }))
check('merge and accept two candidates', [mcs.status, mcs.data.status], [200, 'canon'])
const csEvidence = (await canon()).find(f => f.id === cs1.id).evidence.length
const rCs = await reopen(ada, cs2.id)
check('reopen absorbed of canon survivor: citations stay, answer says so', [rCs.status, rCs.data.merge_undone], [200, { survivor_id: cs1.id, evidence_removed: 0, survivor_status: 'canon' }])
check('canon fact unchanged', (await canon()).find(f => f.id === cs1.id).evidence.length, csEvidence)
check('absorbed is pending, no longer merged', (await pending()).find(f => f.id === cs2.id).merged_into, null)

// ---------- Attempt 2 cases ----------
const [q1, q2] = await free(2, untimed)
for (const bad of [[], 'x', 0, false, '']) {
  const r = await merge(ada, bodyOf(q1, q2, { corrected: bad, accept: true }))
  check(`merge: corrected ${JSON.stringify(bad)} is 400 INVALID`, [r.status, code(r)], [400, 'INVALID'])
}
const [t1, t2, t3] = await free(3, untimed)
const savedRequest = bodyOf(t1, t3, { accept: true })
const mt = await merge(ada, bodyOf(t1, t2, { corrected: { time_from: 'D3 14:00' }, evidence_ids: [] }))
const t1Now = row(await pending(), t1.id)
check('intervening merge sets survivor time', [mt.status, mt.data.copied, t1Now.time_label], [200, 0, 'D3 14:00'])
ok('intervening time edit changes fingerprint', fp(t1Now) !== fp(t1), null)
const staleTime = await merge(ada, savedRequest)
check('stale request after time edit: 409 CANDIDATE_CHANGED', [staleTime.status, code(staleTime), staleTime.data?.data?.changed], [409, 'CANDIDATE_CHANGED', [t1.id]])

const [k1] = await free(1, untimed)
const [k2] = await free(1, f => !!f.time_label)
await merge(ada, bodyOf(k1, k2, { corrected: { time_from: '', time_to: '' } }))
check('explicitly clearing time: survivor stays untimed', row(await pending(), k1.id).time_label, null)

// Undo gives the survivor back what it read before the merge: a story time taken from the absorbed one is not in its own quote.
check('reopen after a cleared time', (await reopen(ada, k2.id)).status, 200)
await merge(ada, bodyOf(row(await pending(), k1.id), row(await pending(), k2.id)))
check('merge takes the absorbed time', row(await pending(), k1.id).time_label, k2.time_label)
const uk = await reopen(ada, k2.id)
check('undo takes that time off the survivor again', [uk.status, uk.data.merge_undone?.wording_restored, row(await pending(), k1.id).time_label, row(await pending(), k1.id).t_from], [200, true, null, null])

const [g1, g2] = pair(await pending(), 3)
await merge(ada, bodyOf(g1, g2, { statement: g2.statement, corrected: { object: 'the Baker Street lodgings' } }))
check('merge wrote the picked wording and object', [row(await pending(), g1.id).statement, row(await pending(), g1.id).object], [g2.statement, 'the Baker Street lodgings'])
const rg = await reopen(ada, g2.id)
const back = row(await pending(), g1.id)
check('undo gives the survivor its own wording and object back', [rg.status, rg.data.merge_undone?.wording_restored, back.statement, back.object, back.value], [200, true, g1.statement, g1.object, g1.value])
check('…and both are waiting again', row(await pending(), g2.id)?.status, 'pending')
if (db) check('db: missingLinks is empty after the wording went back', missingLinks(db, pid), [])
// A newer change of the survivor (a second merge with other words) is kept: the first undo does not overwrite it.
const [w1, w2, w3] = await free(3)
await merge(ada, bodyOf(w1, w2, { statement: `${w1.statement} First.` }))
await merge(ada, bodyOf(row(await pending(), w1.id), w3, { statement: w2.statement }))
const rw = await reopen(ada, w2.id)
check('survivor that a later merge gave exactly these words: 409 ALREADY_IN_REVIEW, nothing undone', [rw.status, code(rw), rw.data?.data?.existing_id, row(await pending(), w1.id).evidence.length], [409, 'ALREADY_IN_REVIEW', w1.id, w1.evidence.length + w2.evidence.length + w3.evidence.length])

// Chained merges
const [cA, cB, cC] = await free(3, untimed)
const mAB = await merge(ada, bodyOf(cA, cB))
let nowP = await pending()
const mCA = await merge(ada, bodyOf(row(nowP, cC.id), row(nowP, cA.id)))
const order = await reopen(ada, cB.id)
check('reopen B while A is merged away: 409 MERGE_ORDER naming A', [order.status, code(order), order.data?.data?.first_id], [409, 'MERGE_ORDER', cA.id])
check('reopen A: donated citations come off C', (await reopen(ada, cA.id)).data.merge_undone, { survivor_id: cC.id, evidence_removed: mCA.data.copied, survivor_status: 'pending' })
check('then reopen B: donated citations come off A', (await reopen(ada, cB.id)).data.merge_undone, { survivor_id: cA.id, evidence_removed: mAB.data.copied, survivor_status: 'pending' })

// Lock races with DB
if (db) {
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const userId = (await ada('/api/me')).data.user.id
  const raced = async (writer, request) => {
    const w = new DatabaseSync(dbPath, { timeout: 5000 })
    w.exec('begin immediate')
    const inFlight = request()
    await sleep(900)
    try { writer(w); w.exec('commit') } catch (e) { w.exec('rollback'); throw e } finally { w.close() }
    return inFlight
  }
  const accept = id => () => ada(`/api/facts/${id}/review`, { method: 'POST', body: { decision: 'accept' } })
  const statusOf = id => db.prepare('select status from facts where id = ?').get(id)?.status
  const [dn] = await free(1)
  await merge(ada, bodyOf(row(await pending(), blocked.id), row(await pending(), dn.id)))
  const lost = await raced(w => w.prepare('delete from evidence where fact_id = ? and merged_from = ?').run(blocked.id, dn.id), accept(blocked.id))
  check('race (a) donor reopened while accept waits: 422 UNVERIFIED_EVIDENCE', [lost.status, code(lost), statusOf(blocked.id)], [422, 'UNVERIFIED_EVIDENCE', 'pending'])
  const [rc] = await free(1)
  const lost2 = await raced(w => w.prepare(`update facts set status = 'rejected', decided_at = ?, decided_by = ?, rationale = 'probe' where id = ?`).run(new Date().toISOString(), userId, rc.id), accept(rc.id))
  check('race (b) rejected while accept waits: 409 INVALID_STATE_TRANSITION', [lost2.status, code(lost2), statusOf(rc.id)], [409, 'INVALID_STATE_TRANSITION', 'rejected'])
}

// ---------- Not the same + bulk accept back in + survives review re-run ----------
const [n1, n2] = pair(await pending(), 4)
ok('pair 5 is offered', n1.dup_with.includes(n2.id), n1.dup_with)
const [p1, p2] = pair(await pending(), 6)
ok('pair 7 is offered', p1.dup_with.includes(p2.id), p1.dup_with)
const dismiss = (body, c = ada) => c('/api/facts/duplicates/dismiss', { method: 'POST', body })
check('dismiss "Not the same"', (await dismiss({ a_id: n2.id, b_id: n1.id })).data, { ok: true })
check('dismiss again, other order: idempotent', (await dismiss({ a_id: n1.id, b_id: n2.id })).data, { ok: true })
check('same id twice: 400', (await dismiss({ a_id: n1.id, b_id: n1.id })).status, 400)
const gone = await pending()
ok('dismissed pair is no longer offered either way', !find(gone, n1.statement).dup_with.includes(n2.id) && !find(gone, n2.statement).dup_with.includes(n1.id), null)
// After "Not the same", accept-verified accepts n1 cleanly (back in bulk accept!).
const n1Fresh = find(gone, n1.statement)
const bulkBack = await ada('/api/facts/accept-verified', { method: 'POST', body: { items: [{ id: n1Fresh.id, fingerprint: fp(n1Fresh) }] } })
check('after Not the same, candidate comes back into bulk accept-verified', [bulkBack.status, bulkBack.data.accepted], [200, [n1Fresh.id]])
// Re-run review: dismissal still holds on fresh ids!
const [p1b0, p2b0] = pair(await pending(), 5)
check('dismiss pair 6 before re-run', (await dismiss({ a_id: p1b0.id, b_id: p2b0.id })).data, { ok: true })
const started = await ada(`/api/projects/${pid}/rerun-review`, { method: 'POST', body: {} })
check('owner starts review re-run', started.status, 200)
let done
for (let i = 0; i < 600; i++) {
  done = (await ada(`/api/projects/${pid}/rerun-review`)).data.run
  if (done.status !== 'running') break
  await new Promise(r => setTimeout(r, 500))
}
check('re-run finished', done.status, 'done')
const again = await pending()
const p1After = find(again, p1b0.statement), p2After = find(again, p2b0.statement)
ok('dismissed pair 6 still suppressed after re-run with new ids', p1After && p2After && p1After.id !== p1b0.id && !p1After.dup_with.includes(p2After.id), [p1After?.dup_with, p2After?.dup_with])
const p7a = find(again, p1.statement), p7b = find(again, p2.statement)
ok('undismissed pair 7 is offered again after re-run', p7a && p7b && p7a.dup_with.includes(p7b.id), p7a?.dup_with)
ok('a person’s merge stands through re-run: absorbed not recreated', !find(again, donor.statement), null)

// ---------- Master invariants project (published lock, links/twin links, repinned_to chains, speakers, role/version/entity merge/entity run/guest copy/reset) ----------
const studio2 = (await ada('/api/studios', { method: 'POST', body: { name: 'Invariants Studio' } })).data
const proj2 = (await ada('/api/projects', { method: 'POST', body: { name: 'Merge Invariants', studio_id: studio2.id, medium: 'prose', auto_extract: false } })).data
await ada(`/api/projects/${proj2.id}/switch`, { method: 'POST' })
const pid2 = proj2.id

const uploadDoc = async (filename, title, content, type = 'works', work_state = 'draft') => {
  const form = new FormData()
  form.append('file', new Blob([content], { type: 'text/markdown' }), filename)
  form.append('title', title)
  form.append('type', type)
  if (type === 'works') form.append('work_state', work_state)
  let cookie = ''
  // Reuse ada's fetch by sending JSON to /api/drafts or upload via multipart? Use /api/documents JSON? Let's check: /api/documents takes multipart; we can use /api/drafts + save, OR expose cookie!
  throw new Error('use saveDoc')
}
void uploadDoc
// Save documents cleanly via /api/drafts + /api/drafts/:id/save (no multipart needed, exact same importDocument path!).
async function saveDoc(title, content, { type = 'works', work_state = 'draft', document_id } = {}) {
  const d = await ada('/api/drafts', { method: 'POST', body: document_id ? { document_id, title, content } : { title, content, kind: 'scene' } })
  assert.equal(d.status, 200, `draft create: ${JSON.stringify(d.data)}`)
  const s = await ada(`/api/drafts/${d.data.id}/save`, { method: 'POST', body: document_id ? {} : { type, ...(type === 'works' ? { work_state } : {}) } })
  assert.equal(s.status, 200, `draft save: ${JSON.stringify(s.data)}`)
  return s.data
}
const addFact = async (body) => {
  const r = await ada('/api/facts', { method: 'POST', body })
  assert.equal(r.status, 200, `addFact: ${JSON.stringify(r.data)}`)
  return r.data
}

const docPub = await saveDoc('Book One', 'Mara was wounded in her shoulder during the siege.\n\nThe old lantern burns blue.', { type: 'works', work_state: 'published' })
const docDraft1 = await saveDoc('Draft Two', 'Mara was injured in her leg at the gate.\n\nMara suffered a leg wound by the gate.\n\nKael says Mara left the tower.\n\nNora says Mara left the tower.\n\nMara left the tower at dawn.', { type: 'works', work_state: 'draft' })
const docDraft2 = await saveDoc('Draft Three', 'Lamplighter tends the salt lamp every night.\n\nOdo tends the salt lamp every evening.\n\nThe brass bell rings twice at noon.', { type: 'works', work_state: 'draft' })

// 1. Published canon lock on Merge and accept: CONTRADICTS_PUBLISHED refusal keeps merge; acknowledge_published accepts & opens conflict.
const pubCanon = await addFact({ to: 'canon', document_id: docPub.document_id, quote: 'Mara was wounded in her shoulder during the siege.', kind: 'character', subject: 'Mara', predicate: 'wound_location_is', object: 'shoulder', statement: 'Mara was wounded in her shoulder.' })
const clashA = await addFact({ to: 'review', document_id: docDraft1.document_id, quote: 'Mara was injured in her leg at the gate.', kind: 'character', subject: 'Mara', predicate: 'wound_location_is', object: 'leg', statement: 'Mara was wounded in her leg at the gate.' })
const clashB = await addFact({ to: 'review', document_id: docDraft1.document_id, quote: 'Mara suffered a leg wound by the gate.', kind: 'character', subject: 'Mara', predicate: 'wound_location_is', object: 'leg', statement: 'Mara suffered a leg wound at the gate.' })
let p2List = await pending()
const cArow = row(p2List, clashA.id), cBrow = row(p2List, clashB.id)
ok('published clash pair is offered as duplicate', cArow.dup_with.includes(cBrow.id), cArow.dup_with)
const mPubRefused = await merge(ada, bodyOf(cArow, cBrow, { accept: true }))
check('merge and accept against published canon without tick: merge stays, accept_error CONTRADICTS_PUBLISHED', [mPubRefused.status, mPubRefused.data.status, mPubRefused.data.copied, mPubRefused.data.accept_error?.code], [200, 'pending', 1, 'CONTRADICTS_PUBLISHED'])
ok('accept_error carries contradictions array', Array.isArray(mPubRefused.data.accept_error?.contradictions) && mPubRefused.data.accept_error.contradictions.some(h => h.published_fact_id === pubCanon.id), mPubRefused.data.accept_error)
check('…merge stayed: absorbed is rejected, survivor still pending with both quotes', [row(await rejected(), clashB.id)?.merged_into?.id, row(await pending(), clashA.id)?.evidence.length], [clashA.id, 2])
// Reopen clashB, then merge and accept WITH acknowledge_published -> succeeds and opens conflict!
check('reopen clashB', (await reopen(ada, clashB.id)).status, 200)
p2List = await pending()
const mPubAck = await merge(ada, bodyOf(row(p2List, clashA.id), row(p2List, clashB.id), { accept: true, acknowledge_published: [pubCanon.id] }))
check('merge and accept with acknowledge_published: canon and opens conflict', [mPubAck.status, mPubAck.data.status, mPubAck.data.accept_error], [200, 'canon', undefined])
const pubConflicts = (await ada('/api/conflicts')).data.filter(c => (c.left_fact_id === clashA.id || c.right_fact_id === clashA.id) && (c.left_fact_id === pubCanon.id || c.right_fact_id === pubCanon.id))
ok('published conflict opened on merge and accept', pubConflicts.length === 1 && pubConflicts[0].status === 'open', pubConflicts)

// 2. Spoken claims: never paired with plain sentence, nor with another speaker's claim
const spPlain = await addFact({ to: 'review', document_id: docDraft1.document_id, quote: 'Mara left the tower at dawn.', kind: 'sentence', subject: 'Mara', predicate: 'left', object: 'tower', statement: 'Mara left the tower at dawn.' })
const spKael = await addFact({ to: 'review', document_id: docDraft1.document_id, quote: 'Kael says Mara left the tower.', kind: 'claim', subject: 'Mara', speaker: 'Kael', predicate: 'left', object: 'tower', statement: 'Mara left the tower.' })
const spNora = await addFact({ to: 'review', document_id: docDraft1.document_id, quote: 'Nora says Mara left the tower.', kind: 'claim', subject: 'Mara', speaker: 'Nora', predicate: 'left', object: 'tower', statement: 'Mara left the tower quickly.' })
p2List = await pending()
ok('spoken claim never paired with plain sentence or another speaker', !row(p2List, spKael.id).dup_with.includes(spPlain.id) && !row(p2List, spKael.id).dup_with.includes(spNora.id) && !row(p2List, spPlain.id).dup_with.includes(spKael.id), [row(p2List, spKael.id).dup_with, row(p2List, spPlain.id).dup_with])

// 3. Entity merge / unmerge (canonical names): Lamplighter merged into Odo -> two pending candidates become a duplicate pair; unmerge splits them again.
const entOdo = (await ada('/api/entities', { method: 'POST', body: { name: 'Odo', kind: 'character' } })).data
const entLamp = (await ada('/api/entities', { method: 'POST', body: { name: 'Lamplighter', kind: 'character' } })).data
const lampFact = await addFact({ to: 'review', document_id: docDraft2.document_id, quote: 'Lamplighter tends the salt lamp every night.', kind: 'event', subject: 'Lamplighter', predicate: 'tends', object: 'salt lamp', statement: 'Lamplighter tends the salt lamp every night.' })
const odoFact = await addFact({ to: 'review', document_id: docDraft2.document_id, quote: 'Odo tends the salt lamp every evening.', kind: 'event', subject: 'Odo', predicate: 'tends', object: 'salt lamp', statement: 'Odo tends the salt lamp every evening.' })
p2List = await pending()
ok('before entity merge, Lamplighter and Odo candidates are not duplicates', !row(p2List, lampFact.id).dup_with.includes(odoFact.id), row(p2List, lampFact.id).dup_with)
const entMerged = await ada(`/api/entities/${entLamp.id}/merge`, { method: 'POST', body: { into: entOdo.id } })
check('entity merge Lamplighter -> Odo', entMerged.status, 200)
p2List = await pending()
ok('after entity merge, Lamplighter and Odo candidates ARE offered as duplicates (canonical names)', row(p2List, lampFact.id).dup_with.includes(odoFact.id) && row(p2List, odoFact.id).dup_with.includes(lampFact.id), row(p2List, lampFact.id).dup_with)
const mergeAudit = (await auditOf('entity.merged', entOdo.id))[0]
check('entity unmerge restores separation', (await ada(`/api/entities/${entOdo.id}/unmerge`, { method: 'POST', body: { merge_audit_id: mergeAudit.id } })).status, 200)
p2List = await pending()
ok('after entity unmerge, Lamplighter and Odo candidates are no longer duplicates', !row(p2List, lampFact.id).dup_with.includes(odoFact.id), row(p2List, lampFact.id).dup_with)

// 4. fact_entities twin links (linked_from "Also on"), evidence.repinned_to chains, entity_runs result counts, guest copy (snapshotProject)
if (db) {
  // Seed a twin link (linked_from) on absorbed spNora + a repinned_to chain on spNora's evidence, plus an entity_run pointing at spNora.
  const entTwin = (await ada('/api/entities', { method: 'POST', body: { name: 'Tower', kind: 'location' } })).data
  db.prepare('insert or ignore into fact_entities (fact_id, entity_id, role, project_id, linked_from) values (?, ?, ?, ?, ?)').run(spNora.id, entTwin.id, 'participant', pid2, entOdo.id)
  // Add a v1 history row pointing via repinned_to to spNora's current evidence row.
  const noraEv = db.prepare('select * from evidence where fact_id = ? and repinned_to is null').get(spNora.id)
  const histId = `ev_1111222233334444`
  db.prepare('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, support, project_id, repinned_to) values (?, ?, ?, ?, ?, 1, ?, ?, ?)')
    .run(histId, spNora.id, noraEv.document_id, noraEv.passage_id, noraEv.quote, noraEv.support, pid2, noraEv.id)
  // Seed an entity_run whose results include spNora and spKael to check live review status counts.
  const userId = (await ada('/api/me')).data.user.id
  const runId = 'erun_aaaa1111bbbb2222'
  const runResults = JSON.stringify([{
    name: 'Mara', entity: { id: entOdo.id, name: 'Odo', created: false }, status: 'done',
    created_ids: [spKael.id, spNora.id], facts: [{ id: spKael.id, statement: spKael.statement }, { id: spNora.id, statement: spNora.statement }], linked: [],
  }])
  db.prepare(`insert into entity_runs (id, project_id, document_id, version, instruction, mode, status, results, created_by, created_at, updated_at)
    values (?, ?, ?, 1, null, 'names', 'done', ?, ?, ?, ?)`).run(runId, pid2, docDraft1.document_id, runResults, userId, new Date().toISOString(), new Date().toISOString())
  check('entity run before merge: 2 pending', (await ada(`/api/entity-runs/${runId}`)).data.results[0].review, { pending: 2 })

  // Merge spNora into spKael
  p2List = await pending()
  const mChain = await merge(ada, bodyOf(row(p2List, spKael.id), row(p2List, spNora.id)))
  check('merge copies whole repinned_to chain + twin link', [mChain.status, mChain.data.copied], [200, 1])
  const kaelEvAll = db.prepare('select id, repinned_to, merged_from from evidence where fact_id = ? order by rowid').all(spKael.id)
  const kaelHist = kaelEvAll.filter(e => e.repinned_to != null && e.merged_from === spNora.id)
  const kaelTip = kaelEvAll.find(e => e.repinned_to == null && e.merged_from === spNora.id)
  ok('repinned_to chain copied whole and remapped to new tip', kaelHist.length === 1 && !!kaelTip && kaelHist[0].repinned_to === kaelTip.id, kaelEvAll)
  // Verify no duplicate current evidence row if same quote/passage already exists:
  const kaelLinks = db.prepare('select entity_id, role, linked_from, merged_from from fact_entities where fact_id = ? and linked_from is not null').all(spKael.id)
  ok('absorbed twin link (linked_from) copied onto survivor', kaelLinks.some(l => l.entity_id === entTwin.id && l.linked_from === entOdo.id), kaelLinks)
  const kaelListed = row(await pending(), spKael.id)
  ok('survivor also_on carries absorbed twin page', kaelListed.also_on.some(p => p.id === entTwin.id), kaelListed.also_on)
  check('missingLinks empty after twin-link merge', missingLinks(db, pid2), [])
  check('entity run after merge: 1 pending, 1 rejected', (await ada(`/api/entity-runs/${runId}`)).data.results[0].review, { pending: 1, rejected: 1 })

  // Reopen spNora: removes both the copied chain (tip + history) and the copied twin link, and restores entity run count!
  check('reopen spNora undoes chain + twin link', (await reopen(ada, spNora.id)).status, 200)
  check('no donated evidence (tip or history) left on survivor', db.prepare('select count(*) n from evidence where fact_id = ? and merged_from = ?').get(spKael.id, spNora.id).n, 0)
  check('no donated twin link left on survivor', db.prepare('select count(*) n from fact_entities where fact_id = ? and merged_from = ?').get(spKael.id, spNora.id).n, 0)
  check('missingLinks empty after reopen', missingLinks(db, pid2), [])
  check('entity run after reopen: 2 pending again', (await ada(`/api/entity-runs/${runId}`)).data.results[0].review, { pending: 2 })

  // Guest copy (copyTablesOf / snapshotProject) includes duplicate_dismissals and new columns
  check('dismiss a pair in pid2 for snapshot check', (await dismiss({ a_id: lampFact.id, b_id: odoFact.id })).status, 200)
  const tables = copyTablesOf(db)
  ok('copyTablesOf includes duplicate_dismissals', tables.includes('duplicate_dismissals'), tables)
  const snap = snapshotProject(db, pid2)
  const ddSnap = snap.find(t => t.table === 'duplicate_dismissals')
  ok('snapshotProject captures duplicate_dismissals rows', ddSnap && ddSnap.rows.length === 1, ddSnap)
  const factSnap = snap.find(t => t.table === 'facts')
  const evSnap = snap.find(t => t.table === 'evidence')
  ok('snapshotProject includes merged_into and merged_from columns', factSnap.cols.includes('merged_into') && evSnap.cols.includes('merged_from'), [factSnap.cols, evSnap.cols])
}

// 5. Role/type switch & new document version closing/moving one of a pair
const docSwitch = await saveDoc('Side Note', 'The brass bell rings twice at noon sharp.', { type: 'works', work_state: 'draft' })
const bellA = await addFact({ to: 'review', document_id: docDraft2.document_id, quote: 'The brass bell rings twice at noon.', kind: 'event', subject: 'brass bell', predicate: 'rings', object: 'noon', statement: 'The brass bell rings twice at noon.' })
const bellB = await addFact({ to: 'review', document_id: docSwitch.document_id, quote: 'The brass bell rings twice at noon sharp.', kind: 'event', subject: 'brass bell', predicate: 'rings', object: 'noon', statement: 'The brass bell rings twice at noon sharp.' })
p2List = await pending()
ok('bell pair offered across two documents', row(p2List, bellA.id).dup_with.includes(bellB.id), row(p2List, bellA.id).dup_with)
// Switch docSwitch to Notes -> closes bellB -> bellA no longer has bellB in dup_with!
check('switch docSwitch to Notes closes bellB', (await ada('/api/library/type', { method: 'POST', body: { document_ids: [docSwitch.document_id], type: 'notes' } })).status, 200)
p2List = await pending()
ok('after role/type switch closes partner, dup_with drops it', !row(p2List, bellA.id).dup_with.includes(bellB.id) && !row(p2List, bellB.id), row(p2List, bellA.id).dup_with)
// New document version removes bellA's quote after merging bellB into bellA (first reopen bellB and merge into bellA):
// bellA has a verified quote in docSwitch too -> wait: docSwitch is notes, so test with a canon-source docDraft1 instead:
const docVer1 = await saveDoc('Version Doc', 'The silver key opens the cellar door.', { type: 'works', work_state: 'draft' })
const docOther = await saveDoc('Other Doc', 'The silver key unlocks the cellar door.', { type: 'works', work_state: 'draft' })
const keyA = await addFact({ to: 'review', document_id: docVer1.document_id, quote: 'The silver key opens the cellar door.', kind: 'event', subject: 'silver key', predicate: 'opens', object: 'cellar door', statement: 'The silver key opens the cellar door.' })
const keyB = await addFact({ to: 'review', document_id: docOther.document_id, quote: 'The silver key unlocks the cellar door.', kind: 'event', subject: 'silver key', predicate: 'opens', object: 'cellar door', statement: 'The silver key unlocks the cellar door.' })
p2List = await pending()
ok('silver key pair offered', row(p2List, keyA.id).dup_with.includes(keyB.id), row(p2List, keyA.id).dup_with)
// Merge keyB into keyA so keyA has quotes in BOTH docVer1 and docOther; then v2 of docVer1 removes the quote -> keyA stays pending because of docOther's donated quote!
check('merge keyB into keyA', (await merge(ada, bodyOf(row(p2List, keyA.id), row(p2List, keyB.id)))).status, 200)
await saveDoc('Version Doc', 'Completely different chapter text with no key.', { document_id: docVer1.document_id })
ok('after v2 removes survivor’s own quote, donated quote in another doc keeps survivor pending', !!row(await pending(), keyA.id), null)

// 6. Project reset clears duplicate_dismissals cleanly
check('project reset via demo load clears duplicate_dismissals', (await ada('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } })).status, 200)
if (db) {
  check('db: duplicate_dismissals empty after project reset', Number(db.prepare('select count(*) n from duplicate_dismissals where project_id = ?').get(pid2).n), 0)
  check('db: missingLinks empty in pid and pid2', [...missingLinks(db, pid), ...missingLinks(db, pid2)], [])
}

// ---------- Invariant: every canon fact has a verified citation whose quote is verbatim in its passage ----------
await ada(`/api/projects/${pid}/switch`, { method: 'POST' })
const finalCanon = await canon()
ok('canon facts all list a verified citation', finalCanon.every(f => f.evidence.some(e => e.verified)), finalCanon.filter(f => !f.evidence.some(e => e.verified)).map(f => f.id))
if (db) {
  const bad = db.prepare(`select f.id from facts f where f.project_id = ? and f.status = 'canon' and not exists (
    select 1 from evidence e join passages p on p.id = e.passage_id and p.project_id = f.project_id where e.fact_id = f.id and e.project_id = f.project_id and e.verified = 1 and e.repinned_to is null and instr(p.text, e.quote) > 0)`).all(pid)
  check('db: every canon fact has a verified current evidence row verbatim in its passage', bad, [])
  const copies = db.prepare(`select e.id from evidence e join facts f on f.id = e.fact_id where e.project_id = ? and e.merged_from is not null and e.repinned_to is null and (e.verified != 1 or not exists (
    select 1 from passages p where p.id = e.passage_id and p.project_id = f.project_id and instr(p.text, e.quote) > 0))`).all(pid)
  check('db: every copied current citation is verified and verbatim', copies, [])
} else console.log('note  no database path given: the db-side invariant checks were skipped')

if (softFails) { console.log(`\nreview-merge-probe: ${softFails} check(s) failed (PROBE_SOFT)`); process.exit(1) }
console.log('\nreview-merge-probe: all checks passed')
