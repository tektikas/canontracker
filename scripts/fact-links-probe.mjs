// Fact ↔ entity links probe (c184, v1.1.0 C): node scripts/fact-links-probe.mjs <url> <db>
// <db> = the server's database (<server cwd>/.data/storybible.db), read with its own connection; a copy of it is made in the
// system temp folder for the backfill step and removed after. Mock mode (recorded replays). Throwaway accounts.
// Checks:
// 1. auto_extract: a new project has it off (an upload stores the version, makes no candidate); PATCH turns it on (audited
//    project.auto_extract_set) and the next upload extracts; a viewer can't change it.
// 2. Every sample (broken-tide, lantern-row, ashbell-pass, sherlock-holmes, oz, alice) and a guest demo copy: no expected link
//    missing (missingLinks: subject, speaker, participants, a name-typed object, an object or answer some page holds; so no fact
//    without a link either, and Lantern Row's "Tobin apprentice_of Ines" is on Ines's page whatever the order); every subject link
//    is the page holding the subject's analysis identity (entity_merges followed); stub pages never show in the wiki list.
// 3. Every path links: Add fact (a claim with its speaker: /api/facts returns `speaker`, linked as speaker; once accepted, MCP
//    ct_get_fact and ct_search_facts return it too), Edit & accept with a
//    new subject (old link gone, the empty stub removed), a page made with a stub's name adopts the stub (same id, links kept),
//    a merge moves the source page's links, a change applied keeps the old version's pages, a deleted page's facts re-linked.
//    Lead review c184r: an object named before its stub exists gets the link when the stub is filed, and when a person makes the
//    page; a stub is 404 to a direct lookup; a speaker's page lists the claim and can't be deleted while it does; research promote
//    keeps a claim's speaker and links it.
// 4. The database-open backfill on a copy of the real rows: every link and stub removed, backfillFactLinks() (the code db.ts
//    runs at open) links every fact again to the same identities; a second run does nothing. Then only the object links removed
//    (what the first attempt's order-dependent linking could leave): the backfill finds them missing and puts them back.
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { backfillFactLinks, missingLinks, unlinkedFacts } from '../server/utils/fact-links-core.ts'
import { normName } from '../shared/utils/entities.ts'

