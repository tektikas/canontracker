// One-off operator tool: hard-delete a project's rejected candidates, with every row that depends on them, in one transaction,
// leaving one audit event instead. Not an app feature (no route, no MCP tool): decisions stay in the audit trail, and
// only an owner's explicit request, run by the operator after a fresh backup, justifies removing rejected candidates for good.
//
//   node scripts/ops/purge-rejected-candidates.mjs --db <path to storybible.db> --project <prj_…> --expect <n>
//   node scripts/ops/purge-rejected-candidates.mjs --db <path to storybible.db> --project <prj_…> --expect <n> --expect-sha256 <hex>
//        --apply --actor <usr_… | system> --reason "<who asked, who ran it, why>"
//
// Default is a dry run: read-only, prints what it would delete, change and keep, the checks, the post-check queries and
// fact_ids_sha256 (sha256 of the sorted target ids joined by "\n"); exit 1 if it would refuse. --apply needs that hash as
// --expect-sha256: the set itself is guarded, not only its size (a candidate reopened and another rejected after the dry run keep
// the count and change the hash: refused). --actor is what the audit trail can name: an existing user id (`usr_…`, e.g. the owner
// who asked) or `system`; the person and the reason go in --reason (stored in the event's detail).
// --apply does the same read without a lock, then one short `begin immediate` transaction (busy_timeout 5000, so it can run next
// to the live server: WAL; a lock not had within 5 s is a refusal): the target set, its hash, count and canon checks again, the
// deletes, the audit event, and the post-check (any hit rolls back); commit, printing how long the write lock was held; the
// post-check again after the commit on a fresh connection.
// Exit 0 done / clean dry run, 1 refused (nothing changed; also --expect 0: nothing to purge, no audit row), 2 usage.
//
// What it deletes: facts with status 'rejected' in the project (exactly --expect of them, else refused), their evidence rows,
// their critic opinions and their fact_entities links (c184; a stub page left with no fact stays, hidden like every stub). What it changes: review_rerun_docs.created_ids / conflict_fact_ids lose the deleted ids (the run's counts
// stay: they are what the run did). What it keeps: audit_events and admin_audit (append-only, never touched; old events naming a
// deleted candidate stay) and model_calls (the usage ledger and AI trace; the Agent activity outcome counts only rows that exist).
// One audit event `candidates.purged` (target: the project) records { count, rerun_id, reason, fact_ids_sha256 } (sha256 of the
// sorted ids joined by "\n"), never a statement.
// What it refuses (lists, changes nothing): a schema version it doesn't know; a running review re-run in the project; a count other
// than --expect; a set whose hash isn't --expect-sha256 (when given; always on --apply); an --actor that is no user; a rejected fact that is or was canon (origin sample | change:… | revert:… | translation, or an audit event that
// accepted / authored / reworded it); and any row it does not delete or clean that names a deleted id (fact, evidence or
// critic opinion) anywhere in any column of any table: a conflict, a change, a task, a fact's supersedes_id, a message, a
// continuity run, a research note, an eval run, a table it doesn't know… (the PM decides those).
//
// --target old-pending (c174; the default target is `rejected`, everything above, unchanged): instead of the rejected facts, the
// project's PENDING candidates made by the old extraction: status 'pending' and origin exactly `model:extract-v<N>` or
// `model:extract-v<N>+o<8 hex>` (a site admin's prompt override) with N ≤ 9. Nothing else: extract-v10 and later, agent:mcp,
// entity:…, human, research:…, continuity:…, sample… are kept. A pending fact with any other `model:` origin (a shape this tool
// can't parse) is a refusal line. Nothing is marked rejected: the targets are deleted like the rejected ones above (with their
// evidence, critic opinions, the re-run id lists cleaned, the same refusals, the same post-check, one transaction).
//   node scripts/ops/purge-rejected-candidates.mjs --target old-pending --db <file> --project <prj_…> [--expect <n>]
//        (the first dry run may leave --expect out: it prints the count and the hash to confirm with)
//   node scripts/ops/purge-rejected-candidates.mjs --target old-pending --db <file> --project <prj_…> --expect <n> --expect-sha256 <hex>
//        --apply --actor <usr_… | system> --reason "<who asked, who ran it, why>" [--settle <s>]
// The dry run (and the apply, before it writes) also prints: (a) the project's facts counted by status × origin (ids in an
// origin shown as <id>; counts only, never a statement); (b) the targets per extractor version; (c) the pending candidates kept,
// per origin, with "A review re-run would close these N pending candidates as rejected." (a re-run closes every pending
// candidate first); (d) extractions queued or running in the project (`extractions` status queued | reading | critic) and a
// running review re-run: either is a refusal (an extraction stores candidates and its critic writes opinions on them while it
// runs). Under the lock (`begin immediate`, so no other writer can commit until it ends) the target set is selected again with the
// same query, its hash must still equal --expect-sha256, its fact/evidence/opinion ids must equal the read's, and (d) is checked
// again; a candidate stored after that waits for the lock and lands after the commit, untouched. The audit event's detail is
// { count, target: 'old-pending', versions: { 'extract-v9': n, … }, rerun_id: null, reason, fact_ids_sha256 }.
//
// Both targets, since the c174 review: only the project's own rows are deleted or cleaned (evidence and critic opinions with the
// project's project_id, review_rerun_docs rows of the project and of one of its runs); a row of another project naming a target is
// a refusal. The reference scan reads JSON escapes too: outside the history tables every value holding a backslash is parsed and
// its strings searched decoded ("fact_…" is found).
//
// What no lock can see, and what is done about it (old-pending): a request that read a target before the purge's lock and is
// waiting for the AI writes nothing until its call returns. Two such requests exist:
// - an on-demand critic reading (runCritic: Review's Ask again, the critic step of a sync import or Re-extract): with the app from
//   c174 on it stores an opinion only if its candidate is still pending (critic.ts); an older app stores it, an orphan opinion.
//   So --apply waits --settle seconds after the commit (default 200: a chat completion times out after 180 s) and scans again;
//   a row naming a deleted id is printed and the exit is 3. `--sweep` (dry run, then --sweep --expect <rows> --apply --actor
//   --reason) deletes exactly the critic opinions and evidence naming ids of the latest old-pending purge's set (rebuilt from the
//   audit trail; it must hash to the purge's fact_ids_sha256) in one transaction, audited candidates.purge_swept. A critic run of
//   many batches started before the purge can write a later batch after the settle: run --sweep again later if so.
// - a foreground extraction (Re-extract, a sync upload, Save to story) that finishes after the commit: it stores new candidates
//   of the prompt it ran (extract-v10 on 1.0.15), which the purge keeps; it reads the identity set to compare with inside its
//   storing transaction from c174 on (importer.ts extractInto), so it sees the deletes. On an older app the set was read just
//   before that transaction: a candidate it would have skipped as a repeat of a deleted target is stored instead (a kept
//   pending candidate, like any new one), and a recording's evidence for a deleted repeat is refused by the evidence foreign key
//   (that extraction then fails, nothing stored). It can't change or reference a deleted candidate otherwise. (d) lists the AI
//   calls of the last 10 minutes in the project as a hint that such a request may be waiting.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

