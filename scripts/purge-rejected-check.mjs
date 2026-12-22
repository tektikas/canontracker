// Offline check of scripts/ops/purge-rejected-candidates.mjs (the one-off purge of a project's rejected candidates).
// A throwaway database with the app's real schema (useDb() in a temp folder: SCHEMA plus every column added in place), holding the
// shape of the case it was written for: a review re-run closed the pending candidates (rerun_closed), made fresh pending ones
// (review_rerun_docs.created_ids / conflict_fact_ids), one candidate a person rejected earlier, one the system rejected for a newer
// version, one the re-run made that a person then rejected; canon with a conflict, a change, a task and an Ask answer; critic
// opinions, a critic model call and audit events; and a second project with its own rejected candidate. Rows are written with
// the columns the app's own inserts use (importer.ts, critic.ts, rerun-review.ts, review.post.ts).
// Asserts: the dry run changes nothing and prints fact_ids_sha256; a wrong --expect, a swapped set of the same size (reopened one,
// rejected another: --expect-sha256 differs), --expect 0, an --actor that is no user, a lock not had within 5 s, a blocking reference (conflict, a kept fact's supersedes_id, a critic
// opinion's duplicate_of, a task path), canon history, a running re-run and an unknown schema version are refused with nothing
// changed; --apply deletes exactly the rejected facts with their evidence, critic opinions and fact_entities links (c184), cleans the re-run id lists, writes
// one candidates.purged event, leaves every other row of every table byte-identical (pending candidates, the other project,
// audit_events, model_calls), and no row outside the history tables names a deleted id (scanned independently here); it waits
// for another connection's write lock (WAL, busy_timeout) instead of failing.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { killOnExit, tempDir } from './lib/temp-dir.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tool = join(root, 'scripts/ops/purge-rejected-candidates.mjs')
const dir = tempDir('purge-rejected-check-')
mkdirSync(join(dir, '.data'))
process.chdir(dir)
Object.assign(globalThis, { INTERRUPTED: 'Interrupted by a restart' }) // a Nitro auto-import db.ts reads
const { useDb, SCHEMA_VERSION } = await import('../server/utils/db.ts')
const db = useDb()
// Stays in the temp folder: useDb() starts its checkpoint worker later, and it opens ./.data/storybible.db from the current folder.
const file = join(dir, '.data/storybible.db')

// --- The fixture ------------------------------------------------------------------------------------------------------------
const P = 'prj_aaaaaaaaaaaaaaaa', OTHER = 'prj_bbbbbbbbbbbbbbbb', RUN = 'rrr_cccccccccccccccc', U = 'usr_dddddddddddddddd'
let seq = 0
const hex = () => (++seq).toString(16).padStart(16, '0')
const at = (m = 0) => new Date(Date.UTC(2026, 11, 4, 9, m)).toISOString()
const ins = (sql, ...v) => db.prepare(sql).run(...v)
ins('insert into users (id, email, name, password_hash, created_at, last_seen_release) values (?, ?, ?, ?, ?, ?)', U, 'owner@purge-check.test', 'Owner', 'x', at(), 'v1')
ins('insert into studios (id, name, created_by, created_at) values (?, ?, ?, ?)', 'std_eeeeeeeeeeeeeeee', 'Studio', U, at())
ins('insert into memberships (studio_id, user_id, role, created_at) values (?, ?, ?, ?)', 'std_eeeeeeeeeeeeeeee', U, 'owner', at())
for (const [id, name] of [[P, 'Target'], [OTHER, 'Other']]) ins('insert into projects (id, studio_id, name, created_at) values (?, ?, ?, ?)', id, 'std_eeeeeeeeeeeeeeee', name, at())

const docs = {}
function doc(project, name, text) {
  const id = `doc_${hex()}`
  ins(`insert into documents (id, title, filename, name, kind, sha256, version, content, imported_at, project_id, origin, created_by, kind_source) values (?, ?, ?, ?, 'scene', ?, 1, ?, ?, ?, 'import', ?, 'name')`,
    id, name, name, name, createHash('sha256').update(text).digest('hex'), text, at(), project, U)
  const passages = text.split('\n\n').map((t, i) => {
    const pid = `pas_${hex()}`
    ins('insert into passages (id, document_id, ordinal, start_line, end_line, text, project_id) values (?, ?, ?, ?, ?, ?, ?)', pid, id, i, i * 2 + 1, i * 2 + 1, t, project)
    return { id: pid, text: t }
  })
  docs[name] = { id, passages }
  return docs[name]
}
const audit = (project, type, target_type, target, actor, detail) => ins('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)', `aud_${hex()}`, type, target_type, target, actor, JSON.stringify(detail), at(++seq % 59), project)

