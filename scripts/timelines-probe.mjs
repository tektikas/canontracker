// Multiple timelines (c141) against a running server: node scripts/timelines-probe.mjs <url> [<server cwd>/.data/storybible.db]
// The "branch point" of Before They Come, in English: on Day 3 at dusk the echo opens; on the main timeline Mira goes back to the
// house, on the branch "Into the echo" she steps in, and a sibling branch "The other echo" splits at the same moment. Asserts:
// the same character in two places at the same time in two branches is no conflict; main before the branch point vs a branch is
// one; main after the branch point vs a branch is none; conflicts a document move separates close resolved_by_timeline; impact
// of a main change reaches the branch, a branch change never reaches main or the sibling; world-rule context, Ask per timeline,
// ct_check_facts per timeline; a canon move over MCP is refused FORBIDDEN (pending candidates move); timeline CRUD rules; the guest
// demo's copy (the real copy function, on this project's rows) keeps timelines. Then the gold metrics of Broken Tide are the same
// with no timelines and with an empty branch defined (every rule path then goes through the timeline code with all on main).
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { readFileSync } from 'node:fs'
import { copyIdMapper, insertProjectSnapshot, snapshotProject } from '../server/utils/project-copy.ts'
import { candidateFingerprint } from '../shared/utils/review.ts'
import { notTheSame } from './lib/not-the-same.mjs'

const base = process.argv[2] ?? 'http://localhost:3000'
const dbPath = process.argv[3]
const run = Date.now().toString(36)
// /api/eval is site-admin only: check-all lists METRICS_ADMIN_EMAIL in NUXT_SITE_ADMINS (same password).
const METRICS_ADMIN = process.env.METRICS_ADMIN_EMAIL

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
const ok = (label, cond, detail) => { assert.ok(cond, `${label}${detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}`}`); console.log(`ok  ${label}`) }
const eq = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }
// Review round 1 (c141r) scenarios report every failure and go on, so one run shows each of them; the probe still exits 1.
const fails = []
const soft = (label, cond, detail) => {
  if (cond) return console.log(`ok  ${label}`)
  fails.push(label)
  console.log(`FAIL ${label}${detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 400)}`}`)
}
const softEq = (label, actual, expected) => soft(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected })

const a = client()
const enter = METRICS_ADMIN
  ? await a('/api/auth/login', { method: 'POST', body: { email: METRICS_ADMIN, password: 'correct horse battery staple' } })
  : await a('/api/auth/signup', { method: 'POST', body: { name: 'Ren', email: `ren-${run}@probe.test`, password: 'correct horse' } })