const KNOWN_SCHEMA = [16, 17] // server/utils/db.ts SCHEMA_VERSION this tool was written against (17 only drops retired columns; same tables)
// Never written, never cleaned: what happened stays (append-only trails and the model-call ledger).
const HISTORY = new Set(['audit_events', 'admin_audit', 'model_calls'])
// JSON id arrays in review_rerun_docs: the deleted ids are taken out.
const STRIP = [['review_rerun_docs', 'created_ids'], ['review_rerun_docs', 'conflict_fact_ids']]
// Only the project's own re-run rows (the row's project and its run's project, ?1); another project's naming a target is a refusal.
const OWN_RERUN_DOC = 'project_id = ?1 and run_id in (select id from review_reruns where project_id = ?1)'
const CANON_EVENTS = ['candidate.accepted', 'candidate.corrected_and_accepted', 'fact.reworded']

// --target old-pending: an extracted candidate's origin is model:<prompt version> (importer.ts), with +o<hash8> for a prompt override.
const OLD_EXTRACT = /^model:extract-v(\d+)(\+o[0-9a-f]{8})?$/
const OLD_MAX = 9 // extract-v9 or earlier
const RUNNING_EXTRACTION = ['queued', 'reading', 'critic'] // server/utils/extractions.ts; done | failed are over

const usage = 'usage: node scripts/ops/purge-rejected-candidates.mjs [--target rejected|old-pending] --db <file> --project <prj_…> --expect <n> [--expect-sha256 <hex> --apply --actor <usr_…|system> --reason <text>] [--settle <s>] | --target old-pending --sweep [--expect <rows> --apply --actor … --reason …]'
let args
try {
  args = parseArgs({ options: { db: { type: 'string' }, project: { type: 'string' }, expect: { type: 'string' }, apply: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false }, actor: { type: 'string' }, reason: { type: 'string' }, 'expect-sha256': { type: 'string' },
    target: { type: 'string', default: 'rejected' }, settle: { type: 'string' }, sweep: { type: 'boolean', default: false } } }).values
} catch (e) {
  console.error(`${e.message}\n${usage}`)
  process.exit(2)
}
if (!['rejected', 'old-pending'].includes(args.target)) {
  console.error(`--target is rejected (the default) or old-pending.\n${usage}`)
  process.exit(2)
}
const oldPending = args.target === 'old-pending'
if (!oldPending && (args.settle !== undefined || args.sweep)) {
  console.error(`--settle and --sweep go with --target old-pending.\n${usage}`)
  process.exit(2)
}
if (args.settle !== undefined && (!/^\d+$/.test(args.settle) || Number(args.settle) > 3600)) {
  console.error(`--settle is a number of seconds (0–3600).\n${usage}`)
  process.exit(2)
}
// The wait after an old-pending apply before the orphan scan runs again: longer than one AI call can take (a chat completion's
// timeout is 180 s, server/utils/model.ts chatJson), so an opinion a critic reading wrote when its call came back is seen.
const SETTLE_DEFAULT = 200
const settle = args.settle === undefined ? SETTLE_DEFAULT : Number(args.settle)
const sweep = args.sweep
if (sweep && (args['expect-sha256'] !== undefined || (args.apply && (args.expect === undefined || !args.actor?.trim() || !args.reason?.trim())))) {
  console.error(`--sweep: a dry run first (no --expect needed), then --sweep --expect <rows> --apply --actor <usr_…|system> --reason <text> (no --expect-sha256: the purge's own audit event holds it).\n${usage}`)
  process.exit(2)
}
// --target old-pending: the first dry run may leave --expect out (nobody knows the count yet); it prints the count to confirm.
const countOnly = oldPending && (sweep || !args.apply) && args.expect === undefined
const expect = countOnly ? null : Number(args.expect)
// What the targets are called in the output.
const NOUN = oldPending ? 'old pending candidates (extract-v9 or earlier)' : 'rejected facts'
if (!args.db || !args.project || (!countOnly && !/^\d+$/.test(args.expect ?? '')) || (args.apply && args['dry-run'])) {
  console.error(usage)
  process.exit(2)
}
if (expect === 0) {
  console.log('REFUSED (nothing changed): --expect 0: nothing to purge, so nothing is written (no audit row).')
  process.exit(1)
}
if (args.apply && (!args.actor?.trim() || !args.reason?.trim())) {
  console.error(`--apply needs --actor and --reason (they go into the one audit event).\n${usage}`)
  process.exit(2)
}
// The audit trail names only user ids, `system` and `stripe` (listAudit, server/utils/db.ts); any other actor reads "Unknown user".
const actor = args.actor?.trim()
if (actor !== undefined && actor !== 'system' && !/^usr_[0-9a-f]{16}$/.test(actor)) {
  console.error(`--actor must be a user id (usr_ and 16 hex) or system; put the person and the reason in --reason.\n${usage}`)
  process.exit(2)
}
const expectSha = args['expect-sha256']?.trim().toLowerCase()
if (expectSha !== undefined && !/^[0-9a-f]{64}$/.test(expectSha)) {
  console.error(`--expect-sha256 must be the 64-hex fact_ids_sha256 a dry run printed.\n${usage}`)
  process.exit(2)
}
if (args.apply && !expectSha && !sweep) {
  console.error(`--apply needs --expect-sha256 <fact_ids_sha256 from the dry run>: the set is guarded, not only its size.\n${usage}`)
  process.exit(2)
}
if (!existsSync(args.db)) {
  console.error(`No database at ${args.db}`)
  process.exit(2)
}
const apply = args.apply
const project = args.project
const q = name => `"${name.replaceAll('"', '""')}"`
const sha256 = s => createHash('sha256').update(s).digest('hex')
// The set's fingerprint: what the dry run prints, --expect-sha256 must equal, and the audit event stores.
const idsHash = ids => sha256([...ids].sort().join('\n'))
const line = (s = '') => console.log(s)

class Refused extends Error {}

function open(readOnly) {
  const d = new DatabaseSync(args.db, { readOnly, timeout: 5000 })
  d.exec('pragma busy_timeout = 5000')
  return d
}