// A fact as extraction stores it (importer.ts extractInto), its evidence, its candidate.created event; then a status.
function fact(project, d, i, statement, status = 'pending', { origin = 'model:extract-v7', ...extra } = {}) {
  const id = `fact_${hex()}`
  const pas = d.passages[i]
  ins(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision, status, confidence, origin, model_id, created_at, project_id, subject_type, object_type)
    values (?, 'event', ?, 'located_at', ?, null, ?, null, null, null, null, 'pending', 0.8, ?, 'muse-spark-1.3', ?, ?, 'character', 'location')`, id, `Subject${i}`, `Place${i}`, statement, origin, at(), project)
  ins('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, project_id) values (?, ?, ?, ?, ?, ?, ?)', `ev_${hex()}`, id, d.id, pas.id, pas.text.slice(0, 20), 1, project)
  audit(project, 'candidate.created', 'fact', id, U, { document_id: d.id, quote_verified: true, model_id: 'muse-spark-1.3' })
  if (status !== 'pending') {
    const sets = Object.entries({ status, decided_at: at(), ...extra })
    ins(`update facts set ${sets.map(([k]) => `${k} = ?`).join(', ')} where id = ?`, ...sets.map(([, v]) => v), id)
  }
  return id
}
const opinion = (project, factId, verdict = 'keep', duplicate_of = null) => ins(`insert into critic_opinions (id, fact_id, verdict, reason, duplicate_of, explanation, suggestion, seen, canon_seen, model_id, prompt_version, created_at, project_id)
  values (?, ?, ?, 'supported', ?, 'Reads as stated.', null, ?, '', 'muse-spark-1.3', 'critic-v3', ?, ?)`, `crit_${hex()}`, factId, verdict, duplicate_of, `seen-${factId}`, at(), project)

const text = Array.from({ length: 12 }, (_, i) => `Passage ${i}: the lantern keeper walks to the harbour at dawn number ${i}.`).join('\n\n')
const d1 = doc(P, 'S01.md', text), d2 = doc(P, 'S02.md', text), o1 = doc(OTHER, 'S01.md', text)

// Canon in the target project, with a conflict, an applied change and its task, an Ask answer citing it.
const c1 = fact(P, d1, 0, 'Subject0 is at the harbour.', 'canon', { decided_by: U }), c2 = fact(P, d1, 1, 'Subject1 is at the mill.', 'canon', { decided_by: U })
audit(P, 'candidate.accepted', 'fact', c1, U, { after: { statement: 'Subject0 is at the harbour.' } })
ins(`insert into conflicts (id, left_fact_id, right_fact_id, rule, origin, rationale, confidence, status, pair_hash, created_at, project_id, severity) values (?, ?, ?, 'EXACT_TIME_LOCATION_OVERLAP', 'rule', 'Both at once.', 1, 'open', ?, ?, ?, 'hard')`, `cfl_${hex()}`, c1, c2, `pair-${c1}-${c2}`, at(), P)
const ch = `chg_${hex()}`
ins(`insert into changes (id, target_fact_id, before_statement, proposed_statement, rationale, status, impact, created_at, project_id) values (?, ?, 'a', 'b', 'why', 'ready_for_review', ?, ?, ?)`, ch, c2, JSON.stringify([{ target_type: 'fact', target_id: c1, path: [c2, c1] }]), at(), P)
ins(`insert into tasks (id, change_id, document_id, status, path, evidence_ids, rationale, hop_count, created_at, updated_at, project_id) values (?, ?, ?, 'open', ?, '[]', 'r', 1, ?, ?, ?)`, `tsk_${hex()}`, ch, d1.id, JSON.stringify([c2, c1]), at(), at(), P)
ins(`insert into conversations (id, title, mode, created_by, created_at, updated_by, updated_at, project_id) values ('cnv_0000000000000001', 'Where?', 'canon', ?, ?, ?, ?, ?)`, U, at(), U, at(), P)
ins(`insert into messages (id, conversation_id, role, author_id, mode, text, parts, created_at, project_id) values (?, 'cnv_0000000000000001', 'assistant', ?, 'canon', 'At the harbour.', ?, ?, ?)`, `msg_${hex()}`, U,
  JSON.stringify([{ type: 'canon', status: 'supported', answer: 'At the harbour.', fact_ids: [c1], asked_as: null, trace_id: 'trc_1', model: 'AI', model_error: null }]), at(), P)

// One a person rejected before the re-run, one the system rejected for a newer version (review.post.ts, importer.ts).
const r0 = fact(P, d1, 2, 'Subject2 is the keeper’s sister.', 'rejected', { rationale: 'Figurative.', decided_by: U })
audit(P, 'candidate.rejected', 'fact', r0, U, { rationale: 'Figurative.', statement: 'Subject2 is the keeper’s sister.' })
opinion(P, r0, 'reject')
const auto = fact(P, d1, 3, 'Subject3 is at the harbour.', 'rejected', { rationale: 'Changed in the newer version (v2)', auto_rejected_doc: d2.id, auto_rejected_reason: 'changed' })
// The pending candidates the re-run closed (rerun-review.ts startRerun), each with an opinion and its audit event.
const closed = [4, 5, 6, 7, 8].map(i => fact(P, d1, i, `Subject${i} is at the harbour.`))
for (const id of closed) opinion(P, id)
ins(`insert into review_reruns (id, project_id, status, started_by, started_by_name, via, started_at, ended_at, closed) values (?, ?, 'done', ?, 'Owner', 'web', ?, ?, ?)`, RUN, P, U, at(), at(), closed.length)
for (const id of closed) {
  ins(`update facts set status = 'rejected', decided_at = ?, rationale = 'Closed by a review re-run started by Owner on 2026-12-04', decided_by = ?, decided_token = null, rerun_closed = ? where id = ?`, at(), U, RUN, id)
  audit(P, 'candidate.rerun_closed', 'fact', id, U, { run_id: RUN, statement: 'x', rationale: 'Closed by a review re-run' })
}
// What the re-run made: fresh pending candidates (with opinions), one a person then rejected (r1), one counted as a clash with canon.
const fresh = [4, 5, 6, 7].map(i => fact(P, d2, i, `Subject${i} is at the harbour.`))
for (const id of fresh) opinion(P, id, 'keep', c1)
const r1 = fact(P, d2, 9, 'Subject9 is at the harbour.', 'rejected', { rationale: 'Wrong.', decided_by: U })
opinion(P, r1, 'needs_edit')
ins(`insert into review_rerun_docs (run_id, document_key, project_id, status, document_id, version, created, merged, conflicts, conflict_fact_ids, stored, created_ids) values (?, 'S01.md', ?, 'done', ?, 1, 0, 2, 0, '[]', 1, '[]')`, RUN, P, d1.id)
ins(`insert into review_rerun_docs (run_id, document_key, project_id, status, document_id, version, created, merged, conflicts, conflict_fact_ids, stored, created_ids) values (?, 'S02.md', ?, 'done', ?, 1, 5, 0, 2, ?, 1, ?)`,
  RUN, P, d2.id, JSON.stringify([fresh[1], r1]), JSON.stringify([...fresh, r1]))
// The critic's model call that read r0 and a fresh one (model_calls: ledger and trace, kept).
ins(`insert into model_calls (id, purpose, model_id, prompt_version, target_type, target_id, input_refs, input, status, latency_ms, output_summary, created_at, project_id, usage_source, cost_usd)
  values (?, 'critic', 'muse-spark-1.3', 'critic-v3', 'batch', ?, ?, ?, 'ok', 900, '2 opinions', ?, ?, 'provider', 0.001)`, `trc_${hex()}`, `crit_${hex()}`, JSON.stringify([r0, fresh[0]]), `${r0}: Subject2 is the keeper’s sister.`, at(), P)
audit(P, 'review.rerun_started', 'project', P, U, { run_id: RUN, closed: closed.length })
// The other project: its own rejected candidate stays.
const otherRejected = fact(OTHER, o1, 0, 'Subject0 is at the mill.', 'rejected', { rationale: 'No.', decided_by: U })
opinion(OTHER, otherRejected, 'reject')
fact(OTHER, o1, 1, 'Subject1 is at the mill.')

const targets = [r0, auto, ...closed, r1]
const EXPECT = targets.length // 8
const SHA = createHash('sha256').update([...targets].sort().join('\n')).digest('hex')

// --- --target old-pending (c174): a third project as the 6 Dec case had it: canon and a rejection from the old extraction, pending
// candidates from extract-v9 and earlier (some under a prompt override), and pending ones that must stay (extract-v10, v10 under an
// override, an agent's proposal, Add fact, Create entity, research, continuity); a finished re-run whose id lists name both kinds;
// a finished extraction (not running).
const Q = 'prj_9999999999999999', OVR = '+o1a2b3c4d'
ins('insert into projects (id, studio_id, name, created_at) values (?, ?, ?, ?)', Q, 'std_eeeeeeeeeeeeeeee', 'Before', at())
const q1 = doc(Q, 'Q01.md', text), q2 = doc(Q, 'Q02.md', text)
const qCanon = [0, 1].map(i => fact(Q, q1, i, `Subject${i} is at the harbour.`, 'canon', { origin: 'model:extract-v9', decided_by: U }))
for (const id of qCanon) audit(Q, 'candidate.accepted', 'fact', id, U, {})
const qRejected = fact(Q, q1, 2, 'Subject2 is a sister.', 'rejected', { origin: 'model:extract-v9', rationale: 'No.', decided_by: U })
const old = { 'extract-v9': [3, 4, 5], [`extract-v9${OVR}`]: [6], 'extract-v4': [7, 8], 'extract-v1': [9] }
const oldIds = Object.fromEntries(Object.entries(old).map(([v, is]) => [v, is.map(i => fact(Q, q1, i, `Subject${i} is at the mill.`, 'pending', { origin: `model:${v}` }))]))
const oldTargets = Object.values(oldIds).flat()
for (const id of oldIds['extract-v9']) opinion(Q, id)
const survivors = {
  v10: fact(Q, q2, 0, 'Subject0 walks.', 'pending', { origin: 'model:extract-v10' }),
  v10b: fact(Q, q2, 1, 'Subject1 walks.', 'pending', { origin: 'model:extract-v10' }),
  v10o: fact(Q, q2, 2, 'Subject2 walks.', 'pending', { origin: `model:extract-v10${OVR}` }),
  agent: fact(Q, q2, 3, 'Subject3 walks.', 'pending', { origin: 'agent:mcp' }),
  human: fact(Q, q2, 4, 'Subject4 walks.', 'pending', { origin: 'human' }),
  entity: fact(Q, q2, 5, 'Subject5 walks.', 'pending', { origin: 'entity:epr_1111111111111111' }),
  research: fact(Q, q2, 6, 'Subject6 walks.', 'pending', { origin: 'research:rsn_2222222222222222' }),
  continuity: fact(Q, q2, 7, 'Subject7 walks.', 'pending', { origin: 'continuity:ctr_3333333333333333' }),
}
opinion(Q, survivors.v10, 'keep', qCanon[0])
const QRUN = 'rrr_9999999999999999'
ins(`insert into review_reruns (id, project_id, status, started_by, started_by_name, via, started_at, ended_at, closed) values (?, ?, 'done', ?, 'Owner', 'web', ?, ?, 0)`, QRUN, Q, U, at(), at())
ins(`insert into review_rerun_docs (run_id, document_key, project_id, status, document_id, version, created, merged, conflicts, conflict_fact_ids, stored, created_ids) values (?, 'Q01.md', ?, 'done', ?, 1, 3, 0, 1, ?, 1, ?)`,
  QRUN, Q, q1.id, JSON.stringify([oldIds['extract-v9'][0]]), JSON.stringify([...oldIds['extract-v9'], survivors.v10]))
ins(`insert into extractions (document_id, project_id, status, queued_at, started_at, ended_at, created) values (?, ?, 'done', ?, ?, ?, 2)`, q2.id, Q, at(), at(), at())
const OLD_EXPECT = oldTargets.length // 7
const OLD_SHA = createHash('sha256').update([...oldTargets].sort().join('\n')).digest('hex')
db.close()

// --- Helpers ----------------------------------------------------------------------------------------------------------------
const run = (dbFile, ...a) => {
  const r = spawnSync(process.execPath, [tool, '--db', dbFile, ...a], { encoding: 'utf8' })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}
const peek = (f, fn) => { const d = new DatabaseSync(f, { readOnly: true, timeout: 5000 }); try { return fn(d) } finally { d.close() } }
const tables = f => peek(f, d => d.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`).all().map(r => r.name))
// Every row of every table, keyed by table (rowid order).
const dump = f => peek(f, d => Object.fromEntries(tables(f).map(t => [t, d.prepare(`select * from "${t}" order by rowid`).all().map(r => JSON.stringify(r))])))
const copy = name => {
  const to = join(dir, `${name.replace(/[^\w.-]+/g, "_")}.db`)
  const src = new DatabaseSync(file, { timeout: 5000 })
  src.exec(`vacuum into '${to}'`) // the backup API's equivalent: commits still in -wal included
  src.close()
  return to
}
const REASON = 'Old candidates deleted at the owner’s request (Owner asked; run by infra)'
const apply = ['--apply', '--actor', U, '--reason', REASON]
// Independent orphan scan: every column of every table but the history ones, for every deleted id, by LIKE.
function orphans(f, ids) {
  return peek(f, d => tables(f).filter(t => !['audit_events', 'admin_audit', 'model_calls'].includes(t)).flatMap(t =>
    d.prepare(`pragma table_info("${t}")`).all().flatMap(c => ids.filter(id => d.prepare(`select count(*) n from "${t}" where cast("${c.name}" as text) like ?`).get(`%${id}%`).n > 0).map(id => `${t}.${c.name}:${id}`))))
}
let passed = 0
const ok = msg => { passed++; console.log(`ok  ${msg}`) }

