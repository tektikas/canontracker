// Real HTTP + isolated SQLite: node scripts/unmerge-probe.mjs <url> <server db>
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { candidateFingerprint } from '../shared/utils/review.ts'
import { mergeSnapshot } from './merge-snapshot.mjs'
import { unmergeInterleavings } from './unmerge-interleavings.mjs'
import { unmergeEdges } from './unmerge-edges.mjs'
import { notTheSame } from './lib/not-the-same.mjs'

const [base, dbPath] = process.argv.slice(2)
assert.ok(base && dbPath, 'Pass the URL and its isolated database path.')
await unmergeEdges()
let cookie = ''
async function api(path, method = 'GET', body) {
  const r = await fetch(base + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (r.headers.getSetCookie().length) cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  return { status: r.status, data: await r.json() }
}
const good = r => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 400)); return r.data }
const log = s => console.log(`ok  ${s}`)
good(await api('/api/auth/signup', 'POST', { name: 'Unmerge probe', email: `unmerge-${Date.now()}@probe.test`, password: 'correct horse' }))
const studio = good(await api('/api/studios', 'POST', { name: 'Unmerge probe' }))
const project = good(await api('/api/projects', 'POST', { name: 'Ashbell restoration', studio_id: studio.id }))
good(await api('/api/demo/load', 'POST', { set: 'ashbell-pass' }))
const pending = good(await api('/api/facts?status=pending'))
const gold = JSON.parse(readFileSync(new URL('../server/assets/ashbell-pass/gold.json', import.meta.url)))
const sister = pending.find(f => f.statement === gold.figurative[0])
good(await api(`/api/facts/${sister.id}/review`, 'POST', { decision: 'reject', rationale: 'Figurative.' }))
await notTheSame(async (path, body) => good(await api(path, 'POST', body)), pending)
good(await api('/api/facts/accept-verified', 'POST', { items: pending.filter(f => f.id !== sister.id).map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) })) }))
good(await api('/api/conflicts/scan', 'POST'))
const entities = good(await api('/api/entities'))
const ent = name => { const e = entities.find(e => e.name === name); assert.ok(e, name); return e }
const db = new DatabaseSync(dbPath, { timeout: 5000 })
const snapshot = () => mergeSnapshot(db, project.id)
const merge = async (from, into) => good(await api(`/api/entities/${from}/merge`, 'POST', { into }))
const unmerge = (target, id) => api(`/api/entities/${target}/unmerge`, 'POST', { merge_audit_id: id })
const blocked = async (target, id, pattern) => {
  const before = snapshot()
  const audits = db.prepare('select count(*) n from audit_events where project_id = ?').get(project.id).n
  const r = await unmerge(target, id)
  assert.equal(r.status, 409, JSON.stringify(r.data))
  assert.match(r.data.message, pattern)
  assert.deepEqual(snapshot(), before, 'refusal writes no content')
  assert.equal(db.prepare('select count(*) n from audit_events where project_id = ?').get(project.id).n, audits, 'refusal writes no audit')
}

// An actual change proposal exercises impact_stale without inventing a stored change shape.
const canon = good(await api('/api/facts?status=canon'))
const travel = canon.find(f => f.predicate === 'travel_time' && [f.subject, f.object].includes('Saltgate'))
assert.ok(travel)
const proposal = good(await api('/api/changes', 'POST', { target_fact_id: travel.id, proposed_statement: 'The journey takes an hour.', rationale: 'Restoration probe.' }))
const lamp = canon.find(f => f.subject === 'Lamplighter' && f.evidence.some(e => e.verified))
assert.ok(lamp)
const citation = lamp.evidence.find(e => e.verified)
const candidate = good(await api('/api/facts', 'POST', { to: 'review', document_id: citation.document_id, quote: citation.quote,
  kind: lamp.kind, subject: lamp.subject, predicate: lamp.predicate, object: lamp.object, value: lamp.value, statement: lamp.statement }))