// The schema as the file has it: every table and its columns.
function schemaOf(d) {
  const tables = d.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`).all().map(r => r.name)
  return new Map(tables.map(t => [t, d.prepare(`pragma table_info(${q(t)})`).all().map(c => c.name)]))
}

function checkSchema(d, schema) {
  const version = d.prepare('pragma user_version').get().user_version
  if (!KNOWN_SCHEMA.includes(version)) throw new Refused(`schema version ${version}; this tool knows ${KNOWN_SCHEMA.join(', ')}. Nothing was changed.`)
  const need = { projects: ['id', 'name'], facts: ['id', 'status', 'project_id', 'origin', 'rerun_closed', 'auto_rejected_doc', 'decided_by', 'statement', 'supersedes_id'],
    evidence: ['id', 'fact_id', 'project_id'], critic_opinions: ['id', 'fact_id', 'project_id'], review_reruns: ['id', 'project_id', 'status'],
    review_rerun_docs: ['run_id', 'project_id', 'created_ids', 'conflict_fact_ids'], audit_events: ['id', 'event_type', 'target_type', 'target_id', 'actor', 'detail', 'created_at', 'project_id'] }
  if (oldPending) need.extractions = ['document_id', 'project_id', 'status']
  for (const [t, cols] of Object.entries(need)) {
    const have = schema.get(t)
    if (!have) throw new Refused(`table ${t} is missing. Nothing was changed.`)
    const missing = cols.filter(c => !have.includes(c))
    if (missing.length) throw new Refused(`${t} lacks ${missing.join(', ')}. Nothing was changed.`)
  }
  return version
}

// Everything the purge would do, read from the database as it is now. `refs`: also scan every table for the ids and classify each
// hit (the dry run and the read before the apply's transaction); inside the transaction only the cheap checks run, and the
// post-check after the deletes is the scan (any hit there is a row this tool doesn't delete or clean: refused, rolled back).
function plan(d, schema, { refs: withRefs = true } = {}) {
  const proj = d.prepare('select id, name from projects where id = ?').get(project)
  if (!proj) throw new Refused(`no project ${project}. Nothing was changed.`)
  const running = d.prepare(`select id from review_reruns where project_id = ? and status = 'running'`).all(project).map(r => r.id)
  if (running.length && !oldPending) throw new Refused(`a review re-run is running in this project (${running.join(', ')}); wait for it to finish. Nothing was changed.`)
  const problems = []
  let facts, old
  if (oldPending) {
    old = oldPendingSet(d)
    facts = old.targets
    // (d): shown by the dry run, refused by both.
    for (const r of running) problems.push(`a review re-run is running in this project (${r}); wait for it to finish`)
    for (const x of old.extracting) problems.push(`an extraction is ${x.status} in this project (document ${x.document_id}); wait for it to finish`)
    for (const [origin, n] of old.unparsed) problems.push(`${n} pending candidate(s) have origin ${origin}, a model: origin this tool can't parse (only model:extract-v<N> or model:extract-v<N>+o<8 hex>); decide what they are first`)
  } else facts = d.prepare(`select id, origin, rerun_closed, auto_rejected_doc, decided_by from facts where project_id = ? and status = 'rejected' order by rowid`).all(project).map(r => ({ ...r }))
  const factIds = facts.map(f => f.id)
  const json = JSON.stringify(factIds)
  // Only the project's own rows are deleted; a row of another project naming a target is a refusal (c174r).
  const evidenceIds = d.prepare('select id from evidence where project_id = ? and fact_id in (select value from json_each(?)) order by rowid').all(project, json).map(r => r.id)
  const opinionIds = d.prepare('select id from critic_opinions where project_id = ? and fact_id in (select value from json_each(?)) order by rowid').all(project, json).map(r => r.id)
  for (const r of d.prepare(`select 'evidence' t, id, project_id, fact_id from evidence where project_id != ?1 and fact_id in (select value from json_each(?2))
    union all select 'critic_opinions', id, project_id, fact_id from critic_opinions where project_id != ?1 and fact_id in (select value from json_each(?2))`).all(project, json))
    problems.push(`${r.t} ${r.id} of another project (${r.project_id}) names ${r.fact_id}; nothing of another project is changed`)
  // fact_entities (c184, a database from before it has none): the facts' links to their pages go with them; no id column of its own.
  const hasLinks = schema.has('fact_entities')
  const linkCount = hasLinks ? d.prepare('select count(*) n from fact_entities where project_id = ? and fact_id in (select value from json_each(?))').get(project, json).n : 0
  if (hasLinks) for (const r of d.prepare('select fact_id, entity_id, project_id from fact_entities where project_id != ? and fact_id in (select value from json_each(?))').all(project, json))
    problems.push(`fact_entities link to ${r.entity_id} of another project (${r.project_id}) names ${r.fact_id}; nothing of another project is changed`)
  if (expect !== null && facts.length !== expect) problems.push(`found ${facts.length} ${NOUN} in ${project}, expected exactly ${expect}`)
  const factIdsSha = idsHash(factIds)
  if (expectSha && factIdsSha !== expectSha) problems.push(`the ${NOUN} are not the set the dry run listed: fact_ids_sha256 ${factIdsSha}, expected ${expectSha} (${oldPending ? 'a candidate was accepted, rejected, added' : 'a candidate was reopened, rejected'} or deleted since); run the dry run again`)

  // Rejected facts that are or were canon: never deleted (superseded facts are kept; canon history stays).
  for (const f of facts)
    if (f.origin === 'sample' || f.origin === 'translation' || /^(change|revert):/.test(f.origin)) problems.push(`${f.id} has origin ${f.origin} (canon history)`)
  const canonEvents = d.prepare(`select a.id, a.event_type, a.target_id from audit_events a where a.project_id = ? and a.target_type = 'fact'
    and a.target_id in (select value from json_each(?)) and (a.event_type in (select value from json_each(?)) or (a.event_type = 'fact.authored' and json_extract(a.detail, '$.to') = 'canon'))`)
    .all(project, json, JSON.stringify(CANON_EVENTS))
  for (const e of canonEvents) problems.push(`${e.target_id} was canon: audit ${e.id} ${e.event_type}`)
  const stripRows = d.prepare(`select count(*) n from review_rerun_docs where ${OWN_RERUN_DOC} and (exists (select 1 from json_each(created_ids) j where j.value in (select value from json_each(?2)))
    or exists (select 1 from json_each(conflict_fact_ids) j where j.value in (select value from json_each(?2))))`).get(project, json).n
  const ids = [...factIds, ...evidenceIds, ...opinionIds]
  if (!withRefs) return { proj, facts, factIds, factIdsSha, evidenceIds, opinionIds, linkCount, ids, problems, stripRows, old }

  // A hit is fine when its row is deleted with the facts, or is one of the id arrays this tool cleans; history is kept as it is.
  const deleted = { facts: new Set(factIds), evidence: new Set(evidenceIds), critic_opinions: new Set(opinionIds) }
  const ownStrip = new Set(d.prepare(`select rowid from review_rerun_docs where ${OWN_RERUN_DOC}`).all(project).map(r => r.rowid))
  const classified = scan(d, schema, ids).map(r => ({ ...r, kind: HISTORY.has(r.table) ? 'kept (history)'
    : STRIP.some(([t, c]) => t === r.table && c === r.column) && ownStrip.has(r.rowid) ? 'id removed from the JSON list'
      : deleted[r.table]?.has(r.row.id) || (r.table === 'fact_entities' && r.column === 'fact_id' && r.row.project_id === project && r.ids.every(i => deleted.facts.has(i))) ? 'row deleted'
        : 'BLOCKING' }))
  problems.push(...blockingLines(classified.filter(r => r.kind === 'BLOCKING')))
  return { proj, facts, factIds, factIdsSha, evidenceIds, opinionIds, linkCount, ids, classified, problems, stripRows, old }
}