eq('signed in', enter.status, 200)
const studio = (await a('/api/studios', { method: 'POST', body: { name: `Timelines ${run}` } })).data
const project = (await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Before They Come (probe)', studio_id: studio.id, medium: 'game' } })).data
ok('project created', project?.id, project)

// ---- the story: trunk chapters and two branch chapters, canon authored by a person with verbatim quotes ----
const CHAPTERS = {
  'ch01-the-house.md': '# The house\n\nAt dawn on Day 2 Mira waits at the lighthouse for the boat.\n\nMira carries the brass key everywhere she goes.\n\nNo one who enters the echo comes back the same.',
  'ch02-the-echo-opens.md': '# The echo opens\n\nAt dusk on Day 3 the echo opens in the cellar and Mira has to choose.',
  'ch03-going-back.md': '# Going back\n\nMira goes back up the stairs. At noon on Day 4 Mira sits in the kitchen of the house.',
  'ch03b-into-the-echo.md': '# Into the echo\n\nMira steps into the echo. At noon on Day 4 Mira kneels in the drowned chapel.\n\nAt dawn on Day 2 Mira was at the harbour, the echo shows her.',
  'ch03c-the-other-echo.md': '# The other echo\n\nMira steps into the echo a second time. At noon on Day 4 Mira walks the glass orchard.',
}
const docs = {}
for (const [name, text] of Object.entries(CHAPTERS)) {
  const f = new FormData()
  f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  const r = await a('/api/documents', { method: 'POST', form: f })
  eq(`import ${name}`, r.status, 200)
  docs[name] = r.data.results[0].document_id
}
const author = async (doc, quote, fact, to = 'canon') => {
  const r = await a('/api/facts', { method: 'POST', body: { to, document_id: docs[doc], quote, ...fact } })
  eq(`add fact "${fact.statement}"`, r.status, 200)
  return r.data.id
}
const at = (statement, place, time) => ({ statement, kind: 'event', subject: 'Mira', predicate: 'located_at', object: place, time_from: time, precision: 'exact' })
const A1 = await author('ch01-the-house.md', 'At dawn on Day 2 Mira waits at the lighthouse', at('Mira is at the lighthouse at dawn on Day 2.', 'Lighthouse', 'D2 06:00'))
const KEY = await author('ch01-the-house.md', 'Mira carries the brass key everywhere', { statement: 'Mira carries the brass key.', kind: 'character', subject: 'Mira', predicate: 'carries', object: 'Brass key' })
const RULE = await author('ch01-the-house.md', 'No one who enters the echo comes back the same', { statement: 'No one who enters the echo comes back the same.', kind: 'rule', subject: 'Echo', predicate: 'rule' })
const T = await author('ch03-going-back.md', 'At noon on Day 4 Mira sits in the kitchen', at('Mira is in the kitchen at noon on Day 4.', 'Kitchen', 'D4 12:00'))
const B1 = await author('ch03b-into-the-echo.md', 'At noon on Day 4 Mira kneels in the drowned chapel', at('Mira is in the drowned chapel at noon on Day 4.', 'Drowned chapel', 'D4 12:00'))
const B2 = await author('ch03b-into-the-echo.md', 'At dawn on Day 2 Mira was at the harbour', at('Mira is at the harbour at dawn on Day 2.', 'Harbour', 'D2 06:00'))
const C1 = await author('ch03c-the-other-echo.md', 'At noon on Day 4 Mira walks the glass orchard', at('Mira is in the glass orchard at noon on Day 4.', 'Glass orchard', 'D4 12:00'))
const pair = c => [c.left_fact_id, c.right_fact_id].sort().join('|')
const key = (x, y) => [x, y].sort().join('|')
const scan = async () => eq('conflict scan runs', (await a('/api/conflicts/scan', { method: 'POST' })).status, 200)
const openPairs = async () => new Set((await a('/api/conflicts')).data.filter(c => c.status === 'open' && c.rule.endsWith('TIME_LOCATION_OVERLAP')).map(pair))

// Everything on main: every same-time placement clashes.
await scan()
let open = await openPairs()
for (const [x, y, label] of [[T, B1, 'kitchen vs chapel'], [T, C1, 'kitchen vs orchard'], [B1, C1, 'chapel vs orchard'], [A1, B2, 'lighthouse vs harbour']])
  ok(`with no timelines: ${label} is a conflict`, open.has(key(x, y)), [...open])

// ---- timelines ----
const tl0 = (await a('/api/timelines')).data.timelines
eq('a project starts with main only', tl0.map(t => t.id), ['main'])
const passage = (await a(`/api/documents/${docs['ch02-the-echo-opens.md']}`)).data.passages?.find(p => p.text.includes('echo opens'))
const mk = async body => a('/api/timelines', { method: 'POST', body })
eq('a bad branch point is refused', (await mk({ name: 'Bad', parent_id: 'main', branch_point: 'dusk' })).status, 400)
const echo = await mk({ name: 'Into the echo', parent_id: 'main', branch_point: 'D3 18:00', branch_document_id: docs['ch02-the-echo-opens.md'], branch_passage_id: passage?.id })
eq('branch "Into the echo" from main at D3 18:00', echo.status, 200)
const other = await mk({ name: 'The other echo', parent_id: 'main', branch_point: 'D3 18:00' })
eq('sibling branch "The other echo"', other.status, 200)
eq('a taken name is refused', (await mk({ name: 'into the ECHO', parent_id: 'main', branch_point: 'D3' })).status, 409)
eq('a branch of a branch cannot split before its parent', (await mk({ name: 'Too early', parent_id: echo.data.id, branch_point: 'D2' })).status, 400)
// A day-only branch point is the whole day (the visibility rule): a child may not split at a clock time inside that day.
const dayParent = await mk({ name: 'Day five', parent_id: 'main', branch_point: 'D5' })
eq('a branch at a day-only point (D5)', dayParent.status, 200)
const inside = await mk({ name: 'Inside day five', parent_id: dayParent.data.id, branch_point: 'D5 10:00' })
softEq('its child cannot split at D5 10:00 (the parent\'s point is the whole of Day 5)', inside.status, 400)
const dayChild = await mk({ name: 'Also day five', parent_id: dayParent.data.id, branch_point: 'D5' })
eq('its child may split at D5 (the same whole day)', dayChild.status, 200)
for (const t of [inside.status === 200 && inside.data, dayChild.data, dayParent.data].filter(Boolean)) eq(`remove ${t.name} (empty)`, (await a(`/api/timelines/${t.id}`, { method: 'DELETE' })).status, 200)
const list1 = (await a('/api/timelines')).data.timelines
eq('timelines list main first, then branches', list1.map(t => t.name), ['Main timeline', 'Into the echo', 'The other echo'])
eq('the branch point and its passage are kept', [list1[1].branch_label, list1[1].branch_document_title, !!list1[1].branch_passage_text], ['D3 18:00', 'The echo opens', true])

// The branch chapters go on their branches (a person, on the web: their canon moves with them).
const setTl = async (name, timeline_id) => a('/api/library/timeline', { method: 'POST', body: { document_ids: [docs[name]], timeline_id } })
const s1 = await setTl('ch03b-into-the-echo.md', echo.data.id)
eq('chapter 3b goes on "Into the echo"', s1.status, 200)
eq('its canon moves with it (web)', [s1.data.canon_moved, s1.data.canon_kept], [2, 0])
ok('the kitchen-vs-chapel conflict closes by timeline', s1.data.conflicts_closed >= 1, s1.data)
const s2 = await setTl('ch03c-the-other-echo.md', other.data.id)
eq('chapter 3c goes on "The other echo"', s2.status, 200)
const all = (await a('/api/conflicts')).data
const status = (x, y) => all.find(c => pair(c) === key(x, y) && c.rule.endsWith('TIME_LOCATION_OVERLAP'))?.status
eq('kitchen (main, after the branch point) vs chapel (branch): resolved_by_timeline', status(T, B1), 'resolved_by_timeline')
eq('kitchen vs orchard: resolved_by_timeline', status(T, C1), 'resolved_by_timeline')
eq('chapel vs orchard (sibling branches): resolved_by_timeline', status(B1, C1), 'resolved_by_timeline')
eq('lighthouse (main, before the branch point) vs harbour (branch): still open', status(A1, B2), 'open')
const audit = (await a('/api/audit')).data
ok('each closure is audited', audit.filter(e => e.event_type === 'conflict.resolved_by_timeline').length >= 3)
ok('the document move is audited', audit.some(e => e.event_type === 'document.timeline_set' && e.detail.to === echo.data.id && e.detail.canon_moved === 2))

// A fresh scan agrees: only the trunk-before-the-branch-point pair is a conflict.
await scan()
open = await openPairs()
eq('after a scan, the only open placement conflict is lighthouse vs harbour', [...open], [key(A1, B2)])

// Each fact says where it lives; a timeline filter shows the timeline and its shared history.
const canon = (await a('/api/facts?status=canon')).data
const tlOf = id => canon.find(f => f.id === id)?.timeline_id
eq('facts carry their timeline', [tlOf(A1), tlOf(T), tlOf(B1), tlOf(C1)], ['main', 'main', echo.data.id, other.data.id])
const seen = new Set((await a(`/api/facts?status=canon&timeline=${echo.data.id}`)).data.map(f => f.id))
ok('"Into the echo" sees its own facts and main before the branch point (and untimed main facts)', [B1, B2, A1, KEY, RULE].every(i => seen.has(i)), [...seen])
ok('"Into the echo" does not see main after the branch point, nor its sibling', !seen.has(T) && !seen.has(C1))
const conflictsSeen = (await a(`/api/conflicts?timeline=${other.data.id}`)).data.filter(c => c.status === 'open')
eq('"The other echo" sees no open conflict (lighthouse vs harbour is on its sibling)', conflictsSeen.length, 0)

// ---- impact ----
const impact = async (target, proposed) => {
  const r = await a('/api/changes', { method: 'POST', body: { target_fact_id: target, proposed_statement: proposed, rationale: 'probe' } })
  eq(`change proposed on "${proposed}"`, r.status, 200)
  return r.data.impact ?? (await a('/api/changes')).data.find(c => c.id === r.data.id).impact
}
const docTitle = id => Object.entries(docs).find(([, d]) => d === id)?.[0]
const trunk = await impact(KEY, 'Mira carries the iron key.')
const trunkDocs = new Set(trunk.filter(i => i.target_type === 'document').map(i => docTitle(i.target_id)))
const trunkFacts = new Set(trunk.filter(i => i.target_type === 'fact').map(i => i.target_id))
ok('a main change reaches the branch (its shared history holds the fact)', trunkFacts.has(B1) && trunkDocs.has('ch03b-into-the-echo.md'), [...trunkDocs])
ok('impact items still carry path, evidence and rationale', trunk.every(i => i.path?.length >= 2 && Array.isArray(i.evidence_ids) && i.rationale))
const branch = await impact(B1, 'Mira is in the flooded chapel at noon on Day 4.')
const branchFacts = new Set(branch.filter(i => i.target_type === 'fact').map(i => i.target_id))
const branchDocs = new Set(branch.filter(i => i.target_type === 'document').map(i => docTitle(i.target_id)))
ok('a branch change never reaches main', ![A1, T, KEY, RULE].some(i => branchFacts.has(i)) && !branchDocs.has('ch01-the-house.md') && !branchDocs.has('ch03-going-back.md'), [...branchFacts, ...branchDocs])
ok('nor its sibling', !branchFacts.has(C1) && !branchDocs.has('ch03c-the-other-echo.md'))
ok('it still lists the branch\'s own fact and document', branchFacts.has(B2) && branchDocs.has('ch03b-into-the-echo.md'), [...branchDocs])

// ---- Ask: "Where is Mira?" differs by timeline ----
const ask = (await a('/api/qa', { method: 'POST', body: { question: 'Where is Mira?' } })).data
ok('Ask answers a where-question per timeline when the timelines differ', Array.isArray(ask.by_timeline) && ask.by_timeline.length === 3, ask)
const byName = Object.fromEntries(ask.by_timeline.map(b => [b.timeline_name, b.cited.map(f => f.id)]))
ok('main\'s answer cites the kitchen, not the chapel or orchard', byName['Main timeline'].includes(T) && !byName['Main timeline'].includes(B1) && !byName['Main timeline'].includes(C1), byName)
ok('the branch\'s answer cites the chapel, not the kitchen', byName['Into the echo'].includes(B1) && !byName['Into the echo'].includes(T), byName)
const askOne = (await a('/api/qa', { method: 'POST', body: { question: 'Where is Mira?', timeline: other.data.id } })).data
ok('Ask with a timeline answers from what it sees', askOne.cited.some(f => f.id === C1) && !askOne.cited.some(f => [T, B1].includes(f.id)) && !askOne.by_timeline, askOne)

// ---- Ask in a conversation (the Ask page): a timeline filter, or per timeline when none is chosen ----
const convo = await a('/api/conversations', { method: 'POST', body: { text: 'Where is Mira?', mode: 'canon' } })
eq('an Ask conversation starts', convo.status, 200)
const canonPart = m => m.parts.find(p => p.type === 'canon')
const firstAnswer = canonPart(convo.data.messages.find(m => m.role === 'assistant'))
soft('with no timeline chosen, the conversation answers per timeline', firstAnswer?.by_timeline?.length === 3, firstAnswer)
const scoped = await a(`/api/conversations/${convo.data.conversation.id}/messages`, { method: 'POST', body: { text: 'Where is Mira?', mode: 'canon', timeline: other.data.id } })
eq('a question asked on one timeline', scoped.status, 200)
const [askedOn, answeredOn] = scoped.data.messages
softEq('the question carries its timeline', askedOn.timeline_id, other.data.id)
const scopedPart = canonPart(answeredOn)
soft('the answer reads only what that timeline sees: the orchard, not the kitchen or chapel, and not per timeline',
  scopedPart.cited.some(f => f.id === C1) && !scopedPart.cited.some(f => [T, B1].includes(f.id)) && !scopedPart.by_timeline && scopedPart.timeline_id === other.data.id, scopedPart)
softEq('an unknown timeline is refused', (await a(`/api/conversations/${convo.data.conversation.id}/messages`, { method: 'POST', body: { text: 'Where is Mira?', mode: 'canon', timeline: 'tl_0000000000000000' } })).status, 404)

// ---- MCP: reads, editorial writes for full tokens, canon moves refused ----
const tok = (await a('/api/agent-tokens', { method: 'POST', body: { name: 'Timelines agent', level: 'full' } })).data
const mcp = new Client({ name: 'timelines-probe', version: '1.0.0' })
await mcp.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${tok.secret}` } } }))
const call = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); return { isError: !!r.isError, data: JSON.parse(r.content[0].text) } }
const listed = await call('ct_project', { action: 'timelines' })
eq('ct_project timelines lists them', listed.data.timelines?.map(t => t.name), ['Main timeline', 'Into the echo', 'The other echo'])
const nested = await call('ct_project', { action: 'timeline_create', name: 'Deeper echo', parent: 'Into the echo', branch_point: 'D4' })
ok('a full token creates a nested branch', !nested.isError && nested.data.parent_id === echo.data.id, nested.data)
const renamed = await call('ct_project', { action: 'timeline_rename', timeline: nested.data.id, name: 'Deepest echo' })
ok('a full token renames it', !renamed.isError && renamed.data.name === 'Deepest echo', renamed.data)
const moveCanon = await call('ct_review', { action: 'move', fact_id: B1, timeline: 'main' })
ok('moving an accepted canon fact over MCP is refused FORBIDDEN', moveCanon.isError && moveCanon.data.error?.code === 'FORBIDDEN', moveCanon.data)
eq('and it did not move', (await a('/api/facts?status=canon')).data.find(f => f.id === B1).timeline_id, echo.data.id)
const pendingId = await author('ch03b-into-the-echo.md', 'Mira steps into the echo.', { statement: 'Mira steps into the echo.', kind: 'event', subject: 'Mira', predicate: 'steps_into', object: 'Echo' }, 'review')
const movePending = await call('ct_review', { action: 'move', fact_id: pendingId, timeline: 'The other echo' })
ok('a pending candidate moves over MCP', !movePending.isError && movePending.data.timeline_id === other.data.id, movePending.data)
const reviewList = await call('ct_review', { action: 'list', status: 'pending' })
eq('ct_review list says each candidate\'s timeline', reviewList.data.facts.find(f => f.id === pendingId)?.timeline, other.data.id)
const viaMcp = await call('ct_library', { action: 'set_timeline', documents: ['ch01-the-house.md'], timeline: 'The other echo' })
ok('a full token sets a document\'s timeline; its canon stays (moving canon is a person\'s decision)', !viaMcp.isError && viaMcp.data.canon_kept === 3 && viaMcp.data.canon_moved === 0, viaMcp.data)
const canon2 = (await a('/api/facts?status=canon')).data
eq('the chapter\'s canon is still on main', [A1, KEY, RULE].map(i => canon2.find(f => f.id === i).timeline_id), ['main', 'main', 'main'])
eq('a delete that would move canon is refused over MCP', (await call('ct_project', { action: 'timeline_delete', timeline: 'The other echo', move_to: 'main' })).data.error?.code, 'FORBIDDEN')
// Back to main on the web (nothing moves: the canon was pinned there).
eq('chapter 1 back on main', (await setTl('ch01-the-house.md', 'main')).status, 200)
const check = async (timeline) => (await call('ct_check_facts', { facts: [{ kind: 'event', subject: 'Mira', predicate: 'located_at', object: 'Bell tower', time_from: 'D4 12:00' }], ...(timeline && { timeline }) })).data
const onBranch = await check('Into the echo')
const onMain = await check()
const hit = r => new Set(r.would_raise.map(h => h.right?.fact_id ?? h.left?.fact_id))
ok('ct_check_facts on a branch compares with what it sees', hit(onBranch).has(B1) && !hit(onBranch).has(T) && !hit(onBranch).has(C1), onBranch.would_raise)
ok('ct_check_facts on main compares with main', hit(onMain).has(T) && !hit(onMain).has(B1), onMain.would_raise)
await mcp.close()

// ---- a person moves a canon fact on the web; deleting timelines ----
const mv = await a(`/api/facts/${B2}/timeline`, { method: 'POST', body: { timeline_id: other.data.id } })
eq('a person moves a canon fact to the sibling branch', mv.status, 200)
ok('lighthouse (main, before) vs harbour is still seen from the sibling, so it stays open', (await a('/api/conflicts')).data.find(c => pair(c) === key(A1, B2) && c.rule.endsWith('TIME_LOCATION_OVERLAP')).status === 'open')
const mv2 = await a(`/api/facts/${A1}/timeline`, { method: 'POST', body: { timeline_id: echo.data.id } })
ok('moving the lighthouse fact to the other branch separates the pair', mv2.status === 200 && mv2.data.conflicts_closed >= 1, mv2.data)
eq('lighthouse vs harbour: resolved_by_timeline', (await a('/api/conflicts')).data.find(c => pair(c) === key(A1, B2) && c.rule.endsWith('TIME_LOCATION_OVERLAP')).status, 'resolved_by_timeline')
const lhBefore = (await a('/api/conflicts')).data.filter(c => pair(c) === key(A1, B2) && c.rule.endsWith('TIME_LOCATION_OVERLAP'))
eq('null puts it back on its document\'s timeline', (await a(`/api/facts/${A1}/timeline`, { method: 'POST', body: { timeline_id: null } })).data.timeline_id, 'main')
// Back on main the sibling sees the lighthouse fact again: the conflict the move closed comes back (the same row, open).
const lhAfter = (await a('/api/conflicts')).data.filter(c => pair(c) === key(A1, B2) && c.rule.endsWith('TIME_LOCATION_OVERLAP'))
softEq('moving it back reopens the same conflict (one row, open)', lhAfter.map(c => [c.id, c.status]), [[lhBefore[0].id, 'open']])
soft('the reopening is audited with its reason', (await a('/api/audit')).data.some(e => e.event_type === 'conflict.reopened' && e.target_id === lhBefore[0].id && e.detail.reason === 'timeline'))
await scan()
softEq('a scan after that still has one row for the pair, open', (await a('/api/conflicts')).data.filter(c => pair(c) === key(A1, B2) && c.rule.endsWith('TIME_LOCATION_OVERLAP')).map(c => [c.id, c.status]), [[lhBefore[0].id, 'open']])
eq('a timeline others branch from is not deleted', (await a(`/api/timelines/${echo.data.id}?move_to=main`, { method: 'DELETE' })).status, 409)
eq('a timeline with documents needs move_to', (await a(`/api/timelines/${other.data.id}`, { method: 'DELETE' })).data.statusMessage, 'IN_USE')

// ---- the guest demo's copy keeps timelines: the real copy (server/utils/project-copy.ts) on this project's rows ----
if (dbPath) {
  const src = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
  const mem = new DatabaseSync(':memory:')
  mem.exec('pragma foreign_keys = off') // the copy's studio and users are not in this scratch database
  for (const { sql } of src.prepare(`select sql from sqlite_master where type = 'table' and sql is not null and name not like 'sqlite_%'`).all()) mem.exec(sql)
  const snap = snapshotProject(src, project.id)
  const ids = new Map()
  const { fix } = copyIdMapper(ids, 0, p => `${p}_${createHash('sha256').update(`${p}${Math.random()}`).digest('hex').slice(0, 16)}`)
  insertProjectSnapshot(mem, snap, fix, (x, y, r) => createHash('sha256').update([x, y].sort().join('|') + r).digest('hex').slice(0, 24))
  const copyId = ids.get(project.id)
  const tls = db => db.prepare('select id, name, parent_id, branch_label, branch_document_id from timelines where project_id = ? order by rowid').all(db === src ? project.id : copyId)
  const before = tls(src), after = tls(mem)
  eq('the copy has the same timelines', after.map(t => [t.name, t.branch_label]), before.map(t => [t.name, t.branch_label]))
  ok('with fresh ids, parents and branch documents re-pointed', after.every((t, i) => t.id !== before[i].id && t.id === ids.get(before[i].id) && (t.parent_id ?? null) === (before[i].parent_id ? ids.get(before[i].parent_id) : null)
    && (t.branch_document_id ?? null) === (before[i].branch_document_id ? ids.get(before[i].branch_document_id) : null)))
  const placed = (db, pidv) => db.prepare(`select f.id, coalesce(f.timeline_id, (select d.timeline_id from evidence e join documents d on d.id = e.document_id where e.fact_id = f.id order by e.rowid limit 1), 'main') t
    from facts f where f.project_id = ? order by f.rowid`).all(pidv)
  const was = placed(src, project.id), now = placed(mem, copyId)
  eq('every fact of the copy is on the copy of its timeline', now.map(f => f.t), was.map(f => (f.t === 'main' ? 'main' : ids.get(f.t))))
  src.close()
} else console.log('skip guest copy (no database path given)')

// ---- story calendar (c140): a branch point is typed and shown in the project's calendar, stored as D<day> ----
{
  const setCal = calendar => a(`/api/projects/${project.id}/calendar`, { method: 'PUT', body: { calendar } })
  const cal = await setCal({ kind: 'gregorian', start: '2031-03-12' })
  eq('real dates from 12 March 2031', cal.status, 200)
  const dated = await mk({ name: 'Dated branch', parent_id: 'main', branch_point: '14 March 2031 18:00', calendar_version: cal.data.calendar_version })
  eq('a branch point typed as a date', dated.status, 200)
  eq('is stored as D<day>', dated.data.branch_label, 'D3 18:00')
  const row = (await a('/api/timelines')).data.timelines.find(t => t.id === dated.data.id)
  eq('and listed in the calendar (branch_text) next to the stored label', [row.branch_label, row.branch_text], ['D3 18:00', '14 March 2031 18:00'])
  eq('a form converted with another calendar is refused (CALENDAR_CHANGED)', (await mk({ name: 'Stale', parent_id: 'main', branch_point: 'D3', calendar_version: 'stale' })).data.statusMessage, 'CALENDAR_CHANGED')
  eq('remove the dated branch (empty)', (await a(`/api/timelines/${dated.data.id}`, { method: 'DELETE' })).status, 200)
  // A custom calendar's dates run long (era after the year): ct_project timeline_create takes the date ct_project timelines returns.
  const moons = await setCal({ kind: 'custom', year: 312, month: 2, day: 10, era: 'of the Second Moon of the Long Winter', months: [{ name: 'Frostmoon', days: 29 }, { name: 'Thaw', days: 30 }, { name: 'Long Light', days: 40 }] })
  eq('a custom calendar (D1 = 10 Thaw, Year 312)', moons.status, 200)
  const agent = new Client({ name: 'timelines-probe-calendar', version: '1.0.0' })
  await agent.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${tok.secret}` } } }))
  const tool = async (name, args) => { const r = await agent.callTool({ name, arguments: args }); return { isError: !!r.isError, data: JSON.parse(r.content[0].text) } }
  const longDate = '12 Thaw, Year 312 of the Second Moon of the Long Winter, 18:00'
  const viaAgent = await tool('ct_project', { action: 'timeline_create', name: 'Moon branch', parent: 'main', branch_point: longDate })
  ok(`ct_project timeline_create takes a ${longDate.length}-character custom date`, !viaAgent.isError && viaAgent.data.branch_label === 'D3 18:00', viaAgent.data)
  const listedMoon = (await tool('ct_project', { action: 'timelines' })).data.timelines?.find(t => t.name === 'Moon branch')
  eq('ct_project timelines returns that date as branch_text', listedMoon?.branch_text, longDate)
  const again = await tool('ct_project', { action: 'timeline_create', name: 'Moon branch 2', parent: 'main', branch_point: listedMoon?.branch_text })
  ok('the returned branch_text is accepted back as a branch point', !again.isError && again.data.branch_label === 'D3 18:00', again.data)
  await agent.close()
  for (const t of [viaAgent.data, again.data]) if (t?.id) eq(`remove ${t.name} (empty)`, (await a(`/api/timelines/${t.id}`, { method: 'DELETE' })).status, 200)
  eq('story days again', (await setCal({ kind: 'days' })).status, 200)
}