const base = process.argv[2]
const dbPath = process.argv[3]
if (!base || !dbPath) throw new Error('usage: node scripts/fact-links-probe.mjs <url> <db>')
const run = Date.now().toString(36)
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, { method, headers: form ? { cookie } : { 'content-type': 'application/json', cookie }, body: form ?? (body && JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual)})`) }
const ok = (r, what) => { assert.equal(r.status, 200, `${what}: ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`); return r.data }
const form = (name, text) => { const f = new FormData(); f.append('files', new Blob([text], { type: 'text/markdown' }), name); return f }

// What the rule says about one project, read from the database: facts without a link to an existing page, subject links that
// point at a page other than the subject's identity, and the counts.
function linkState(projectId) {
  const unlinked = unlinkedFacts(db, projectId).length
  const missing = missingLinks(db, projectId)
  const merges = new Map(db.prepare('select name_norm, canonical from entity_merges where project_id = ?').all(projectId).map(m => [m.name_norm, normName(m.canonical)]))
  const kept = n => merges.get(normName(n)) ?? normName(n)
  const rows = db.prepare(`select f.id, f.subject, e.analysis_name, e.name, e.origin from fact_entities fe join facts f on f.id = fe.fact_id join entities e on e.id = fe.entity_id
    where fe.project_id = ? and fe.role = 'subject'`).all(projectId)
  const wrong = rows.filter(r => kept(r.subject) !== normName(r.analysis_name ?? r.name) && kept(r.subject) !== normName('(unnamed)'))
  const n = sql => db.prepare(sql).get(projectId).n
  return {
    unlinked, missing: missing.length, missing_sample: missing.slice(0, 3), wrong_subject: wrong.length,
    facts: n('select count(*) n from facts where project_id = ?'),
    links: n('select count(*) n from fact_entities where project_id = ?'),
    stubs: n(`select count(*) n from entities where project_id = ? and origin = 'stub'`),
    pages: n(`select count(*) n from entities where project_id = ? and origin != 'stub'`),
  }
}

const ada = client()
ok(await ada('/api/auth/signup', { method: 'POST', body: { name: 'Ada', email: `ada-${run}@fact-links-probe.test`, password: 'correct horse' } }), 'sign up')
const studio = ok(await ada('/api/studios', { method: 'POST', body: { name: `Links ${run}` } }), 'studio')

// 1. auto_extract.
const fresh = ok(await ada('/api/projects', { method: 'POST', body: { name: `Fresh ${run}`, studio_id: studio.id } }), 'fresh project')
check('a new project has auto_extract off', [fresh.auto_extract, ok(await ada(`/api/projects/${fresh.id}`), 'project').project.auto_extract], [false, false])
const s01 = readFileSync('server/assets/broken-tide/docs/S01.md', 'utf8')
const s02 = readFileSync('server/assets/broken-tide/docs/S02.md', 'utf8')
const off = ok(await ada('/api/documents', { method: 'POST', form: form('S01.md', s01) }), 'upload with auto_extract off').results[0]
check('off: the version is stored, no extraction, no candidate', [off.status, off.extraction, off.candidates, off.auto_extract], ['imported', null, 0, false])
check('off: no fact in the project', db.prepare('select count(*) n from facts where project_id = ?').get(fresh.id).n, 0)
check('PATCH auto_extract must be a boolean', (await ada(`/api/projects/${fresh.id}`, { method: 'PATCH', body: { auto_extract: 'yes' } })).status, 400)
check('PATCH turns it on', ok(await ada(`/api/projects/${fresh.id}`, { method: 'PATCH', body: { auto_extract: true } }), 'patch').auto_extract, true)
const audited = ok(await ada('/api/audit'), 'audit').filter(e => e.event_type === 'project.auto_extract_set').map(e => e.detail)
check('audited project.auto_extract_set', audited, [{ auto_extract: true, was: false }])
const on = ok(await ada('/api/documents', { method: 'POST', form: form('S02.md', s02) }), 'upload with auto_extract on').results[0]
check('on: the upload extracts (recorded replay)', on.candidates > 0, true)
check('on: every candidate linked to its subject\'s page', (({ unlinked, missing, wrong_subject }) => ({ unlinked, missing, wrong_subject }))(linkState(fresh.id)), { unlinked: 0, missing: 0, wrong_subject: 0 })

// 2. Every sample, then a guest copy.
const SETS = ['broken-tide', 'lantern-row', 'ashbell-pass', 'sherlock-holmes', 'oz', 'alice']
const projects = {}
for (const set of SETS) {
  const p = ok(await ada('/api/projects', { method: 'POST', body: { name: `${set} ${run}`, studio_id: studio.id } }), `project ${set}`)
  projects[set] = p.id
  const t0 = Date.now()
  ok(await ada('/api/demo/load', { method: 'POST', body: { set } }), `load ${set}`)
  const s = linkState(p.id)
  console.log(`--  ${set}: ${s.facts} facts, ${s.links} links, ${s.pages} pages, ${s.stubs} stub pages (${Date.now() - t0} ms)`)
  check(`${set}: no expected link missing, no fact without a link, every subject on its identity's page`, [s.missing, s.missing_sample, s.unlinked, s.wrong_subject], [0, [], 0, 0])
  check(`${set}: the wiki lists no stub page`, ok(await ada('/api/entities'), 'entities').filter(e => e.origin === 'stub').length, 0)
}
const guest = client()
ok(await guest('/api/auth/guest', { method: 'POST' }), 'guest demo')
const guestProjects = ok(await guest('/api/me'), 'guest me').projects.map(p => p.id)
check('guest demo: three projects', guestProjects.length, 3)
for (const id of guestProjects) {
  const s = linkState(id)
  console.log(`--  guest ${id}: ${s.facts} facts, ${s.links} links, ${s.stubs} stub pages`)
  check(`guest copy ${id}: no expected link missing, no fact without a link`, [s.missing, s.unlinked, s.wrong_subject], [0, 0, 0])
}
// Lantern Row's apprenticeship (the review's case): Tobin's fact comes before any fact about Ines, and is on Ines's page.
const lrLinks = db.prepare(`select fe.role, coalesce(e.analysis_name, e.name) n from facts f join fact_entities fe on fe.fact_id = f.id join entities e on e.id = fe.entity_id
  where f.project_id = ? and f.subject = 'Tobin' and f.predicate = 'apprentice_of' order by fe.role`).all(projects['lantern-row']).map(r => [r.role, r.n])