// The snapshot as a release before these columns existed wrote it: no such keys on its rows.
const ADDED_SINCE = { facts: ['merged_into', 'translated_statement', 'translated_language', 'translated_by', 'translated_at'], evidence: ['merged_from', 'absent_version'], fact_entities: ['merged_from'] }
function ageSnapshot(auditId) {
  const row = db.prepare("select id, detail from audit_events where project_id = ? and event_type = 'entity.merge_snapshot' and json_extract(detail, '$.merge_audit_id') = ?").get(project.id, auditId)
  const detail = JSON.parse(row.detail)
  let dropped = 0
  for (const side of [detail.restore.before, detail.restore.after]) for (const [table, keys] of Object.entries(ADDED_SINCE)) for (const r of side[table] ?? []) for (const k of keys) if (k in r) { assert.equal(r[k], null); delete r[k]; dropped++ }
  assert.ok(dropped > 0, 'the snapshot held the newer columns')
  db.prepare('update audit_events set detail = ? where id = ?').run(JSON.stringify(detail), row.id)
}
async function roundTrip(from, into, label, old = false) {
  const before = snapshot()
  const preview = good(await api(`/api/entities/${from}/merge`, 'POST', { into, preview: true }))
  assert.deepEqual(snapshot(), before, 'preview leaves every row untouched')
  const result = await merge(from, into)
  if (old) ageSnapshot(result.audit_id)
  good(await unmerge(into, result.audit_id))
  assert.deepEqual(snapshot(), before, label)
  for (const c of preview.conflicts_resolved) {
    const event = db.prepare("select detail from audit_events where project_id = ? and target_id = ? and event_type = 'conflict.reopened' order by rowid desc limit 1").get(project.id, c.id)
    assert.equal(JSON.parse(event.detail).reason, 'merge')
  }
  assert.equal(good(await api(`/api/entities/${into}`)).merge_history.find(h => h.audit_id === result.audit_id).undone, true)
  await blocked(into, result.audit_id, /already been undone/)
  log(`${label}: zero row differences (no timestamp exclusions), ${preview.conflicts_resolved.length} conflicts reopened`)
}
await roundTrip(ent('Salt Gate').id, ent('Saltgate').id, 'Salt Gate → Saltgate')
await roundTrip(ent('Lamplighter').id, ent('Odo').id, 'Lamplighter → Odo')
await roundTrip(ent('Salt Gate').id, ent('Saltgate').id, 'Salt Gate → Saltgate, merged before the newer columns existed', true)
const sourcePage = good(await api('/api/entities', 'POST', { name: 'Restoration source', kind: 'character', summary: 'Original source summary.' }))
const targetPage = good(await api('/api/entities', 'POST', { name: 'Restoration target', kind: 'character', summary: 'Original target summary.' }))
good(await api(`/api/entities/${sourcePage.id}`, 'PATCH', { aliases: ['Source alias'], notes: 'Original source notes.', fields: { schedule: 'Source schedule.' } }))
good(await api(`/api/entities/${targetPage.id}`, 'PATCH', { aliases: ['Target alias'], notes: 'Original target notes.' }))
await roundTrip(sourcePage.id, targetPage.id, 'Both aliases, summaries, notes, filled fields and null analysis names')

// fact_entities (c184) is in the schema: the round trips above already compared the app's own links. Add both roles and a
// duplicate target link to verify insert-or-ignore never loses the original rows on undo.
assert.ok(db.prepare("select 1 from sqlite_master where type = 'table' and name = 'fact_entities'").get(), 'fact_entities exists')
const linked = canon.find(f => f.object === 'Salt Gate' || f.subject === 'Salt Gate')
assert.ok(linked)
for (const [entity, role] of [[ent('Salt Gate').id, 'object'], [ent('Salt Gate').id, 'participant'], [ent('Saltgate').id, 'object']])
  db.prepare('insert or ignore into fact_entities (fact_id, entity_id, role, project_id) values (?, ?, ?, ?)').run(linked.id, entity, role, project.id)
await roundTrip(ent('Salt Gate').id, ent('Saltgate').id, 'Contract fact_entities links + duplicate role')
// A re-pointed candidate whose other names have no page links to stub pages (c184): the merge keeps those links, the undo puts
// back every link of the fact and leaves the stubs exactly as they were (the snapshot holds every entities and fact_entities row).
const stubTag = randomBytes(4).toString('hex')
const stubbed = good(await api('/api/facts', 'POST', { to: 'review', document_id: citation.document_id, quote: citation.quote, kind: 'claim',
  subject: 'Salt Gate', predicate: 'states', object: `Unfiled ferry ${stubTag}`, object_type: 'location', speaker: `Unfiled ferryman ${stubTag}`,
  statement: `Unfiled ferryman ${stubTag} says the Salt Gate ferry runs at dusk.` }))
const stubLinks = db.prepare(`select fe.role, fe.entity_id, e.origin from fact_entities fe join entities e on e.id = fe.entity_id where fe.fact_id = ? order by fe.role`).all(stubbed.id)
assert.deepEqual(stubLinks.map(r => `${r.role}:${r.role === 'subject' ? r.entity_id : r.origin}`), ['object:stub', 'speaker:stub', `subject:${ent('Salt Gate').id}`], JSON.stringify(stubLinks))
await roundTrip(ent('Salt Gate').id, ent('Saltgate').id, 'Stub links of a re-pointed candidate')
assert.equal(db.prepare("select count(*) n from fact_entities fe join entities e on e.id = fe.entity_id where fe.fact_id = ? and e.origin = 'stub'").get(stubbed.id).n, 2, 'both stub links kept')