// --target old-pending: the project's pending candidates split into targets (model:extract-v<N>[+o<hash8>], N ≤ OLD_MAX), kept
// ones, and model: origins of an unknown shape (refused); plus extractions queued or running. Pending facts are read in rowid order,
// so the target ids come out in the same order every time (the hash sorts them anyway).
function oldPendingSet(d) {
  const pending = d.prepare(`select id, origin, rerun_closed, auto_rejected_doc, decided_by from facts where project_id = ? and status = 'pending' order by rowid`).all(project).map(r => ({ ...r }))
  const targets = [], kept = [], unparsed = new Map()
  for (const f of pending) {
    const m = OLD_EXTRACT.exec(f.origin)
    if (m && Number(m[1]) <= OLD_MAX) targets.push(f)
    else {
      kept.push(f)
      if (!m && /^model:/i.test(f.origin)) unparsed.set(f.origin, (unparsed.get(f.origin) ?? 0) + 1)
    }
  }
  const extracting = d.prepare(`select document_id, status from extractions where project_id = ? and status in (select value from json_each(?)) order by queued_at, document_id`)
    .all(project, JSON.stringify(RUNNING_EXTRACTION)).map(r => ({ ...r }))
  return { targets, kept, unparsed, extracting }
}
// An origin as a row of the tables: the id in entity:<id>, research:<id>, change:<id>… shown as <id>, so they group.
const originShape = o => o.replace(/^([a-z]+):[a-z]+_[0-9a-f]{16}$/, '$1:<id>')
const tallyBy = (rows, key) => [...rows.reduce((m, r) => m.set(key(r), (m.get(key(r)) ?? 0) + 1), new Map())]
// The prompt version a target was extracted with (extract-v9, extract-v4+o1a2b3c4d), highest version first.
const versionsOf = facts => Object.fromEntries(tallyBy(facts, f => f.origin.slice('model:'.length))
  .sort(([a], [b]) => Number(OLD_EXTRACT.exec(`model:${b}`)[1]) - Number(OLD_EXTRACT.exec(`model:${a}`)[1]) || a.localeCompare(b)))
const blockingLines = hits => [...hits.slice(0, 50).map(b => `${b.table}.${b.column} row ${b.row.id ?? `rowid ${b.rowid}`}${b.row.status ? ` (status ${b.row.status})` : ''} names ${b.ids.join(', ')}`),
  ...(hits.length > 50 ? [`… and ${hits.length - 50} more blocking rows`] : [])]

// Every column of every table (but `skip`), for any of the ids anywhere in its value (ids are <prefix>_<16 hex>, also inside JSON
// and text). Per table, one query returns the rows where some column holds an id prefix (instr in SQLite, so prose is passed over
// in C); in those rows every occurrence of a prefix is looked up in the id set, so a hit is an exact substring match of a full id.
// JSON can write an id with escapes ("\u0066act_…"), which has no raw match, but always with a backslash: outside the history
// tables, every value holding a backslash is also read, and when it parses as JSON every string (and key) in it is searched
// decoded, nested JSON strings too (c174r). Returns { table, column, rowid, row: { id, status, project_id }, ids }.
function scan(d, schema, ids, skip = new Set()) {
  if (!ids.length) return []
  const idSet = new Set(ids)
  const lengths = new Map()
  for (const id of ids) {
    const p = id.slice(0, id.indexOf('_') + 1)
    lengths.set(p, (lengths.get(p) ?? new Set()).add(id.length))
  }
  const prefixes = [...lengths.keys()]
  const out = []
  for (const [table, columns] of schema) {
    if (skip.has(table)) continue
    const deep = !HISTORY.has(table)
    const cols = columns.map(c => `cast(t.${q(c)} as text)`)
    const where = cols.flatMap(c => [...prefixes.map(() => `instr(${c}, ?) > 0`), ...(deep ? [`instr(${c}, '\\') > 0`] : [])]).join(' or ')
    const stmt = d.prepare(`select t.rowid as "rowid:", ${cols.map((c, i) => `${c} as "c${i}"`).join(', ')} from ${q(table)} t where ${where}`)
    const raw = (v, found) => {
      for (const [p, lens] of lengths)
        for (let at = v.indexOf(p); at !== -1; at = v.indexOf(p, at + 1))
          for (const n of lens) if (idSet.has(v.substr(at, n))) found.add(v.substr(at, n))
    }
    const decoded = (v, found, depth) => {
      raw(v, found)
      if (!deep || depth > 4 || !v.includes('\\') || !'[{"'.includes(v.trimStart()[0])) return
      let parsed
      try { parsed = JSON.parse(v) } catch { return }
      const walk = (x) => {
        if (typeof x === 'string') decoded(x, found, depth + 1)
        else if (Array.isArray(x)) x.forEach(walk)
        else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { decoded(k, found, depth + 1); walk(y) }
      }
      walk(parsed)
    }
    const at = name => (columns.includes(name) ? row => row[`c${columns.indexOf(name)}`] : () => undefined)
    const idOf = at('id'), statusOf = at('status'), projectOf = at('project_id')
    for (const row of stmt.iterate(...cols.flatMap(() => prefixes))) {
      columns.forEach((column, i) => {
        const v = row[`c${i}`]
        if (v == null) return
        const found = new Set()
        decoded(v, found, 0)
        if (found.size) out.push({ table, column, rowid: row['rowid:'], row: { id: idOf(row), status: statusOf(row), project_id: projectOf(row) }, ids: [...found] })
      })
    }
  }
  return out
}
// The post-check: no row outside the history tables names a deleted id.
const postCheck = (d, schema, ids) => scan(d, schema, ids, HISTORY)