// --- 1. Dry run ---------------------------------------------------------------------------------------------------------------
{
  const f = copy('dry')
  const before = dump(f)
  const r = run(f, '--project', P, '--expect', String(EXPECT))
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /DRY RUN/)
  assert.match(r.out, new RegExp(`\nfact_ids_sha256 ${SHA}\n`))
  assert.match(r.out, new RegExp(`Apply with: --expect ${EXPECT} --expect-sha256 ${SHA} --apply`))
  assert.match(r.out, new RegExp(`${EXPECT} rejected facts \\(expected ${EXPECT}\\)`))
  assert.match(r.out, new RegExp(`5  closed by review re-run ${RUN}`))
  assert.match(r.out, /2  rejected by a person/)
  assert.match(r.out, /1  rejected by the system/)
  assert.match(r.out, /delete 8 evidence, 7 critic_opinions, 0 fact_entities links, 8 facts/)
  assert.match(r.out, /update 1 review_rerun_docs rows/)
  assert.match(r.out, /model_calls\.input_refs\s+1 rows {2}kept \(history\)/)
  // id columns are scanned too (json_each has an id column of its own that once shadowed them).
  assert.match(r.out, /facts\.id\s+8 rows {2}row deleted/)
  assert.match(r.out, /evidence\.id\s+8 rows {2}row deleted/)
  assert.match(r.out, /critic_opinions\.id\s+7 rows {2}row deleted/)
  assert.match(r.out, /each must return 0/)
  assert.deepEqual(dump(f), before, 'a dry run writes nothing')
  ok('dry run: counts per table, the post-check queries, fact_ids_sha256, nothing written (exit 0)')
  const s = run(f, '--project', P, '--expect', String(EXPECT), '--expect-sha256', SHA, '--actor', 'system')
  assert.equal(s.code, 0, s.out)
  assert.match(s.out, /fact_ids_sha256 [0-9a-f]{64} \(equals --expect-sha256\)/)
  assert.match(s.out, /Actor: system/)
  assert.deepEqual(dump(f), before, 'a dry run writes nothing')
  ok('dry run with --expect-sha256 and --actor system: hash confirmed, clean')
}

// --- 2. Refusals: nothing changes, exit 1 ----------------------------------------------------------------------------------------
function refused(name, prepare, a, pattern) {
  const f = copy(name)
  if (prepare) { const d = new DatabaseSync(f, { timeout: 5000 }); prepare(d); d.close() }
  const before = dump(f)
  const dry = run(f, ...a)
  assert.equal(dry.code, 1, dry.out)
  assert.match(dry.out, pattern)
  const r = run(f, ...a, ...apply)
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, pattern)
  assert.match(r.out, /REFUSED/)
  for (const o of [dry.out, r.out]) assert.doesNotMatch(o, /\n\s+at |Node\.js v/, 'a refusal is a message, not a crash')
  assert.deepEqual(dump(f), before, `${name}: nothing changed`)
  ok(`refused, nothing changed: ${name}`)
}
const base = ['--project', P, '--expect', String(EXPECT), '--expect-sha256', SHA]
refused('wrong expect', null, ['--project', P, '--expect', String(EXPECT - 1), '--expect-sha256', SHA], new RegExp(`found ${EXPECT} rejected facts in ${P}, expected exactly ${EXPECT - 1}`))
refused('the same count, another set (one reopened, one pending rejected after the dry run)', (d) => {
  d.prepare(`update facts set status = 'pending', decided_at = null, decided_by = null, rerun_closed = null where id = ?`).run(closed[0])
  d.prepare(`update facts set status = 'rejected', decided_at = ?, decided_by = ? where id = ?`).run(at(), U, fresh[3])
}, base, new RegExp(`fact_ids_sha256 [0-9a-f]{64}, expected ${SHA}`))
refused('--expect 0', null, ['--project', P, '--expect', '0'], /--expect 0: nothing to purge/)
refused('unknown project', null, ['--project', 'prj_ffffffffffffffff', '--expect', '1', '--expect-sha256', SHA], /no project prj_ffffffffffffffff/)
refused('conflict linking a rejected and a canon fact', d => d.prepare(`insert into conflicts (id, left_fact_id, right_fact_id, rule, origin, rationale, confidence, status, pair_hash, created_at, project_id) values ('cfl_9999999999999999', ?, ?, 'RELATIONSHIP_AFTER_END', 'rule', 'x', 1, 'false_positive', 'pair-x', ?, ?)`).run(r0, c1, at(), P),
  base, new RegExp(`conflicts\\.left_fact_id row cfl_9999999999999999 \\(status false_positive\\) names ${r0}`))