// ---- continuity: a run is for one timeline; canon on a sibling branch is not visible to it ----
{
  const recorded = JSON.parse(readFileSync(new URL('../server/assets/continuity/recorded.json', import.meta.url), 'utf8'))
  const DRAFT = recorded.find(r => r.text.includes('Saltgate')).text
  const WATCH = 'Captain Rourke stands watch at the Bell Gate from 21:00 to 22:00 on Day 2.'
  const ash = (await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Ashbell (timelines probe)', studio_id: studio.id } })).data
  eq('the Ashbell Pass loads', (await a('/api/demo/load', { method: 'POST', body: { set: 'ashbell-pass', expect_project: ash.id } })).status, 200)
  const pend = (await a('/api/facts?status=pending')).data
  await notTheSame((path, body) => a(path, { method: 'POST', body }), pend)
  eq('its verified candidates are accepted', (await a('/api/facts/accept-verified', { method: 'POST', body: { items: pend.map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) })) } })).status, 200)
  const watch = (await a('/api/facts?status=canon')).data.find(f => f.statement === WATCH)
  ok('the Bell Gate watch is canon', watch, WATCH)
  const north = (await mk({ name: 'North road', parent_id: 'main', branch_point: 'D1' })).data
  const south = (await mk({ name: 'South road', parent_id: 'main', branch_point: 'D1' })).data
  ok('two sibling branches', north?.id && south?.id)
  const watchDoc = watch.evidence[0].document_id
  eq('the watch\'s chapter goes on "South road" (its canon moves with it)', (await a('/api/library/timeline', { method: 'POST', body: { document_ids: [watchDoc], timeline_id: south.id } })).status, 200)
  const onNorth = await a('/api/continuity', { method: 'POST', body: { text: DRAFT, timeline: north.id } })
  eq('a continuity run on "North road"', onNorth.status, 200)
  soft('it does not keep the sibling\'s watch: the finding citing it is dropped as not visible',
    !onNorth.data.findings.some(f => f.fact_ids.includes(watch.id)) && onNorth.data.dropped.some(d => /timeline/.test(d.reason)), { findings: onNorth.data.findings, dropped: onNorth.data.dropped })
  // Agent activity is site-admin only (c155): without METRICS_ADMIN_EMAIL this account gets a 403 body, which proves nothing.
  if (METRICS_ADMIN) {
    const trace = await a(`/api/agents/runs?run=${onNorth.data.id}`)
    eq('the run\'s trace is readable (this account is a site admin)', trace.status, 200)
    soft('no tool result handed the agent the sibling\'s fact', !JSON.stringify(trace.data).includes(watch.id))
  } else console.log('skip trace check (METRICS_ADMIN_EMAIL not set: /api/agents/runs is site-admin only)')
  softEq('the run says its timeline', onNorth.data.timeline_id, north.id)
  const onSouth = await a('/api/continuity', { method: 'POST', body: { text: DRAFT, timeline: south.id } })
  soft('on "South road" the watch is seen and cited', onSouth.status === 200 && onSouth.data.findings.some(f => f.fact_ids.includes(watch.id)), onSouth.data)
}