// Both portrait outcomes (move and discard) and image-history rows use real upload routes.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
async function portrait(id) {
  const form = new FormData(); form.append('file', new Blob([png], { type: 'image/png' }), 'portrait.png')
  const r = await fetch(`${base}/api/entities/${id}/portrait`, { method: 'POST', headers: { cookie }, body: form })
  assert.equal(r.status, 200, await r.text())
}
await portrait(ent('Salt Gate').id)
await roundTrip(ent('Salt Gate').id, ent('Saltgate').id, 'Portrait move')
await portrait(ent('Saltgate').id)
await roundTrip(ent('Salt Gate').id, ent('Saltgate').id, 'Portrait discard')
for (const id of [ent('Salt Gate').id, ent('Saltgate').id]) {
  const r = await fetch(`${base}/api/entities/${id}/portrait`, { headers: { cookie } })
  assert.equal(r.status, 200); assert.deepEqual(Buffer.from(await r.arrayBuffer()), png)
}
log('both original portrait files restored byte for byte')

const raceSource = good(await api('/api/entities', 'POST', { name: 'Race source', kind: 'character' }))
const raceTarget = good(await api('/api/entities', 'POST', { name: 'Race target', kind: 'character' }))
await unmergeInterleavings({ db, project, actor: db.prepare('select created_by from entities where id = ?').get(raceSource.id).created_by,
  api, good, merge, unmerge, source: good(await api(`/api/entities/${raceSource.id}`)), target: good(await api(`/api/entities/${raceTarget.id}`)), citation, portrait, png, snapshot, dbPath })

const aliasSource = good(await api('/api/entities', 'POST', { name: 'Harbor for inherited alias', kind: 'location' }))
const aliasTarget = good(await api('/api/entities', 'POST', { name: 'Odo for inherited alias', kind: 'character' }))
const inheritedAlias = 'Saltgate inherited alias'
good(await api(`/api/entities/${aliasSource.id}`, 'PATCH', { aliases: [inheritedAlias] }))
const aliasMerge = await merge(aliasSource.id, aliasTarget.id)
const later = good(await api('/api/facts', 'POST', { to: 'review', document_id: citation.document_id, quote: citation.quote,
  kind: 'event', subject: inheritedAlias, predicate: 'waits_at', object: null, statement: 'A later inherited-alias fact.' }))
await blocked(aliasTarget.id, aliasMerge.audit_id, /1 fact now uses.*inherited/)
good(await api(`/api/facts/${later.id}/review`, 'POST', { decision: 'accept' }))
await blocked(aliasTarget.id, aliasMerge.audit_id, /1 fact now uses.*inherited/)
assert.ok(good(await api(`/api/entities/${aliasTarget.id}`)).facts.some(f => f.id === later.id))
assert.equal((await api(`/api/entities/${aliasSource.id}`)).status, 404)
log('later created and accepted inherited-alias fact blocks undo with count; accepted fact stays on kept page')

for (const moved of [false, true]) {
  const type = good(await api('/api/entity-types', 'POST', { one: moved ? 'Restoration vessel' : 'Restoration tower' }))
  const page = good(await api('/api/entities', 'POST', { name: moved ? 'Removed vessel' : 'Removed tower', kind: type.key }))
  if (moved) good(await api('/api/entities', 'POST', { name: 'Other vessel', kind: type.key }))
  const merged = await merge(page.id, raceTarget.id)
  good(await api(`/api/entity-types/${type.key}${moved ? '?move_to=character' : ''}`, 'DELETE'))
  const restored = good(await unmerge(raceTarget.id, merged.audit_id))
  const expected = moved ? 'character' : 'other'
  assert.equal(good(await api(`/api/entities/${page.id}`)).kind, expected)
  assert.deepEqual(restored.type_restorations, [{ entity_id: page.id, from: type.key, to: expected }])
  assert.match(restored.message, /original type was removed.*Restored/)
  const audit = JSON.parse(db.prepare('select detail from audit_events where id = ?').get(restored.audit_id).detail)
  assert.deepEqual(audit.type_restorations, restored.type_restorations)
  assert.equal(audit.message, restored.message)
}
log('deleted source types restore into recorded replacement or project fallback; response and audit explain it')