refused('a kept fact superseding a rejected one', d => d.prepare('update facts set supersedes_id = ? where id = ?').run(closed[0], fresh[0]), base, new RegExp(`facts\\.supersedes_id row ${fresh[0]} \\(status pending\\) names ${closed[0]}`))
refused('a critic opinion on a pending candidate citing a rejected one', d => d.prepare(`update critic_opinions set duplicate_of = ? where fact_id = ?`).run(r1, fresh[2]), base, new RegExp(`critic_opinions\\.duplicate_of row crit_\\w+ names ${r1}`))
refused('a task path through a rejected fact', d => d.prepare(`update tasks set path = ? where project_id = ?`).run(JSON.stringify([c2, auto]), P), base, new RegExp(`tasks\\.path row tsk_\\w+ \\(status open\\) names ${auto}`))
refused('a rejected fact that was canon', d => d.prepare('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)').run('aud_9999999999999999', 'candidate.accepted', 'fact', closed[1], U, '{}', at(), P), base, new RegExp(`${closed[1]} was canon: audit aud_9999999999999999 candidate.accepted`))
refused('a rejected fact with a change origin', d => d.prepare(`update facts set origin = ? where id = ?`).run(`change:${ch}`, closed[2]), base, new RegExp(`${closed[2]} has origin change:`))
refused('a re-run still running', d => d.prepare(`update review_reruns set status = 'running' where id = ?`).run(RUN), base, /a review re-run is running in this project/)
refused('an unknown schema version', d => d.exec(`pragma user_version = ${SCHEMA_VERSION + 1}`), base, new RegExp(`schema version ${SCHEMA_VERSION + 1}; this tool knows 16, 17`))
{
  const r = run(copy('no actor'), ...base, '--apply')
  assert.equal(r.code, 2, r.out)
  assert.match(r.out, /--apply needs --actor and --reason/)
  ok('--apply without --actor/--reason: usage error (exit 2)')
  const f = copy('usage')
  const before = dump(f)
  for (const [a, pattern] of [
    [['--project', P, '--expect', String(EXPECT), ...apply], /--apply needs --expect-sha256/],
    [[...base, '--apply', '--actor', 'umur (owner request, run by infra)', '--reason', REASON], /--actor must be a user id \(usr_ and 16 hex\) or system/],
    [['--project', P, '--expect', String(EXPECT), '--expect-sha256', 'abc'], /--expect-sha256 must be the 64-hex/],
  ]) {
    const r = run(f, ...a)
    assert.equal(r.code, 2, r.out)
    assert.match(r.out, pattern)
  }
  assert.deepEqual(dump(f), before)
  for (const a of [[...base, '--actor', 'usr_ffffffffffffffff'], [...base, '--apply', '--reason', REASON, '--actor', 'usr_ffffffffffffffff']]) {
    const r = run(f, ...a)
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /REFUSED \(nothing changed\): --actor usr_ffffffffffffffff is no user in this database/)
  }
  assert.deepEqual(dump(f), before)
  ok('refused, nothing changed: an --actor id that is no user (dry run and apply)')
  ok('usage errors (exit 2, nothing written): --apply without --expect-sha256, a free-text --actor, a malformed hash')
}

// A writer holds the lock for `ms`, running `sql` (with ? = r0, c1, P unless `params` says otherwise) before it commits; resolves once it holds the lock.
async function holdLock(f, ms, sql = '', params = [r0, c1, P]) {
  const holder = killOnExit(spawn(process.execPath, ['-e', `const d = new (require('node:sqlite').DatabaseSync)(${JSON.stringify(f)}, { timeout: 5000 }); d.exec('begin immediate');
    ${sql ? `d.prepare(${JSON.stringify(sql)}).run(...${JSON.stringify(params)});` : ''} console.log('locked'); setTimeout(() => { d.exec('commit'); d.close() }, ${ms})`], { stdio: ['ignore', 'pipe', 'inherit'] }))
  const done = new Promise(r => holder.on('close', r))
  await new Promise(r => holder.stdout.once('data', r))
  return { done } // not the promise itself: an async function would wait for it
}
const runAsync = (f, a) => new Promise((res) => {
  const c = killOnExit(spawn(process.execPath, [tool, '--db', f, ...a], { stdio: ['ignore', 'pipe', 'pipe'] }))
  let out = ''
  c.stdout.on('data', (b) => { out += b }); c.stderr.on('data', (b) => { out += b })
  c.on('close', code => res({ code, out }))
})

// --- 3a. Another writer holds the lock past busy_timeout: a refusal, not a stack trace; nothing written.
{
  const f = copy('busy')
  const before = dump(f)
  const { done } = await holdLock(f, 7000)
  const r = await runAsync(f, [...base, ...apply])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /REFUSED \(nothing changed\): could not take the write lock within 5 s/)
  assert.doesNotMatch(r.out, /\n\s+at |Node\.js v/, 'a refusal is a message, not a crash')
  await done
  assert.deepEqual(dump(f), before, 'busy: nothing changed')
  ok('a write lock not had within 5 s: REFUSED, nothing changed')
}

// --- 3. A blocking row committed after the read, while the apply waits for the lock: its post-check inside the transaction refuses.
{
  const f = copy('race')
  const before = dump(f)
  await holdLock(f, 1500, `insert into conflicts (id, left_fact_id, right_fact_id, rule, origin, rationale, confidence, status, pair_hash, created_at, project_id) values ('cfl_8888888888888888', ?, ?, 'ATTRIBUTE_MISMATCH', 'rule', 'x', 1, 'open', 'pair-race', '2026-12-04T10:00:00.000Z', ?)`)
  const r = await runAsync(f, [...base, ...apply])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, new RegExp(`REFUSED \\(rolled back after \\d+ ms, nothing changed\\): post-check inside the transaction: 1 row\\(s\\) still name a deleted id:\\n {2}- conflicts\\.left_fact_id row cfl_8888888888888888 \\(status open\\) names ${r0}`))
  const after = dump(f)
  assert.equal(after.conflicts.length, before.conflicts.length + 1, 'only the other writer\'s row is new')
  assert.deepEqual({ ...after, conflicts: before.conflicts }, before, 'the purge rolled back: nothing else changed')
  ok('a blocking row that lands after the read is caught by the post-check inside the transaction (rolled back)')
}

// --- 3b. The set swapped after the read, while the apply waits for the lock (same count): the hash under the lock refuses.
{
  const f = copy('swap under the lock')
  const before = dump(f)
  await holdLock(f, 1500, `update facts set status = case when id = ?1 then 'pending' else 'rejected' end where id = ?1 or (id = '${fresh[3]}' and project_id = ?3 and ?2 is not null)`)
  const r = await runAsync(f, [...base, ...apply])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, new RegExp(`REFUSED \\(rolled back after \\d+ ms, nothing changed\\): 1 problem\\(s\\):\\n {2}- the rejected facts are not the set the dry run listed: fact_ids_sha256 [0-9a-f]{64}, expected ${SHA}`))
  const after = dump(f)
  assert.notDeepEqual(after.facts, before.facts, 'the other writer swapped the set')
  assert.deepEqual({ ...after, facts: before.facts }, before, 'the purge rolled back: nothing else changed')
  assert.equal(peek(f, d => d.prepare(`select status from facts where id = ?`).get(fresh[3]).status), 'rejected', 'the newly rejected candidate was not deleted')
  ok('a set swapped (same count) while the apply waits for the lock: the hash under the lock refuses, rolled back')
}