// ---- the gold metrics are the same with no timelines and with an empty branch ----
if (METRICS_ADMIN) {
  const gold = (await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Broken Tide (timelines probe)', studio_id: studio.id } })).data
  ok('a Broken Tide project', gold?.id, gold)
  eq('Broken Tide loads', (await a('/api/demo/load', { method: 'POST', body: { set: 'broken-tide', expect_project: gold.id } })).status, 200)
  for (const f of (await a('/api/facts?status=pending')).data) {
    if (!f.evidence.some(e => e.verified) || /sisters/.test(f.statement)) continue
    eq(`accept ${f.id}`, (await a(`/api/facts/${f.id}/review`, { method: 'POST', body: { decision: 'accept' } })).status, 200)
  }
  const metrics = async () => {
    await scan()
    const r = await a('/api/eval', { method: 'POST' })
    eq('evaluation runs', r.status, 200)
    return Object.fromEntries(r.data.results.filter(x => !/latency|model_calls/.test(x.key)).map(x => [x.key, [x.num, x.den, x.pass]]))
  }
  const plain = await metrics()
  ok('gold metrics measured', Object.keys(plain).length >= 5, plain)
  eq('an empty branch in the Broken Tide project', (await mk({ name: 'Unused branch', parent_id: 'main', branch_point: 'D1' })).status, 200)
  eq('gold metrics are the same with an empty branch defined', await metrics(), plain)
} else console.log('skip gold metrics (METRICS_ADMIN_EMAIL not set: /api/eval is site-admin only)')

if (fails.length) {
  console.log(`timelines probe: ${fails.length} check(s) failed:\n- ${fails.join('\n- ')}`)
  process.exit(1)
}
console.log('timelines probe: all checks passed')