check('lantern-row: Tobin → apprentice_of → Ines is on Tobin\'s page and Ines\'s', lrLinks, [['object', 'Ines'], ['subject', 'Tobin']])

// 3. The paths, on Broken Tide.
ok(await ada(`/api/projects/${projects['broken-tide']}/switch`, { method: 'POST' }), 'switch to broken-tide')
const bt = projects['broken-tide']
const linksOf = id => db.prepare(`select fe.role, e.id, e.name, e.origin from fact_entities fe join entities e on e.id = fe.entity_id where fe.fact_id = ? order by fe.role, e.name`).all(id).map(r => ({ ...r }))
const docs = ok(await ada('/api/documents'), 'documents')
const doc = docs.find(d => d.name === 'S01.md')
const reader = ok(await ada(`/api/documents/${doc.id}`), 'S01')
const passage = reader.passages.find(p => p.text.length > 60)
const quote = passage.text.slice(0, 50).trim()
const speakerName = `Quill ${run}`
const claim = ok(await ada('/api/facts', { method: 'POST', body: { to: 'review', document_id: doc.id, passage_id: passage.id, quote, kind: 'claim', speaker: speakerName, subject: 'Leya', predicate: 'says', statement: 'The tide gate was opened from the inside.' } }), 'add a claim')
const claimRow = ok(await ada('/api/facts?status=pending'), 'pending').find(f => f.id === claim.id)
check('/api/facts returns the claim\'s speaker', [claimRow.kind, claimRow.speaker], ['claim', speakerName])
const cl = linksOf(claim.id)
check('the claim is on the subject\'s page and the speaker\'s (a stub)', cl.map(l => [l.role, l.name, l.origin]), [['speaker', speakerName, 'stub'], ['subject', 'Leya', db.prepare('select origin from entities where id = ?').get(cl.find(l => l.role === 'subject').id).origin]])

// Accepted, the claim reads with its speaker over MCP too (ct_get_fact, ct_search_facts).
ok(await ada(`/api/facts/${claim.id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept the claim')
const tok = ok(await ada('/api/agent-tokens', { method: 'POST', body: { name: 'fact-links probe' } }), 'agent token')
const mcp = new Client({ name: 'fact-links-probe', version: '1.0.0' })
await mcp.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${tok.secret}` } } }))
const tool = async (name, args) => JSON.parse((await mcp.callTool({ name, arguments: args })).content[0].text)
const viaMcp = await tool('ct_get_fact', { fact_id: claim.id })
const found = (await tool('ct_search_facts', { query: 'tide gate opened inside', limit: 50 })).facts.find(f => f.id === claim.id)
check('MCP ct_get_fact and ct_search_facts return the claim\'s speaker', [viaMcp.kind, viaMcp.speaker, found?.speaker], ['claim', speakerName, speakerName])