// --- 4. Apply ---------------------------------------------------------------------------------------------------------------------
{
  const f = copy('apply')
  const before = dump(f)
  const ids = peek(f, d => {
    const j = JSON.stringify(targets)
    return [...targets, ...d.prepare('select id from evidence where fact_id in (select value from json_each(?))').all(j).map(r => r.id),
      ...d.prepare('select id from critic_opinions where fact_id in (select value from json_each(?))').all(j).map(r => r.id)]
  })
  assert.equal(ids.length, 8 + 8 + 7)
  assert.ok(orphans(f, ids).length > 0, 'the scan sees the references before')
  // Another connection holds the write lock for 1.5 s: the apply waits (busy_timeout 5000) instead of failing.
  await holdLock(f, 1500)
  const t0 = Date.now()
  const r = await runAsync(f, [...base, ...apply])
  assert.equal(r.code, 0, r.out)
  assert.ok(Date.now() - t0 >= 1000, 'it waited for the other writer')
  assert.match(r.out, /Committed \(write lock held \d+ ms\): deleted 8 facts, 8 evidence, 7 critic_opinions, 0 fact_entities links; 2 review_rerun_docs column\(s\) cleaned/)
  assert.match(r.out, /Post-check after commit: 0 rows/)
  assert.match(r.out, /OK: no orphans; pending and every kept fact byte-identical/)
  const after = dump(f)

  // Exactly what was meant to go, went; every other row of every table is byte-identical.
  const gone = { facts: targets, evidence: ids.filter(i => i.startsWith('ev_')), critic_opinions: ids.filter(i => i.startsWith('crit_')) }
  for (const t of Object.keys(before)) {
    const drop = gone[t] ? new Set(gone[t]) : null
    let want = drop ? before[t].filter(row => !drop.has(JSON.parse(row).id)) : before[t]
    if (t === 'review_rerun_docs') want = want.map((row) => {
      const o = JSON.parse(row)
      for (const c of ['created_ids', 'conflict_fact_ids']) o[c] = JSON.stringify(JSON.parse(o[c]).filter(i => !targets.includes(i)))
      return JSON.stringify(o)
    })
    if (t === 'audit_events') {
      assert.deepEqual(after[t].slice(0, -1), before[t], 'audit_events: every earlier row unchanged')
      const ev = JSON.parse(after[t].at(-1))
      assert.equal(ev.event_type, 'candidates.purged')
      assert.equal(ev.target_type, 'project')
      assert.equal(ev.target_id, P)
      assert.equal(ev.project_id, P)
      assert.equal(ev.actor, U, 'the actor is a user id the audit trail can name')
      assert.deepEqual(JSON.parse(ev.detail), { count: 8, rerun_id: RUN, reason: REASON, fact_ids_sha256: SHA })
      continue
    }
    assert.deepEqual(after[t], want, `${t}: only the purged rows changed`)
  }
  assert.deepEqual(JSON.parse(JSON.parse(after.review_rerun_docs[1]).created_ids), fresh, 'created_ids keeps the fresh pending ones')
  assert.deepEqual(JSON.parse(JSON.parse(after.review_rerun_docs[1]).conflict_fact_ids), [fresh[1]], 'conflict_fact_ids keeps the pending one')
  assert.equal(peek(f, d => d.prepare(`select count(*) n from facts where project_id = ? and status = 'rejected'`).get(P).n), 0)
  assert.equal(peek(f, d => d.prepare(`select count(*) n from facts where project_id = ? and status = 'rejected'`).get(OTHER).n), 1, 'the other project keeps its rejected candidate')
  assert.equal(peek(f, d => d.prepare(`select count(*) n from facts where project_id = ? and status = 'pending'`).get(P).n), fresh.length)
  assert.deepEqual(orphans(f, ids), [], 'no row outside the history tables names a deleted id')
  assert.equal(peek(f, d => d.prepare('pragma foreign_key_check').all().length), 0, 'foreign keys hold')
  assert.equal(peek(f, d => d.prepare('pragma integrity_check').get().integrity_check), 'ok')
  ok('apply: 8 facts, 8 evidence, 7 opinions deleted, re-run id lists cleaned, one candidates.purged event, every other row byte-identical, no orphans, waited for a writer')

  const again = run(f, ...base, ...apply)
  assert.equal(again.code, 1, again.out)
  assert.match(again.out, /found 0 rejected facts/)
  ok('a second apply finds 0 and refuses')
  assert.doesNotMatch(r.out, /\(a\)|\(b\)|\(c\)|\(d\)|old-pending|old pending/, 'the default target prints what c150 printed')
  ok('the default target (rejected) kept P\'s old pending candidates (model:extract-v7) and printed nothing of --target old-pending')
}