// What must not move: the project's pending candidates, and every kept fact, with their evidence and critic opinions, byte for byte.
function fingerprint(d, where, ...params) {
  const facts = d.prepare(`select * from facts where project_id = ? and ${where} order by id`).all(project, ...params).map(r => ({ ...r }))
  const json = JSON.stringify(facts.map(f => f.id))
  const evidence = d.prepare('select * from evidence where fact_id in (select value from json_each(?)) order by id').all(json).map(r => ({ ...r }))
  const opinions = d.prepare('select * from critic_opinions where fact_id in (select value from json_each(?)) order by id').all(json).map(r => ({ ...r }))
  return { facts: facts.length, evidence: evidence.length, opinions: opinions.length, sha256: sha256(JSON.stringify({ facts, evidence, opinions })) }
}
const showPrint = (label, f) => line(`  ${label.padEnd(30)} ${String(f.facts).padStart(5)} facts, ${String(f.evidence).padStart(5)} evidence, ${String(f.opinions).padStart(5)} opinions  sha256 ${f.sha256}`)
// The two kept sets that must not move: [label, fingerprint]. Rejected target: pending candidates and every fact not rejected (as
// c150 printed them); old-pending target: the pending candidates and every fact that are not targets (by id, so the same before
// and after the delete).
const NOT_TARGET = `id not in (select value from json_each(?))`
const keptPrints = (d, factIds) => (oldPending
  ? [{ label: 'pending kept (not targets)', short: 'pending kept', fp: fingerprint(d, `status = 'pending' and ${NOT_TARGET}`, JSON.stringify(factIds)) },
      { label: 'all kept facts (not targets)', short: 'all kept facts', fp: fingerprint(d, NOT_TARGET, JSON.stringify(factIds)) }]
  : [{ label: 'pending candidates', short: 'pending candidates', fp: fingerprint(d, `status = 'pending'`) },
      { label: 'all kept facts (not rejected)', short: 'all kept facts', fp: fingerprint(d, `status != 'rejected'`) }])
const samePrints = (a, b) => a.every((x, i) => x.fp.sha256 === b[i].fp.sha256)

// Rows per table: the project's (tables with project_id) and the whole file's.
function counts(d, schema) {
  return Object.fromEntries([...schema].map(([t, cols]) => [t, {
    project: cols.includes('project_id') ? d.prepare(`select count(*) n from ${q(t)} where project_id = ?`).get(project).n : null,
    all: d.prepare(`select count(*) n from ${q(t)}`).get().n,
  }]))
}
function showCounts(before, after) {
  line(`  ${'table'.padEnd(20)} ${'project before'.padStart(15)} ${after ? `${'after'.padStart(8)} ${'Δ'.padStart(6)} ` : ''}${'file before'.padStart(12)}${after ? ` ${'after'.padStart(8)} ${'Δ'.padStart(6)}` : ''}`)
  for (const t of Object.keys(before)) {
    const b = before[t], a = after?.[t]
    const p = v => (v == null ? '-' : String(v))
    const delta = (x, y) => (x == null ? '-' : y - x === 0 ? '0' : String(y - x))
    line(`  ${t.padEnd(20)} ${p(b.project).padStart(15)} ${a ? `${p(a.project).padStart(8)} ${delta(b.project, a.project).padStart(6)} ` : ''}${p(b.all).padStart(12)}${a ? ` ${p(a.all).padStart(8)} ${delta(b.all, a.all).padStart(6)}` : ''}`)
  }
}

function showPlan(p, d) {
  if (oldPending) return showOldPending(p, d)
  const byRun = new Map()
  for (const f of p.facts) {
    const k = f.rerun_closed ? `closed by review re-run ${f.rerun_closed}` : f.auto_rejected_doc ? 'rejected by the system (newer version)' : f.decided_by ? 'rejected by a person' : 'rejected (no decider recorded)'
    byRun.set(k, (byRun.get(k) ?? 0) + 1)
  }
  line(`Project ${p.proj.id} "${p.proj.name}": ${p.facts.length} rejected facts (expected ${expect})`)
  for (const [k, n] of byRun) line(`  ${String(n).padStart(5)}  ${k}`)
  showSha(p)
  showRefs(p)
}
const showSha = p => line(`fact_ids_sha256 ${p.factIdsSha}${expectSha ? (p.factIdsSha === expectSha ? ' (equals --expect-sha256)' : ' (DIFFERS from --expect-sha256)') : ''}`)
function showRefs(p) {
  const tally = new Map()
  for (const r of p.classified) {
    const k = `${r.table}.${r.column}|${r.kind}`
    tally.set(k, (tally.get(k) ?? new Set()).add(r.rowid))
  }
  line('References to the ids (facts, their evidence and critic opinions), by column:')
  for (const [k, rows] of [...tally].sort()) {
    const [col, kind] = k.split('|')
    line(`  ${col.padEnd(40)} ${String(rows.size).padStart(6)} rows  ${kind}`)
  }
  line('Would write:')
  line(`  delete ${p.evidenceIds.length} evidence, ${p.opinionIds.length} critic_opinions, ${p.linkCount} fact_entities links, ${p.factIds.length} facts`)
  line(`  update ${p.stripRows} review_rerun_docs rows (ids out of created_ids / conflict_fact_ids)`)
  line(`  insert 1 audit_events row candidates.purged (target project ${project})`)
}

// --target old-pending: (b) the targets per version, the hash, (a) status × origin, (c) the pending kept, (d) what is running.
function showOldPending(p, db) {
  line(`Project ${p.proj.id} "${p.proj.name}": ${p.facts.length} ${NOUN} (${expect === null ? 'no --expect given' : `expected ${expect}`})`)
  line('(b) Targets per extractor version (pending, origin model:<version>):')
  for (const [v, n] of Object.entries(versionsOf(p.facts))) line(`  ${String(n).padStart(5)}  ${v}`)
  showSha(p)
  line('(a) The project\'s facts by status × origin (counts only):')
  const rows = db.prepare('select status, origin, count(*) n from facts where project_id = ? group by status, origin').all(project)
  const shapes = new Map()
  for (const r of rows) {
    const k = `${r.status}|${originShape(r.origin)}`
    shapes.set(k, (shapes.get(k) ?? 0) + r.n)
  }
  const order = ['pending', 'canon', 'rejected', 'superseded']
  const rank = st => (order.includes(st) ? order.indexOf(st) : order.length)
  for (const [k, n] of [...shapes].sort(([a], [b]) => rank(a.split('|')[0]) - rank(b.split('|')[0]) || a.localeCompare(b))) {
    const [status, origin] = k.split('|')
    line(`  ${status.padEnd(11)} ${origin.padEnd(36)} ${String(n).padStart(6)}`)
  }
  const kept = p.old.kept
  line(`(c) Pending candidates kept after the purge, per origin: ${kept.length}`)
  for (const [o, n] of tallyBy(kept, f => originShape(f.origin)).sort(([a], [b]) => a.localeCompare(b))) line(`  ${String(n).padStart(5)}  ${o}`)
  if (kept.length) line(`  A review re-run would close these ${kept.length} pending candidates as rejected.`)
  line('(d) Running in this project (either refuses the apply):')
  const running = db.prepare(`select id from review_reruns where project_id = ? and status = 'running'`).all(project)
  for (const r of running) line(`  review re-run ${r.id} running`)
  for (const x of p.old.extracting) line(`  extraction of ${x.document_id}: ${x.status}`)
  if (!running.length && !p.old.extracting.length) line('  nothing (no review re-run running, no extraction queued or running)')
  // A request waiting for the AI (an on-demand critic, Re-extract) has no row until its call returns; its recent calls are a hint.
  const since = new Date(Date.now() - 10 * 60_000).toISOString()
  const recent = db.prepare('select purpose, count(*) n, max(created_at) last from model_calls where project_id = ? and created_at > ? group by purpose order by purpose').all(project, since)
  line(`  AI calls recorded in this project in the last 10 minutes: ${recent.length ? recent.map(r => `${r.purpose} ${r.n} (last ${r.last})`).join(', ') : 'none'}`)
  showRefs(p)
}