// Edit & accept with a new subject: the old name's link goes, the new name's comes; a stub left with nothing is removed.
const lone = ok(await ada('/api/facts', { method: 'POST', body: { to: 'review', document_id: doc.id, passage_id: passage.id, quote, kind: 'character', subject: `Lone ${run}`, predicate: 'waits', statement: 'Someone waits at the gate.' } }), 'a candidate with its own stub')
const loneStub = linksOf(lone.id)[0]
check('its subject is a stub page', [loneStub.role, loneStub.origin], ['subject', 'stub'])
ok(await ada(`/api/facts/${lone.id}/review`, { method: 'POST', body: { decision: 'correct_and_accept', corrected: { subject: 'Leya' } } }), 'edit & accept')
check('after Edit & accept: on Leya\'s page only', linksOf(lone.id).map(l => [l.role, l.name]), [['subject', 'Leya']])
check('the empty stub is removed', db.prepare('select count(*) n from entities where id = ?').get(loneStub.id).n, 0)
check('a canon fact that is no claim has no speaker field over MCP', 'speaker' in (await tool('ct_get_fact', { fact_id: lone.id })), false)
await mcp.close()

// c184r (1): an object named before its stub exists. Kiln is first only an object (typed as a place: a stub at once); Bram is
// first an untyped object (no stub), then a subject (its stub): the earlier fact gets its object link then. Ostler Hall stays an
// untyped object until a person makes its page: the page gets the link.
const add = async (body, what) => ok(await ada('/api/facts', { method: 'POST', body: { to: 'review', document_id: doc.id, passage_id: passage.id, quote, ...body } }), what)
const bram = `Bram ${run}`, hall = `Ostler Hall ${run}`
const early = await add({ kind: 'relationship', subject: 'Leya', predicate: 'apprentice_of', object: bram, statement: 'Leya is apprenticed to Bram.' }, 'a fact naming Bram as its object')
check('an untyped object with no page: no link yet', linksOf(early.id).map(l => l.role), ['subject'])
const later = await add({ kind: 'character', subject: bram, predicate: 'keeps', object: 'the kiln', statement: 'Bram keeps the kiln.' }, 'a fact about Bram')
check('Bram\'s stub filed by the later fact: the earlier fact is on it as object', linksOf(early.id).map(l => [l.role, l.name]), [['object', bram], ['subject', 'Leya']])
check('…the same stub as the later fact\'s subject', linksOf(early.id).find(l => l.role === 'object').id, linksOf(later.id).find(l => l.role === 'subject').id)
const typed = await add({ kind: 'event', subject: 'Leya', predicate: 'travels_to', object: `Kiln ${run}`, object_type: 'location', statement: 'Leya travels to the Kiln.' }, 'a fact with an object typed as a place')
check('an object typed as a name gets its stub at once', linksOf(typed.id).map(l => [l.role, l.name, l.origin]).filter(l => l[0] === 'object'), [['object', `Kiln ${run}`, 'stub']])
const visit = await add({ kind: 'event', subject: 'Leya', predicate: 'visits', object: hall, statement: 'Leya visits Ostler Hall.' }, 'a fact naming Ostler Hall (untyped)')
check('Ostler Hall: no page, no link', linksOf(visit.id).map(l => l.role), ['subject'])
const hallPage = ok(await ada('/api/entities', { method: 'POST', body: { name: hall, kind: 'location' } }), 'a person makes Ostler Hall\'s page')
check('the new page links the fact naming it', linksOf(visit.id).map(l => [l.role, l.id]), [['object', hallPage.id], ['subject', linksOf(visit.id).find(l => l.role === 'subject').id]])
check('the page lists the candidate', ok(await ada(`/api/entities/${hallPage.id}`), 'Ostler Hall\'s page').pending, 1)