// --- 5. --target old-pending (c174) -----------------------------------------------------------------------------------------------
const OLD = ['--target', 'old-pending', '--project', Q]
const oldBase = [...OLD, '--expect', String(OLD_EXPECT), '--expect-sha256', OLD_SHA]
{
  const f = copy('old dry')
  const before = dump(f)
  const r = run(f, ...OLD, '--expect', String(OLD_EXPECT))
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, new RegExp(`Project ${Q} "Before": 7 old pending candidates \\(extract-v9 or earlier\\) \\(expected 7\\)`))
  // (b), highest version first
  assert.match(r.out, new RegExp(`\\(b\\) Targets per extractor version.*\n {6}3 {2}extract-v9\n {6}1 {2}extract-v9\\${OVR}\n {6}2 {2}extract-v4\n {6}1 {2}extract-v1\n`))
  assert.match(r.out, new RegExp(`\nfact_ids_sha256 ${OLD_SHA}\n`))
  // (a): status × origin, ids in an origin grouped, counts only
  for (const [st, o, n] of [['pending', 'model:extract-v9', 3], ['pending', `model:extract-v10\\${OVR}`, 1], ['pending', 'model:extract-v10', 2], ['pending', 'entity:<id>', 1],
    ['pending', 'research:<id>', 1], ['pending', 'continuity:<id>', 1], ['pending', 'agent:mcp', 1], ['pending', 'human', 1], ['canon', 'model:extract-v9', 2], ['rejected', 'model:extract-v9', 1]])
    assert.match(r.out, new RegExp(`\n {2}${st} +${o} +${n}\n`), `${st} ${o}`)
  assert.doesNotMatch(r.out, /walks|at the mill|harbour|sister/, 'no statement in the output')
  // (c) and the re-run line; (d) nothing running
  assert.match(r.out, /\(c\) Pending candidates kept after the purge, per origin: 8\n/)
  assert.match(r.out, /\n {6}2 {2}model:extract-v10\n/)
  assert.match(r.out, /A review re-run would close these 8 pending candidates as rejected\./)
  assert.match(r.out, /\(d\) Running in this project.*\n {2}nothing/)
  assert.match(r.out, /delete 7 evidence, 3 critic_opinions, 0 fact_entities links, 7 facts/)
  assert.match(r.out, /update 1 review_rerun_docs rows/)
  assert.match(r.out, new RegExp(`Apply with: --target old-pending --expect 7 --expect-sha256 ${OLD_SHA} --apply`))
  assert.deepEqual(dump(f), before, 'a dry run writes nothing')
  ok('old-pending dry run: (a) status × origin, (b) per version, (c) kept pending with the re-run line, (d), hash; nothing written')
  const first = run(f, ...OLD)
  assert.equal(first.code, 0, first.out)
  assert.match(first.out, /: 7 old pending candidates \(extract-v9 or earlier\) \(no --expect given\)\n/)
  assert.match(first.out, new RegExp(`Dry run clean \\(no --expect given\\): 7 old pending candidates \\(extract-v9 or earlier\\) found\\. Confirm with --expect 7; apply with: --target old-pending --expect 7 --expect-sha256 ${OLD_SHA} --apply`))
  for (const a of [['--project', Q], [...OLD, '--expect-sha256', OLD_SHA, '--apply', '--actor', 'system', '--reason', REASON]]) assert.equal(run(f, ...a).code, 2, 'without --expect: the default target and an apply are usage errors')
  assert.deepEqual(dump(f), before, 'a dry run writes nothing')
  ok('old-pending: the first dry run may leave --expect out (prints the count to confirm); the default target and --apply still need it')
}
refused('old-pending: wrong expect', null, [...OLD, '--expect', '6', '--expect-sha256', OLD_SHA], new RegExp(`found 7 old pending candidates \\(extract-v9 or earlier\\) in ${Q}, expected exactly 6`))
refused('old-pending: the same count, another set (a target accepted, a new extract-v9 candidate)', (d) => {
  d.prepare(`update facts set status = 'canon', decided_at = ?, decided_by = ? where id = ?`).run(at(), U, oldIds['extract-v1'][0])
  d.prepare(`update facts set origin = 'model:extract-v9' where id = ?`).run(survivors.v10b)
}, oldBase, new RegExp(`the old pending candidates \\(extract-v9 or earlier\\) are not the set the dry run listed: fact_ids_sha256 [0-9a-f]{64}, expected ${OLD_SHA}`))
refused('old-pending: an unparseable model:extract origin', d => d.prepare(`update facts set origin = 'model:extract-v9+oXYZ' where id = ?`).run(survivors.v10o),
  oldBase, /1 pending candidate\(s\) have origin model:extract-v9\+oXYZ, a model: origin this tool can't parse/)
refused('old-pending: a model: origin of another purpose', d => d.prepare(`update facts set origin = 'model:critic-v4' where id = ?`).run(survivors.v10),
  oldBase, /1 pending candidate\(s\) have origin model:critic-v4, a model: origin this tool can't parse/)
refused('old-pending: an extraction running', d => d.prepare(`update extractions set status = 'reading', ended_at = null where document_id = ?`).run(q2.id),
  oldBase, new RegExp(`an extraction is reading in this project \\(document ${q2.id}\\)`))
refused('old-pending: an extraction queued', d => d.prepare(`insert into extractions (document_id, project_id, status, queued_at) values (?, ?, 'queued', ?)`).run(q1.id, Q, at()),
  oldBase, new RegExp(`extraction of ${q1.id}: queued[\\s\\S]*an extraction is queued in this project`))
refused('old-pending: a review re-run running', d => d.prepare(`update review_reruns set status = 'running' where id = ?`).run(QRUN),
  oldBase, new RegExp(`review re-run ${QRUN} running[\\s\\S]*a review re-run is running in this project \\(${QRUN}\\)`))
refused('old-pending: a critic opinion of a kept candidate naming a target', d => d.prepare(`update critic_opinions set duplicate_of = ? where fact_id = ?`).run(oldIds['extract-v4'][0], survivors.v10),
  oldBase, new RegExp(`critic_opinions\\.duplicate_of row crit_\\w+ names ${oldIds['extract-v4'][0]}`))
refused('old-pending: a continuity answer citing a target', d => d.prepare(`insert into messages (id, conversation_id, role, author_id, mode, text, parts, created_at, project_id) values ('msg_9999999999999999', 'cnv_0000000000000001', 'assistant', ?, 'canon', 'x', ?, ?, ?)`)
  .run(U, JSON.stringify([{ type: 'continuity', candidate_ids: [oldIds['extract-v9'][1]] }]), at(), Q), oldBase, new RegExp(`messages\\.parts row msg_9999999999999999 names ${oldIds['extract-v9'][1]}`))

// An extraction queued while the apply waits for the lock (after its read): refused under the lock, rolled back.
{
  const f = copy('old: extraction under the lock')
  const before = dump(f)
  await holdLock(f, 1500, `insert into extractions (document_id, project_id, status, queued_at) values (?, ?, 'queued', '2026-12-06T10:00:00.000Z')`, [q1.id, Q])
  const r = await runAsync(f, [...oldBase, ...apply])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, new RegExp(`REFUSED \\(rolled back after \\d+ ms, nothing changed\\): 1 problem\\(s\\):\\n {2}- an extraction is queued in this project \\(document ${q1.id}\\)`))
  const after = dump(f)
  assert.equal(after.extractions.length, before.extractions.length + 1)
  assert.deepEqual({ ...after, extractions: before.extractions }, before, 'the purge rolled back: nothing else changed')
  ok('old-pending: an extraction queued while the apply waits for the lock is refused under the lock (rolled back)')
}
// An old candidate stored while the apply waits for the lock: the set under the lock is read again, its hash refuses.
{
  const f = copy('old: candidate under the lock')
  const before = dump(f)
  await holdLock(f, 1500, `update facts set origin = 'model:extract-v8' where id = ?`, [survivors.v10b])
  const r = await runAsync(f, [...oldBase, ...apply])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /REFUSED \(rolled back after \d+ ms, nothing changed\): 2 problem\(s\):\n {2}- found 8 old pending candidates/)
  assert.match(r.out, new RegExp(`are not the set the dry run listed: fact_ids_sha256 [0-9a-f]{64}, expected ${OLD_SHA}`))
  const after = dump(f)
  assert.deepEqual({ ...after, facts: before.facts }, before, 'the purge rolled back: nothing else changed')
  ok('old-pending: a candidate that becomes a target while the apply waits for the lock: the set read under the lock refuses')
}