function main() {
  const d = open(!apply)
  let schema, version
  try {
    schema = schemaOf(d)
    version = checkSchema(d, schema)
  } catch (e) {
    d.close()
    if (e instanceof Refused) { line(`REFUSED: ${e.message}`); return 1 }
    throw e
  }
  line(`${apply ? 'APPLY' : 'DRY RUN (nothing is written; --apply to write)'} on ${args.db}, schema version ${version}, ${schema.size} tables`)
  const unknown = [...schema.keys()].filter(t => !KNOWN_TABLES.includes(t))
  if (unknown.length) line(`Tables this tool was not written against (scanned like every other): ${unknown.join(', ')}`)
  if (actor && actor !== 'system') {
    const u = d.prepare('select name, email from users where id = ?').get(actor)
    if (!u) { d.close(); line(`REFUSED (nothing changed): --actor ${actor} is no user in this database; use the id from Settings → Profile, or system.`); return 1 }
    line(`Actor: ${actor} (${u.name}); the audit trail names them`)
  } else if (actor) line('Actor: system (the audit trail shows CanonTracker)')
  if (sweep) {
    try { return sweepMain(d, schema) } finally { d.close() }
  }

  if (!apply) {
    const p = plan(d, schema)
    showPlan(p, d)
    line('Kept as they are (fingerprints of every row, the same after an apply):')
    for (const k of keptPrints(d, p.factIds)) showPrint(k.label, k.fp)
    line('Rows now:')
    showCounts(counts(d, schema))
    line(`Post-check (inside the transaction before commit, and again after it): no row of any table but ${[...HISTORY].join(', ')}`)
    line('names a deleted id (fact, evidence or critic opinion) in any column. Per table, with every column as text:')
    line(`  select rowid, <every column> from <table> t where instr(t.<column>, 'fact_') > 0 or instr(t.<column>, 'ev_') > 0 or instr(t.<column>, 'crit_') > 0 or …`)
    line('  then every occurrence of a prefix in those values is looked up in the set of deleted ids. The same in plain SQL (slower), per')
    line('  table and column, with :ids = a JSON array of the deleted ids; each must return 0:')
    line(`  select count(*) from <table> t, json_each(:ids) i where instr(cast(t."<column>" as text), i.value) > 0`)
    d.close()
    if (p.problems.length) {
      line(`REFUSED (dry run): ${p.problems.length} problem(s):`)
      for (const m of p.problems) line(`  - ${m}`)
      return 1
    }
    if (expect === null) {
      line(`Dry run clean (no --expect given): ${p.facts.length} ${NOUN} found. Confirm with --expect ${p.facts.length}; apply with: --target old-pending --expect ${p.facts.length} --expect-sha256 ${p.factIdsSha} --apply --actor <usr_…|system> --reason "<…>"`)
      return 0
    }
    line(`Dry run clean: --apply would delete the rows above. Apply with: ${oldPending ? '--target old-pending ' : ''}--expect ${expect} --expect-sha256 ${p.factIdsSha} --apply --actor <usr_…|system> --reason "<…>"`)
    return 0
  }

  // Apply. The full read first, without a lock (WAL: the server keeps writing); then one short `begin immediate` transaction that
  // decides again on the cheap checks, deletes, and runs the post-check before it commits.
  const read = plan(d, schema)
  showPlan(read, d)
  if (read.problems.length) {
    d.close()
    line(`REFUSED (nothing changed): ${read.problems.length} problem(s):\n${read.problems.map(m => `  - ${m}`).join('\n')}`)
    return 1
  }
  const t0 = Date.now()
  let p, ids, before, keptBefore
  let began = false
  try {
    try {
      d.exec('begin immediate')
      began = true
    } catch (e) {
      throw new Refused(`could not take the write lock within 5 s (${e.message}): another writer holds it; run it again`)
    }
    p = plan(d, schema, { refs: false })
    if (p.problems.length) throw new Refused(`${p.problems.length} problem(s):\n${p.problems.map(m => `  - ${m}`).join('\n')}`)
    ids = p.ids
    if (JSON.stringify(ids) !== JSON.stringify(read.ids)) throw new Refused(`the ${NOUN}, their evidence or opinions changed since the read; run it again`)
    before = counts(d, schema)
    keptBefore = keptPrints(d, p.factIds)
    const json = JSON.stringify(p.factIds)
    const del = (t, col) => d.prepare(`delete from ${t} where project_id = ? and ${col} in (select value from json_each(?))`).run(project, json).changes
    const n = { critic_opinions: del('critic_opinions', 'fact_id'), evidence: del('evidence', 'fact_id'), fact_entities: schema.has('fact_entities') ? del('fact_entities', 'fact_id') : 0, facts: d.prepare(`delete from facts where project_id = ? and status = ? ${oldPending ? `and origin like 'model:extract-v%' ` : ''}and id in (select value from json_each(?))`).run(project, oldPending ? 'pending' : 'rejected', json).changes }
    let stripped = 0
    for (const [t, c] of STRIP)
      stripped += d.prepare(`update ${t} set ${c} = (select json_group_array(j.value) from json_each(${t}.${c}) j where j.value not in (select value from json_each(?2)))
        where ${OWN_RERUN_DOC} and exists (select 1 from json_each(${t}.${c}) j where j.value in (select value from json_each(?2)))`).run(project, json).changes
    if (n.facts !== p.factIds.length || n.evidence !== p.evidenceIds.length || n.critic_opinions !== p.opinionIds.length || n.fact_entities !== p.linkCount)
      throw new Refused(`deleted ${JSON.stringify(n)}, planned ${p.factIds.length} facts / ${p.evidenceIds.length} evidence / ${p.opinionIds.length} opinions / ${p.linkCount} fact_entities links`)
    const runs = [...new Set(p.facts.map(f => f.rerun_closed).filter(Boolean))]
    const rerunId = runs.length === 1 ? runs[0] : runs.length ? runs : null
    const detail = oldPending
      ? { count: p.factIds.length, target: 'old-pending', versions: versionsOf(p.facts), rerun_id: rerunId, reason: args.reason.trim(), fact_ids_sha256: p.factIdsSha }
      : { count: p.factIds.length, rerun_id: rerunId, reason: args.reason.trim(), fact_ids_sha256: p.factIdsSha }
    const auditId = `aud_${randomUUID().replaceAll('-', '').slice(0, 16)}`
    d.prepare('insert into audit_events (id, event_type, target_type, target_id, actor, detail, created_at, project_id) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(auditId, 'candidates.purged', 'project', project, actor, JSON.stringify(detail), new Date().toISOString(), project)
    const inside = postCheck(d, schema, ids)
    if (inside.length) throw new Refused(`post-check inside the transaction: ${inside.length} row(s) still name a deleted id:\n${blockingLines(inside).map(m => `  - ${m}`).join('\n')}`)
    if (!samePrints(keptPrints(d, p.factIds), keptBefore)) throw new Refused('a kept fact, its evidence or a critic opinion on it changed inside the transaction')
    d.exec('commit')
    line(`Committed (write lock held ${Date.now() - t0} ms): deleted ${n.facts} facts, ${n.evidence} evidence, ${n.critic_opinions} critic_opinions, ${n.fact_entities} fact_entities links; ${stripped} review_rerun_docs column(s) cleaned; audit ${auditId} candidates.purged ${JSON.stringify(detail)}`)
  } catch (e) {
    if (began) d.exec('rollback')
    d.close()
    if (e instanceof Refused && !began) { line(`REFUSED (nothing changed): ${e.message}`); return 1 }
    if (e instanceof Refused) { line(`REFUSED (rolled back after ${Date.now() - t0} ms, nothing changed): ${e.message}`); return 1 }
    throw e
  }
  d.close()

  // After the commit, on a fresh read-only connection.
  const r = open(true)
  try {
    const after = postCheck(r, schema, ids)
    const history = scan(r, schema, ids, new Set([...schema.keys()].filter(t => !HISTORY.has(t))))
    const histRows = new Map()
    for (const h of history) histRows.set(h.table, (histRows.get(h.table) ?? new Set()).add(h.rowid))
    const keptAfter = keptPrints(r, p.factIds)
    line('Rows before → after:')
    showCounts(before, counts(r, schema))
    line('Kept rows (before, after):')
    keptBefore.forEach((k, i) => {
      showPrint(`${k.short} before`, k.fp)
      showPrint(`${k.short} after`, keptAfter[i].fp)
    })
    line(`Post-check after commit: ${after.length} rows outside ${[...HISTORY].join(', ')} name any of the ${ids.length} deleted ids${after.length ? ` — ${after.slice(0, 20).map(x => `${x.table}.${x.column} rowid ${x.rowid}`).join(', ')}` : ''}`)
    line(`History kept as it is: ${[...histRows].map(([t, s]) => `${t} ${s.size} rows`).join(', ') || 'none'} still name a deleted id`)
    const ok = after.length === 0 && samePrints(keptAfter, keptBefore)
    line(ok ? 'OK: no orphans; pending and every kept fact byte-identical.' : 'FAILED post-check after commit (see above).')
    if (!ok) return 1
  } finally {
    r.close()
  }
  return oldPending ? settleCheck(schema, ids) : 0
}

// --target old-pending, after the commit: a request that read a target before the lock and was waiting for the AI (an on-demand
// critic, a foreground extraction) leaves no row while it waits, so nothing could refuse it. Wait `settle` seconds, then scan
// again: a row naming a deleted id now is printed and the exit is 3 (a later `--sweep` deletes such opinions and evidence).
function settleCheck(schema, ids) {
  if (!settle) { line('Settle: skipped (--settle 0).'); return 0 }
  line(`Settling ${settle} s (an AI call times out after 180 s), then the orphan scan runs again …`)
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, settle * 1000)
  const r = open(true)
  try {
    const late = postCheck(r, schema, ids)
    if (!late.length) { line(`Settle re-scan after ${settle} s: 0 rows outside ${[...HISTORY].join(', ')} name a deleted id. Done.`); return 0 }
    line(`ORPHANS after ${settle} s: ${late.length} row(s) written after the commit name a deleted id (a request that was waiting for the AI):`)
    for (const m of blockingLines(late)) line(`  - ${m}`)
    line(`Delete the critic opinions and evidence among them with: --target old-pending --project ${project} --sweep (a dry run), then --sweep --expect <rows> --apply --actor <usr_…|system> --reason "<…>"`)
    return 3
  } finally {
    r.close()
  }
}