// c184r (3): research promote keeps a claim's speaker and links it (a recorded research note on this project).
const RQ = 'How far does Europa orbit from Jupiter, and what is the one-way light delay from Earth to Europa at 628 million km?'
const researched = ok(await ada('/api/research', { method: 'POST', body: { question: RQ } }), 'a recorded research note')
const rnote = ok(await ada(`/api/research/${researched.noteIds[0]}`), 'the note')
const promoted = ok(await ada(`/api/research/${rnote.id}/promote`, { method: 'POST', body: { as: 'fact', kind: 'claim', speaker: `Vell ${run}`, subject: 'Europa', predicate: 'says', statement: 'Europa is far from Jupiter.', quote: rnote.answer.split(/(?<=[.!?])\s+/)[0] } }), 'promote as a claim with a speaker')
check('the promoted claim keeps its speaker', db.prepare('select speaker from facts where id = ?').get(promoted.id).speaker, `Vell ${run}`)
check('…linked with role speaker', linksOf(promoted.id).map(l => [l.role, l.name]), [['speaker', `Vell ${run}`], ['subject', 'Europa']])

// c184r (2): a stub is no page to a direct lookup; a speaker's page lists what they said and can't be deleted while it does.
const speakerStub = cl.find(l => l.role === 'speaker')
check('a stub is 404 to GET /api/entities/<id>', (await ada(`/api/entities/${speakerStub.id}`)).status, 404)

// A page made with a stub's name: the stub becomes the page (same id), its links stay.
const page = ok(await ada('/api/entities', { method: 'POST', body: { name: speakerName, kind: 'character' } }), 'create a page with the stub\'s name')
check('the stub is adopted: same id, origin manual, listed in the wiki', [page.id, db.prepare('select origin from entities where id = ?').get(page.id).origin, ok(await ada('/api/entities'), 'entities').some(e => e.id === page.id)], [speakerStub.id, 'manual', true])
check('the claim is still on it as speaker', linksOf(claim.id).find(l => l.role === 'speaker').id, page.id)
check('the speaker\'s page lists the accepted claim (what they said)', ok(await ada(`/api/entities/${page.id}`), 'the speaker\'s page').facts.map(f => f.id).includes(claim.id), true)
check('…and can\'t be deleted while it does (IN_USE counts the speaker)', [(await ada(`/api/entities/${page.id}`, { method: 'DELETE' })).status, linksOf(claim.id).find(l => l.role === 'speaker').id], [409, page.id])

// A merge moves the source page's links.
const other = ok(await ada('/api/entities', { method: 'POST', body: { name: `Quillon ${run}`, kind: 'character' } }), 'a second page')
ok(await ada(`/api/entities/${page.id}/merge`, { method: 'POST', body: { into: other.id } }), 'merge the speaker\'s page into it')
check('after the merge the claim\'s speaker link is on the kept page', linksOf(claim.id).find(l => l.role === 'speaker').id, other.id)
check('no link points at the merged-away page', db.prepare('select count(*) n from fact_entities where entity_id = ?').get(page.id).n, 0)

// A change applied: the new version is on the old version's pages.
const canon = ok(await ada('/api/facts?status=canon'), 'canon')
let target = canon.find(f => linksOf(f.id).length > 1) ?? canon[0]
if (!target) {
  const pend = ok(await ada('/api/facts?status=pending'), 'pending').find(f => f.evidence.some(e => e.verified))
  ok(await ada(`/api/facts/${pend.id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept one')
  target = pend
}
const change = ok(await ada('/api/changes', { method: 'POST', body: { target_fact_id: target.id, proposed_statement: `${target.statement} (reworded ${run})`, rationale: 'probe' } }), 'propose a change')
ok(await ada(`/api/changes/${change.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'probe' } }), 'apply the change')
const applied = ok(await ada('/api/changes'), 'changes').find(c => c.id === change.id)
const pagesOf = id => linksOf(id).map(l => [l.role, l.id])
check('the new version is on the old version\'s pages', pagesOf(applied.new_fact_id), pagesOf(target.id))