// Apply: only the targets go; canon, the rejection, every survivor, the other projects and history stay byte-identical.
{
  const f = copy('old apply')
  const before = dump(f)
  const ids = peek(f, d => {
    const j = JSON.stringify(oldTargets)
    return [...oldTargets, ...d.prepare('select id from evidence where fact_id in (select value from json_each(?))').all(j).map(r => r.id),
      ...d.prepare('select id from critic_opinions where fact_id in (select value from json_each(?))').all(j).map(r => r.id)]
  })
  assert.equal(ids.length, 7 + 7 + 3)
  const r = run(f, ...oldBase, '--apply', '--actor', 'system', '--reason', REASON, '--settle', '0')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /Committed \(write lock held \d+ ms\): deleted 7 facts, 7 evidence, 3 critic_opinions, 0 fact_entities links; 2 review_rerun_docs column\(s\) cleaned/)
  assert.match(r.out, /pending kept before +8 facts/)
  assert.match(r.out, /OK: no orphans; pending and every kept fact byte-identical/)
  const after = dump(f)
  const gone = { facts: oldTargets, evidence: ids.filter(i => i.startsWith('ev_')), critic_opinions: ids.filter(i => i.startsWith('crit_')) }
  for (const t of Object.keys(before)) {
    const drop = gone[t] ? new Set(gone[t]) : null
    let want = drop ? before[t].filter(row => !drop.has(JSON.parse(row).id)) : before[t]
    if (t === 'review_rerun_docs') want = want.map((row) => {
      const o = JSON.parse(row)
      for (const c of ['created_ids', 'conflict_fact_ids']) o[c] = JSON.stringify(JSON.parse(o[c]).filter(i => !oldTargets.includes(i)))
      return JSON.stringify(o)
    })
    if (t === 'audit_events') {
      assert.deepEqual(after[t].slice(0, -1), before[t], 'audit_events: every earlier row unchanged')
      const ev = JSON.parse(after[t].at(-1))
      assert.equal(ev.event_type, 'candidates.purged')
      assert.equal(ev.target_id, Q)
      assert.equal(ev.actor, 'system')
      const detail = JSON.parse(ev.detail)
      assert.deepEqual(Object.keys(detail), ['count', 'target', 'versions', 'rerun_id', 'reason', 'fact_ids_sha256'])
      assert.deepEqual(detail, { count: 7, target: 'old-pending', versions: { 'extract-v9': 3, [`extract-v9${OVR}`]: 1, 'extract-v4': 2, 'extract-v1': 1 }, rerun_id: null, reason: REASON, fact_ids_sha256: OLD_SHA })
      continue
    }
    assert.deepEqual(after[t], want, `${t}: only the purged rows changed`)
  }
  const docQ1 = JSON.parse(after.review_rerun_docs.find(row => JSON.parse(row).run_id === QRUN))
  assert.deepEqual(JSON.parse(docQ1.created_ids), [survivors.v10], 'created_ids keeps the extract-v10 candidate')
  assert.deepEqual(JSON.parse(docQ1.conflict_fact_ids), [])
  const left = peek(f, d => d.prepare(`select id, status, origin from facts where project_id = ? order by rowid`).all(Q).map(x => ({ ...x })))
  assert.deepEqual(left.map(x => x.id), [...qCanon, qRejected, ...Object.values(survivors)])
  assert.equal(left.filter(x => x.status === 'rejected').length, 1, 'nothing was marked rejected')
  assert.deepEqual(orphans(f, ids), [], 'no row outside the history tables names a deleted id')
  assert.equal(peek(f, d => d.prepare('pragma integrity_check').get().integrity_check), 'ok')
  ok('old-pending apply: 7 targets (v9, v9+o, v4, v1) with 7 evidence, 3 opinions deleted; v10, v10+o, agent, human, entity, research, continuity, canon and the rejection byte-identical; one event with target and versions; no orphans')
  const again = run(f, ...oldBase, '--apply', '--actor', 'system', '--reason', REASON, '--settle', '0')
  assert.equal(again.code, 1, again.out)
  assert.match(again.out, /found 0 old pending candidates/)
  ok('old-pending: a second apply finds 0 and refuses')
}
// --- 6. c174 review: another project's rows, JSON escapes, requests in flight, --settle and --sweep ----------------------------------
const target = oldTargets[0]
const settle0 = ['--apply', '--actor', 'system', '--reason', REASON, '--settle', '0']
// A target's evidence and critic opinion filed under another project, and that project's re-run lists naming it: refused, untouched.
refused('old-pending: rows of another project naming a target (evidence, critic opinion, re-run id lists)', (d) => {
  d.prepare('update evidence set project_id = ? where fact_id = ?').run(P, target)
  d.prepare('update critic_opinions set project_id = ? where fact_id = ?').run(P, target)
  d.prepare('update review_rerun_docs set created_ids = ?, conflict_fact_ids = ? where run_id = ? and document_id = ?').run(JSON.stringify([target]), JSON.stringify([target]), RUN, d1.id)
}, oldBase, new RegExp(`evidence ev_\\w+ of another project \\(${P}\\) names ${target}[\\s\\S]*critic_opinions crit_\\w+ of another project \\(${P}\\) names ${target}[\\s\\S]*review_rerun_docs\\.created_ids row rowid \\d+ \\(status done\\) names ${target}`))
refused('the default target: a rejected fact\'s evidence filed under another project', d => d.prepare('update evidence set project_id = ? where fact_id = ?').run(OTHER, r0),
  base, new RegExp(`evidence ev_\\w+ of another project \\(${OTHER}\\) names ${r0}`))
// An id written with JSON escapes (valid JSON, decodes to the id) has no raw match: still found.
refused('old-pending: a message citing a target with a JSON-escaped id', d => d.prepare(`insert into messages (id, conversation_id, role, author_id, mode, text, parts, created_at, project_id) values ('msg_7777777777777777', 'cnv_0000000000000001', 'assistant', ?, 'canon', 'x', ?, ?, ?)`)
  .run(U, JSON.stringify([{ type: 'canon', fact_ids: [target] }]).replace(target, `\\u0066${target.slice(1)}`), at(), Q), oldBase, new RegExp(`messages\\.parts row msg_7777777777777777 names ${target}`))
refused('the default target: a JSON-escaped id nested in a JSON string', d => d.prepare('update tasks set path = ? where project_id = ?').run(JSON.stringify([JSON.stringify([c2, r0]).replace(r0, `fact\\u005f${r0.slice(5)}`)]), P),
  base, new RegExp(`tasks\\.path row tsk_\\w+ \\(status open\\) names ${r0}`))