for (const shared of [true, false]) {
  const name = shared ? 'Shared restoration type' : 'Reused restoration type'
  const type = good(await api('/api/entity-types', 'POST', { one: name }))
  const source = good(await api('/api/entities', 'POST', { name: `${name} source`, kind: type.key }))
  const target = good(await api('/api/entities', 'POST', { name: `${name} target`, kind: shared ? type.key : 'character' }))
  const peer = good(await api('/api/entities', 'POST', { name: `${name} peer`, kind: type.key }))
  const merged = await merge(source.id, target.id)
  good(await api(`/api/entity-types/${type.key}?move_to=other`, 'DELETE'))
  if (!shared) assert.equal(good(await api('/api/entity-types', 'POST', { one: `${name}!` })).key, type.key)
  const restored = good(await unmerge(target.id, merged.audit_id))
  assert.equal(good(await api(`/api/entities/${source.id}`)).kind, 'other')
  assert.equal(good(await api(`/api/entities/${target.id}`)).kind, shared ? 'other' : 'character')
  assert.equal(good(await api(`/api/entities/${peer.id}`)).kind, 'other')
  assert.equal(restored.type_restorations.length, shared ? 2 : 1)
  assert.match(restored.message, /original type was removed/)
  log(shared ? 'shared deleted type restores both pages into replacement' : 'reused deleted type key leaves restored source with its original peers')
}

const first = await merge(ent('Salt Gate').id, ent('Saltgate').id)
const second = await merge(ent('Saltgate').id, ent('Bell Gate').id)
await blocked(ent('Saltgate').id, first.audit_id, /later merge/)
good(await unmerge(ent('Bell Gate').id, second.audit_id))
good(await unmerge(ent('Saltgate').id, first.audit_id))
log('dependent merges refuse, then undo in reverse order')

const changed = await merge(ent('Salt Gate').id, ent('Saltgate').id)
good(await api(`/api/changes/${proposal.id}/analyze`, 'POST'))
good(await unmerge(ent('Saltgate').id, changed.audit_id))
assert.ok(JSON.parse(db.prepare('select impact_stale from changes where id = ?').get(proposal.id).impact_stale).reason === 'unmerge')
log('analysis run since merge is made stale again')

const editMerge = await merge(ent('Salt Gate').id, ent('Saltgate').id)
good(await api(`/api/entities/${ent('Saltgate').id}`, 'PATCH', { notes: 'Edited after merge.' }))
await blocked(ent('Saltgate').id, editMerge.audit_id, /page.*changed/)
log('later page edit blocks exact restore without writing')

// A real pending fact sourced from the sample, then a human decision after the merge.
const decidedMerge = await merge(ent('Lamplighter').id, ent('Odo').id)
good(await api(`/api/facts/${candidate.id}/review`, 'POST', { decision: 'accept' }))
await blocked(ent('Odo').id, decidedMerge.audit_id, new RegExp(candidate.id))
log('human decision on a re-pointed candidate blocks restore and names the fact')

const changeFact = canon.find(f => entities.some(e => e.name === f.subject && !['Salt Gate', 'Saltgate', 'Lamplighter', 'Odo'].includes(e.name)))
assert.ok(changeFact)
const supersededMerge = await merge(ent(changeFact.subject).id, ent('Odo').id)
const correction = good(await api('/api/changes', 'POST', { target_fact_id: changeFact.id, proposed_statement: `${changeFact.statement} (revised)`, rationale: 'Test a later human edit.' }))
good(await api(`/api/changes/${correction.id}/decision`, 'POST', { decision: 'accept', rationale: 'Restoration probe edit.' }))
await blocked(ent('Odo').id, supersededMerge.audit_id, new RegExp(changeFact.id))
log('a later edit superseding a re-pointed canon fact blocks restore and names the fact')

// Append a legacy-shaped event: old merges stored display fields, not full entity/evidence rows.
const legacy = db.prepare('select * from audit_events where id = ?').get(editMerge.audit_id)
const legacyId = `aud_${randomBytes(8).toString('hex')}`
db.prepare('insert into audit_events (id, event_type, target_type, target_id, actor, detail, created_at, project_id) values (?, ?, ?, ?, ?, ?, ?, ?)')
  .run(legacyId, legacy.event_type, legacy.target_type, legacy.target_id, legacy.actor, legacy.detail, legacy.created_at, legacy.project_id)
await blocked(ent('Saltgate').id, legacyId, /older merge.*enough detail/)
assert.equal((await unmerge(ent('Odo').id, editMerge.audit_id)).status, 404)
assert.equal((await api(`/api/entities/${ent('Odo').id}/unmerge`, 'POST', {})).status, 400)
log('legacy snapshot refusal, wrong target isolation, required merge id')

for (const level of ['propose', 'full']) {
  const token = good(await api('/api/agent-tokens', 'POST', { name: `Unmerge ${level}`, level }))
  const client = new Client({ name: 'unmerge-probe', version: '1.0.0' })
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
    const r = await client.callTool({ name: 'ct_entity', arguments: { action: 'unmerge', entity: ent('Saltgate').id } })
    assert.ok(r.isError)
    assert.equal(JSON.parse(r.content[0].text).error.code, 'FORBIDDEN')
  } finally { await client.close() }
}
log('MCP refuses unmerge for propose and full tokens before any tool runs')
db.close()
console.log('all unmerge checks passed')