// A page deleted: what linked to it is linked again by name (a rejected candidate naming it).
const ghost = `Ghost ${run}`
const g = ok(await ada('/api/facts', { method: 'POST', body: { to: 'review', document_id: doc.id, passage_id: passage.id, quote, kind: 'character', subject: ghost, predicate: 'haunts', statement: 'A ghost haunts the gate.' } }), 'a candidate for a ghost')
const ghostPage = ok(await ada('/api/entities', { method: 'POST', body: { name: ghost, kind: 'character' } }), 'its page (adopts the stub)')
ok(await ada(`/api/facts/${g.id}/review`, { method: 'POST', body: { decision: 'reject', rationale: 'probe' } }), 'reject it')
ok(await ada(`/api/entities/${ghostPage.id}`, { method: 'DELETE' }), 'delete the page')
const after = linksOf(g.id)
check('the rejected candidate is linked again (to a new stub)', [after.length, after[0]?.origin, after[0]?.id !== ghostPage.id], [1, 'stub', true])
check('Broken Tide after every path: no expected link missing, zero unlinked', (({ unlinked, missing, wrong_subject }) => ({ unlinked, missing, wrong_subject }))(linkState(bt)), { unlinked: 0, missing: 0, wrong_subject: 0 })

// 4. The database-open backfill, on a copy of these real rows.
const copyPath = join(tmpdir(), `fact-links-probe-${run}.db`)
db.exec(`vacuum into '${copyPath.replaceAll("'", "''")}'`)
const copy = new DatabaseSync(copyPath)
try {
  const ids = [...Object.values(projects), ...guestProjects]
  const identity = () => new Set(copy.prepare(`select fe.fact_id, fe.role, coalesce(e.analysis_name, e.name) n from fact_entities fe join entities e on e.id = fe.entity_id
    where fe.project_id in (select value from json_each(?))`).all(JSON.stringify(ids)).map(r => `${r.fact_id} ${r.role} ${normName(r.n)}`))
  const before = identity()
  copy.prepare('delete from fact_entities where project_id in (select value from json_each(?))').run(JSON.stringify(ids))
  copy.prepare(`delete from entities where origin = 'stub' and project_id in (select value from json_each(?))`).run(JSON.stringify(ids))
  const facts = copy.prepare('select count(*) n from facts where project_id in (select value from json_each(?))').get(JSON.stringify(ids)).n
  check('the copy: every fact of these projects unlinked', ids.reduce((n, id) => n + unlinkedFacts(copy, id).length, 0), facts)
  const t0 = Date.now()
  const first = backfillFactLinks(copy)
  console.log(`--  backfill: ${JSON.stringify(first)} in ${Date.now() - t0} ms`)
  check('backfill: every fact linked again, no expected link missing', [first.facts >= facts, unlinkedFacts(copy).length, missingLinks(copy).length], [true, 0, 0])
  const lost = [...before].filter(k => !identity().has(k))
  // Links made by an explicit choice rather than by name (none in this probe's projects) would be the only difference.
  check('backfill: the same links by identity as the app wrote', lost.slice(0, 5), [])
  const second = backfillFactLinks(copy)
  check('backfill again: nothing to do', [second.facts, second.links, second.stubs], [0, 0, 0])
  // What fea8d0a's order-dependent linking could leave: facts linked, objects not. Counting facts without a link misses it.
  const objects = Number(copy.prepare(`delete from fact_entities where role = 'object' and project_id in (select value from json_each(?))`).run(JSON.stringify(ids)).changes)
  check('only object links removed: no fact without a link, yet links missing', [unlinkedFacts(copy).length, missingLinks(copy).length], [0, objects])
  const third = backfillFactLinks(copy)
  check('backfill puts every object link back, filing no stub', [third.links, third.stubs, missingLinks(copy).length, [...before].filter(k => !identity().has(k)).length], [objects, 0, 0, 0])
} finally {
  copy.close()
  rmSync(copyPath, { force: true })
}
db.close()
console.log('fact-links-probe: all checks passed')