// --settle: an orphan opinion written after the commit (an older app's critic coming back from the AI) is seen; exit 3. --sweep
// deletes exactly it, audited; a second sweep has nothing to do.
{
  const f = copy('old settle')
  const child = killOnExit(spawn(process.execPath, [tool, '--db', f, ...oldBase, '--apply', '--actor', 'system', '--reason', REASON, '--settle', '3'], { stdio: ['ignore', 'pipe', 'pipe'] }))
  let out = ''
  const settling = new Promise(res => child.stdout.on('data', (b) => { out += b; if (out.includes('Settling 3 s')) res() }))
  child.stderr.on('data', (b) => { out += b })
  const exit = new Promise(res => child.on('close', res))
  await settling
  const w = new DatabaseSync(f, { timeout: 5000 })
  w.prepare(`insert into critic_opinions (id, fact_id, verdict, reason, duplicate_of, explanation, suggestion, seen, canon_seen, model_id, prompt_version, created_at, project_id)
    values ('crit_6666666666666666', ?, 'keep', 'supported', null, 'Reads as stated.', null, 'x', '', 'muse-spark-1.3', 'critic-v4', ?, ?)`).run(target, at(), Q)
  w.close()
  assert.equal(await exit, 3, out)
  assert.match(out, new RegExp(`ORPHANS after 3 s: 1 row\\(s\\) written after the commit name a deleted id[\\s\\S]*critic_opinions\\.fact_id row crit_6666666666666666 names ${target}`))
  assert.match(out, /--sweep --expect <rows> --apply/)
  ok('old-pending --settle: an opinion written after the commit is found after the wait; exit 3')
  const before = dump(f)
  const dry = run(f, ...OLD, '--sweep')
  assert.equal(dry.code, 0, dry.out)
  assert.match(dry.out, new RegExp(`deleted 7 candidates; rebuilt from the audit trail: 7, fact_ids_sha256 ${OLD_SHA} \\(equals the purge's\\)`))
  assert.match(dry.out, /1 critic_opinions, 0 evidence\n {2}critic_opinions crit_6666666666666666 names/)
  assert.match(dry.out, /Apply with: --target old-pending --project prj_9999999999999999 --sweep --expect 1 --apply/)
  assert.deepEqual(dump(f), before, 'a sweep dry run writes nothing')
  assert.equal(run(f, ...OLD, '--sweep', '--expect', '2', '--apply', '--actor', 'system', '--reason', REASON).code, 1, 'a wrong --expect is refused')
  assert.equal(run(f, ...OLD, '--sweep', '--apply', '--actor', 'system', '--reason', REASON).code, 2, 'a sweep apply needs --expect')
  assert.deepEqual(dump(f), before)
  const sw = run(f, ...OLD, '--sweep', '--expect', '1', '--apply', '--actor', 'system', '--reason', REASON)
  assert.equal(sw.code, 0, sw.out)
  assert.match(sw.out, /Committed \(write lock held \d+ ms\): deleted 1 critic_opinions, 0 evidence; audit aud_\w+ candidates\.purge_swept/)
  const after = dump(f)
  assert.deepEqual(after.critic_opinions, before.critic_opinions.filter(r => JSON.parse(r).id !== 'crit_6666666666666666'))
  assert.deepEqual(after.audit_events.slice(0, -1), before.audit_events)
  const ev = JSON.parse(after.audit_events.at(-1))
  assert.equal(ev.event_type, 'candidates.purge_swept')
  assert.deepEqual({ ...JSON.parse(ev.detail), purge_audit_id: 'x' }, { purge_audit_id: 'x', opinions: 1, evidence: 0, fact_ids_sha256: OLD_SHA, reason: REASON })
  for (const t of Object.keys(before)) if (!['critic_opinions', 'audit_events'].includes(t)) assert.deepEqual(after[t], before[t], `${t}: untouched by the sweep`)
  assert.deepEqual(orphans(f, oldTargets), [])
  const again = run(f, ...OLD, '--sweep')
  assert.equal(again.code, 0, again.out)
  assert.match(again.out, /Nothing to sweep\./)
  ok('old-pending --sweep: rebuilds the purge\'s set from the audit trail (hash equal), deletes exactly the orphan opinion, audited candidates.purge_swept; then nothing to sweep')
}
{
  const f = copy('old settle clean')
  const r = run(f, ...oldBase, '--apply', '--actor', 'system', '--reason', REASON, '--settle', '1')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /Settle re-scan after 1 s: 0 rows outside audit_events, admin_audit, model_calls name a deleted id\. Done\./)
  assert.match(r.out, /AI calls recorded in this project in the last 10 minutes: none/)
  const sw = run(f, ...OLD, '--sweep')
  assert.equal(sw.code, 0, sw.out)
  assert.match(sw.out, /Nothing to sweep\./)
  for (const a of [['--project', P, '--expect', '8', '--settle', '1'], ['--project', P, '--sweep']]) assert.equal(run(f, ...a).code, 2, '--settle and --sweep are old-pending only')
  ok('old-pending --settle with nothing written after the commit: exit 0; --settle and --sweep refused without --target old-pending')
}

// The app (c174): an on-demand critic reading and a foreground extraction that read a target before the purge and wait for the AI.
// The real critic.ts and importer.ts in this process, on a copy of their own (a second db.ts instance opens ./.data there).
{
  const app = join(dir, 'inflight')
  mkdirSync(app)
  mkdirSync(join(app, '.data'))
  renameSync(copy('inflight'), join(app, '.data/storybible.db'))
  const f = join(app, '.data/storybible.db')
  process.chdir(app)
  const fresh = p => import(`${pathToFileURL(join(root, p)).href}?inflight`)
  Object.assign(globalThis, await fresh('server/utils/db.ts'), await fresh('server/utils/review.ts'), await fresh('shared/utils/review.ts'), await fresh('server/utils/timelines.ts'),
    await fresh('shared/utils/story-time.ts'), await fresh('server/utils/quote.ts'), await fresh('server/utils/fact-entities.ts'), await fresh('server/utils/published.ts'), {
      pid: () => Q, useRuntimeConfig: () => ({ criticEffort: 'low' }), effortFor: () => '', keptNameOf: () => s => s?.toLowerCase() ?? '', identityOf: () => [],
      criticModelId: () => 'fixture', promptVersion: () => 'critic-v4', syncEntities: () => {}, listEntities: () => [], namesOf: () => [], normName: s => s.toLowerCase(),
      nameLike: () => true, roleOfDocument: () => 'canon', knownNames: () => [], modelInfo: () => ({ id: 'fixture', mode: 'live' }), audit: () => {},
      retryCalendarSuggestion: async () => {}, plainOf: e => e.message, referenceRefusal: t => new Error(t),
    })
  const hold = () => { let release; const held = new Promise((r) => { release = r }); return { held, release } }
  const critic = hold(), extraction = hold()
  let asked = false, read = false
  globalThis.critiqueCandidates = () => { asked = true; return critic.held }
  globalThis.extractCandidates = () => { read = true; return extraction.held }
  const { runCritic } = await fresh('server/utils/critic.ts')
  const { extractInto } = await fresh('server/utils/importer.ts')
  globalThis.runCritic = async () => null // the extraction's own critic step: not under test here
  const criticJob = runCritic([target])
  const doc = peek(f, d => ({ ...d.prepare('select id, filename, title, content from documents where id = ?').get(q1.id) }))
  const passages = peek(f, d => d.prepare('select id, text from passages where document_id = ? order by ordinal').all(q1.id).map(r => ({ ...r })))
  const extractJob = extractInto(doc, passages)
  for (let i = 0; i < 200 && !(asked && read); i++) await new Promise(r => setTimeout(r, 10))
  assert.ok(asked && read, 'both requests are waiting for the AI')
  const r = run(f, ...oldBase, ...settle0)
  assert.equal(r.code, 0, `the purge can't see them (the known window): ${r.out}`)
  critic.release([{ fact_id: target, verdict: 'keep', reason: 'supported', explanation: 'Reads as stated.', duplicate_of: null, suggestion: null }])
  const report = await criticJob
  assert.equal(report.opinions, 0, 'no opinion stored for a candidate that is gone')
  ok('app: a critic reading that comes back after the purge stores no opinion (0 orphan opinions)')
  // The extraction comes back with the deleted target's own wording: it is stored as a new pending candidate (kept by the purge),
  // with its own evidence; nothing names a deleted id.
  // (the extract-v1 target at passage 9: no kept fact shares its words or its structure)
  const quote = passages[9].text.slice(0, 30)
  extraction.release({ candidates: [{ kind: 'event', subject: 'Subject9', predicate: 'located_at', object: 'Place9', statement: 'Subject9 is at the mill.', quote, subject_type: 'character', object_type: 'location', confidence: 0.9 }], document_kind: null, prompt_version: 'extract-v10' })
  const x = await extractJob
  assert.equal(x.created, 1, JSON.stringify(x))
  const made = peek(f, d => d.prepare(`select f.origin, f.status, e.verified from facts f join evidence e on e.fact_id = f.id where f.id = ?`).get(x.created_ids[0]))
  assert.deepEqual({ ...made }, { origin: 'model:extract-v10', status: 'pending', verified: 1 })
  assert.deepEqual(orphans(f, oldTargets), [])
  assert.equal(peek(f, d => d.prepare('select count(*) n from critic_opinions o where not exists (select 1 from facts x where x.id = o.fact_id)').get().n), 0)
  ok('app: a foreground extraction that comes back after the purge only adds a new extract-v10 pending candidate (its identity set read under its own lock); no orphans')
  process.chdir(dir)
}

{
  const r = run(copy('bad target'), '--target', 'pending', '--project', Q, '--expect', '1')
  assert.equal(r.code, 2, r.out)
  assert.match(r.out, /--target is rejected \(the default\) or old-pending/)
  ok('an unknown --target: usage error (exit 2)')
}

console.log(`purge-rejected-check: ${passed} passed`)