// --sweep (old-pending): critic opinions and evidence that name a candidate the latest old-pending purge deleted, written after its
// commit by a request that was waiting for the AI. The purge stored only the hash of its set (fact_ids_sha256), so the set is
// rebuilt from the audit trail and must hash to it: the project's facts that were pending at the purge (by their audit events
// since the last project.reset: created, rejected, closed, reopened, accepted) and no longer exist. A set that doesn't hash to
// the event's is a refusal (ask the PM). Any other row naming one of them is a refusal too. Apply: one `begin immediate`, the
// same reads again, the deletes, one audit event candidates.purge_swept { purge_audit_id, opinions, evidence, fact_ids_sha256,
// reason }, and the scan (any hit rolls back).
const CLOSED_EVENTS = ['candidate.rejected', 'candidate.rerun_closed', 'candidate.auto_rejected', 'candidate.role_closed']
function sweepPlan(d, schema) {
  const proj = d.prepare('select id, name from projects where id = ?').get(project)
  if (!proj) throw new Refused(`no project ${project}. Nothing was changed.`)
  const purge = d.prepare(`select rowid, id, detail, created_at from audit_events where project_id = ? and event_type = 'candidates.purged' and target_type = 'project' order by rowid desc`)
    .all(project).map(r => ({ ...r, detail: JSON.parse(r.detail) })).find(r => r.detail.target === 'old-pending')
  if (!purge) throw new Refused(`no old-pending purge (audit candidates.purged with target old-pending) in ${project}. Nothing was changed.`)
  const reset = d.prepare(`select coalesce(max(rowid), 0) n from audit_events where project_id = ? and event_type = 'project.reset' and rowid < ?`).get(project, purge.rowid).n
  const state = new Map()
  for (const e of d.prepare(`select target_id, event_type, detail from audit_events where project_id = ? and target_type = 'fact' and rowid > ? and rowid < ? order by rowid`).iterate(project, reset, purge.rowid)) {
    if (CLOSED_EVENTS.includes(e.event_type)) state.set(e.target_id, 'closed')
    else if (CANON_EVENTS.includes(e.event_type) || (e.event_type === 'fact.authored' && JSON.parse(e.detail || '{}').to === 'canon')) state.set(e.target_id, 'canon')
    else if (e.event_type === 'candidate.reopened' || !state.has(e.target_id)) state.set(e.target_id, 'pending')
  }
  const exists = d.prepare('select 1 from facts where id = ?')
  const deleted = [...state].filter(([id, st]) => st === 'pending' && !exists.get(id)).map(([id]) => id)
  const problems = []
  const hash = idsHash(deleted)
  if (deleted.length !== purge.detail.count || hash !== purge.detail.fact_ids_sha256)
    problems.push(`the purge's set can't be rebuilt from the audit trail: found ${deleted.length} ids hashing to ${hash}; the purge ${purge.id} deleted ${purge.detail.count} hashing to ${purge.detail.fact_ids_sha256}`)
  const json = JSON.stringify(deleted)
  const rows = d.prepare(`select 'critic_opinions' t, id, fact_id, project_id from critic_opinions where fact_id in (select value from json_each(?1))
    union all select 'evidence', id, fact_id, project_id from evidence where fact_id in (select value from json_each(?1))`).all(json).map(r => ({ ...r }))
  for (const r of rows) if (r.project_id !== project) problems.push(`${r.t} ${r.id} of another project (${r.project_id}) names ${r.fact_id}; nothing of another project is changed`)
  const own = rows.filter(r => r.project_id === project)
  const ownIds = new Set(own.map(r => r.id))
  const other = scan(d, schema, deleted, HISTORY).filter(h => !((h.table === 'critic_opinions' || h.table === 'evidence') && ownIds.has(h.row.id) && h.column === 'fact_id'))
  problems.push(...blockingLines(other))
  return { proj, purge, deleted, hash, own, problems }
}
function sweepMain(d, schema) {
  const show = (p) => {
    line(`Project ${p.proj.id} "${p.proj.name}": the old-pending purge ${p.purge.id} (${p.purge.created_at}) deleted ${p.purge.detail.count} candidates; rebuilt from the audit trail: ${p.deleted.length}, fact_ids_sha256 ${p.hash}${p.hash === p.purge.detail.fact_ids_sha256 ? ' (equals the purge\'s)' : ' (DIFFERS from the purge\'s)'}`)
    line(`Rows naming them, written after the purge: ${p.own.filter(r => r.t === 'critic_opinions').length} critic_opinions, ${p.own.filter(r => r.t === 'evidence').length} evidence`)
    for (const r of p.own.slice(0, 50)) line(`  ${r.t} ${r.id} names ${r.fact_id}`)
  }
  const read = sweepPlan(d, schema)
  show(read)
  if (read.problems.length) { line(`REFUSED (nothing changed): ${read.problems.length} problem(s):\n${read.problems.map(m => `  - ${m}`).join('\n')}`); return 1 }
  if (!apply) {
    if (!read.own.length) { line('Nothing to sweep.'); return 0 }
    line(`Sweep dry run clean. Apply with: --target old-pending --project ${project} --sweep --expect ${read.own.length} --apply --actor <usr_…|system> --reason "<…>"`)
    return 0
  }
  if (read.own.length !== expect) { line(`REFUSED (nothing changed): found ${read.own.length} rows to sweep, expected exactly ${expect}`); return 1 }
  const t0 = Date.now()
  let began = false
  try {
    try { d.exec('begin immediate'); began = true } catch (e) { throw new Refused(`could not take the write lock within 5 s (${e.message}): another writer holds it; run it again`) }
    const p = sweepPlan(d, schema)
    if (p.problems.length) throw new Refused(`${p.problems.length} problem(s):\n${p.problems.map(m => `  - ${m}`).join('\n')}`)
    if (JSON.stringify(p.own.map(r => r.id).sort()) !== JSON.stringify(read.own.map(r => r.id).sort())) throw new Refused('the rows to sweep changed since the read; run it again')
    const ids = JSON.stringify(p.own.map(r => r.id))
    const n = { critic_opinions: d.prepare('delete from critic_opinions where project_id = ? and id in (select value from json_each(?))').run(project, ids).changes,
      evidence: d.prepare('delete from evidence where project_id = ? and id in (select value from json_each(?))').run(project, ids).changes }
    if (n.critic_opinions + n.evidence !== p.own.length) throw new Refused(`deleted ${JSON.stringify(n)}, planned ${p.own.length}`)
    const detail = { purge_audit_id: p.purge.id, opinions: n.critic_opinions, evidence: n.evidence, fact_ids_sha256: p.hash, reason: args.reason.trim() }
    const auditId = `aud_${randomUUID().replaceAll('-', '').slice(0, 16)}`
    d.prepare('insert into audit_events (id, event_type, target_type, target_id, actor, detail, created_at, project_id) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(auditId, 'candidates.purge_swept', 'project', project, actor, JSON.stringify(detail), new Date().toISOString(), project)
    const inside = postCheck(d, schema, p.deleted)
    if (inside.length) throw new Refused(`post-check inside the transaction: ${inside.length} row(s) still name a deleted id:\n${blockingLines(inside).map(m => `  - ${m}`).join('\n')}`)
    d.exec('commit')
    line(`Committed (write lock held ${Date.now() - t0} ms): deleted ${n.critic_opinions} critic_opinions, ${n.evidence} evidence; audit ${auditId} candidates.purge_swept ${JSON.stringify(detail)}`)
    return 0
  } catch (e) {
    if (began) d.exec('rollback')
    if (e instanceof Refused) { line(`REFUSED (${began ? `rolled back after ${Date.now() - t0} ms, ` : ''}nothing changed): ${e.message}`); return 1 }
    throw e
  }
}

// The tables of server/utils/db.ts SCHEMA at schema versions 16 and 17 (same tables) (dependency map in the c150 report). Any other table is still scanned.
const KNOWN_TABLES = ['users', 'email_tokens', 'password_resets', 'studios', 'memberships', 'invites', 'projects', 'api_tokens', 'share_links', 'documents', 'folders', 'tags',
  'document_tags', 'drafts', 'notes', 'tasks', 'passages', 'recordings', 'facts', 'evidence', 'conflicts', 'changes', 'entities', 'entity_types', 'images',
  'entity_merges', 'audit_events', 'model_calls', 'critic_opinions', 'research_notes', 'eval_runs', 'conversations', 'messages', 'continuity_runs',
  'extractions', 'site_settings', 'site_settings_log', 'subscriptions', 'stripe_events', 'wallet_entries', 'trial_claims', 'waitlist', 'user_invites',
  'admin_audit', 'review_reruns', 'review_rerun_docs', 'timelines', 'duplicate_dismissals']

// A refusal outside the transaction (no project, a running re-run…): nothing was written.
let code
try {
  code = main()
} catch (e) {
  if (!(e instanceof Refused)) throw e
  line(`REFUSED (nothing changed): ${e.message}`)
  code = 1
}
process.exit(code)
