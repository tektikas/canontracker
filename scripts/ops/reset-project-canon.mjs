// One-off operator tool (c194, the owner's decision of 6 Dec 2026): empty ONE project's canon (every fact in every status, every
// entity, and everything that hangs off them) and nothing else. The documents, their versions and passages, notes, drafts,
// folders, tags, timelines, the calendar, research notes, conversations, continuity runs, extraction rows, model_calls and the
// audit trails stay. Not an app feature (no route, no MCP tool). Run by the operator after a fresh backup, like
// remove-test-data.mjs; self-contained (node built-ins only), so it can be piped into the app container
// (`cat scripts/ops/reset-project-canon.mjs | docker exec -i <container> node - --db /app/.data/storybible.db …`).
//
//   node scripts/ops/reset-project-canon.mjs --db <path to storybible.db> --project <prj_id> --expect-name "<project name>"
//   node scripts/ops/reset-project-canon.mjs --db <file> --project <prj_id> --expect-name "<name>" --apply --expect-facts <n>
//        --expect-entities <n> --expect-sha256 <selection_sha256> --actor-user <usr_id of the studio owner> --actor "<who runs it>"
//
// What --apply deletes, the project's rows only (DELETE below): facts (pending, canon, rejected, superseded), evidence (re-pin
// history included), critic_opinions, conflicts, changes, tasks (every task hangs off a change), entities (pages and stubs),
// entity_merges (merge identity: a merged-away name mapped to a removed page), fact_entities, images of entities (portraits;
// document covers stay), entity_runs and entity_proposals (Create entity: their results name the removed pages and candidates),
// review_reruns and review_rerun_docs (a re-run's record of candidates that no longer exist: created_ids, conflict_fact_ids).
// After the commit: the portrait files of the removed entities and entity images, .data/portraits/<project>/<id> for exactly
// those ids (covers and every other file stay).
// What it clears: nothing (every kept column that names a fact or an entity is in a deleted row or allowed below).
// What it keeps and never scans: audit_events, admin_audit (append-only: old events naming a removed id stay) and model_calls
// (the usage ledger: target ids and input refs are history). Kept and ALLOWED to name a removed id: messages.parts and
// messages.context (Ask conversations: people's questions and answers; the cited facts and chips are re-read on view and a
// missing one is left out) and continuity_runs.report (a continuity check's report re-reads its facts on view the same way, and
// a kept message can point at the run). Every other kept row, in any table of any project, that names a removed id (any column,
// JSON escapes decoded) is a refusal.
// It writes one audit_events row in the project (project.canon_reset, actor = --actor-user, who must be an owner of the
// project's studio; detail = counts per table, no ids) and one admin_audit row (canon.reset, actor = --actor, via api; detail =
// the project id, counts, selection_sha256). It prints ids and counts only: never a statement, quote, name or document text.
//
// selection_sha256 = sha256 of the sorted removed fact and entity ids joined by "\n": the dry run prints it, --apply needs it
// with --expect-facts and --expect-entities.
// Default is a dry run (read-only). The read (selection, jobs, rowids, reference scan) is one read transaction with `pragma
// data_version` taken just before it; then one `begin immediate` (busy_timeout 5000). If `pragma data_version` differs there,
// another connection committed since the read: roll back with nothing deleted and read again, up to 5 times; then refused.
// Otherwise it checks the cheap things again (project name, owner, running jobs), deletes by rowid (counts must equal the read),
// checks the project has no fact and no entity left, writes the two audit rows and commits.
// Refuses (nothing changed): a schema version it doesn't know; an unknown project or one whose name is not --expect-name; a
// missing --actor-user or one who is not an owner of the project's studio; a running job of the project (an extraction queued,
// reading or in its critic step; a review re-run running; an entity run reading or extracting; an entity proposal reading);
// --expect-* other than the selection; a kept row naming a removed id outside the allowed columns; a write lock not had within
// 5 s; a database that changed between the read and the lock 5 times running; nothing to remove.
// Exit 0 done / clean dry run, 1 refused (nothing changed; also "nothing to remove" with --apply), 2 usage, 3 committed but
// something after the commit failed (a portrait file left, the post-check): printed, with what is left.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

const KNOWN_SCHEMA = [17] // server/utils/db.ts SCHEMA_VERSION this tool was written against
const HISTORY = new Set(['audit_events', 'admin_audit', 'model_calls']) // never deleted, never scanned
// Kept columns that may name a removed id (see above).
const ALLOWED = { messages: ['parts', 'context'], continuity_runs: ['report'] }
// The project's rows deleted per table, with an extra condition where only some go.
const DELETE = {
  facts: '', evidence: '', critic_opinions: '', conflicts: '', changes: '', fact_overrides: '', tasks: '', entities: '', entity_merges: '', fact_entities: '',
  images: `target_type = 'entity'`, entity_runs: '', entity_proposals: '', review_reruns: '', review_rerun_docs: '', duplicate_dismissals: '',
}
// A job of the project still at work: its writes would land after the reset (candidates, opinions, pages).
const JOBS = [
  ['extractions', `status in ('queued', 'reading', 'critic')`],
  ['review_reruns', `status = 'running'`],
  ['entity_runs', `status in ('reading', 'extracting')`],
  ['entity_proposals', `status = 'reading'`],
]

const usage = 'usage: node scripts/ops/reset-project-canon.mjs --db <file> [--data-dir <dir>] --project <prj_id> --expect-name "<project name>" [--apply --expect-facts <n> --expect-entities <n> --expect-sha256 <selection_sha256> --actor-user <usr_id> --actor "<who runs it>"]'
let args
try {
  args = parseArgs({ options: { db: { type: 'string' }, 'data-dir': { type: 'string' }, project: { type: 'string' }, 'expect-name': { type: 'string' }, apply: { type: 'boolean', default: false },
    'expect-facts': { type: 'string' }, 'expect-entities': { type: 'string' }, 'expect-sha256': { type: 'string' }, 'actor-user': { type: 'string' }, actor: { type: 'string' } } }).values
} catch (e) {
  console.error(`${e.message}\n${usage}`)
  process.exit(2)
}
const line = (s = '') => console.log(s)
const project = args.project?.trim()
const expectName = args['expect-name']
if (!args.db || !project || expectName === undefined || !expectName.trim()) {
  console.error(`--db, --project and --expect-name are required.\n${usage}`)
  process.exit(2)
}
const apply = args.apply
const count = v => (v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : NaN)
const expectFacts = count(args['expect-facts']), expectEntities = count(args['expect-entities'])
const expectSha = args['expect-sha256']?.trim().toLowerCase()
const actorUser = args['actor-user']?.trim()
const actor = args.actor?.trim()
if (Number.isNaN(expectFacts) || Number.isNaN(expectEntities) || (expectSha !== undefined && !/^[0-9a-f]{64}$/.test(expectSha))) {
  console.error(`--expect-facts and --expect-entities are counts, --expect-sha256 the 64-hex selection_sha256 the dry run printed.\n${usage}`)
  process.exit(2)
}
if (apply && (expectFacts === undefined || expectEntities === undefined || !expectSha || !actorUser || !actor || actor.length > 100)) {
  console.error(`--apply needs --expect-facts, --expect-entities and --expect-sha256 from the dry run, --actor-user (the owner the project's audit names) and --actor (who runs it, up to 100 characters).\n${usage}`)
  process.exit(2)
}
if (!existsSync(args.db)) {
  console.error(`No database at ${args.db}`)
  process.exit(2)
}
const dataDir = args['data-dir'] ?? dirname(args.db)
const q = name => `"${name.replaceAll('"', '""')}"`
const sha256 = s => createHash('sha256').update(s).digest('hex')
const json = a => JSON.stringify([...a])
const ms = t => `${Date.now() - t} ms`

class Refused extends Error {}

function open(readOnly) {
  const d = new DatabaseSync(args.db, { readOnly, timeout: 5000 })
  d.exec('pragma busy_timeout = 5000')
  return d
}
function prep(d, sql) {
  const st = d.prepare(sql)
  st.setAllowUnknownNamedParameters(true)
  return st
}

function schemaOf(d) {
  const tables = prep(d, `select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`).all().map(r => r.name)
  return new Map(tables.map(t => [t, prep(d, `pragma table_info(${q(t)})`).all().map(c => c.name)]))
}

function checkSchema(d, schema) {
  const version = prep(d, 'pragma user_version').get().user_version
  if (!KNOWN_SCHEMA.includes(version)) throw new Refused(`schema version ${version}; this tool knows ${KNOWN_SCHEMA.join(', ')}.`)
  const need = { projects: ['id', 'studio_id', 'name'], memberships: ['studio_id', 'user_id', 'role'], users: ['id'], images: ['id', 'target_type', 'project_id'],
    audit_events: ['id', 'event_type', 'target_type', 'target_id', 'actor', 'detail', 'created_at', 'project_id'], admin_audit: ['id', 'at', 'actor', 'via', 'ip', 'action', 'target_email', 'detail'],
    extractions: ['status', 'project_id'], review_reruns: ['status', 'project_id'], entity_runs: ['status', 'project_id'], entity_proposals: ['status', 'project_id'] }
  for (const t of Object.keys(DELETE)) need[t] = [...(need[t] ?? []), 'project_id']
  for (const [t, cols] of Object.entries(need)) {
    const have = schema.get(t)
    if (!have) throw new Refused(`table ${t} is missing.`)
    const missing = cols.filter(c => !have.includes(c))
    if (missing.length) throw new Refused(`${t} lacks ${missing.join(', ')}.`)
  }
  return version
}

// Delete order: a table whose foreign key names another deleted table is emptied first (evidence before facts).
function deleteOrder(d, tables) {
  const parents = new Map(tables.map(t => [t, prep(d, `pragma foreign_key_list(${q(t)})`).all().map(f => f.table).filter(p => p !== t && tables.includes(p))]))
  const order = [], seen = new Set()
  const visit = (t) => {
    if (seen.has(t)) return
    seen.add(t)
    for (const [child, ps] of parents) if (ps.includes(t)) visit(child)
    order.push(t)
  }
  for (const t of tables) visit(t)
  return order
}
const whereOf = t => `project_id = $p${DELETE[t] ? ` and (${DELETE[t]})` : ''}`

// The cheap checks (the project, the owner, running jobs): in the read and again under the lock.
function cheapProblems(d) {
  const out = []
  const p = prep(d, 'select id, studio_id, name from projects where id = ?').get(project)
  if (!p) return { problems: [`no project ${project}`], studio: null }
  const nameOk = p.name === expectName
  if (!nameOk) out.push(`project ${project}'s name is not --expect-name (compared exactly)`)
  if (actorUser) {
    const u = prep(d, 'select id from users where id = ?').get(actorUser)
    if (!u) out.push(`no user ${actorUser} (--actor-user)`)
    else if (!prep(d, `select 1 from memberships where studio_id = ? and user_id = ? and role = 'owner'`).get(p.studio_id, actorUser))
      out.push(`--actor-user ${actorUser} is not an owner of studio ${p.studio_id} (the project's studio)`)
  }
  const jobs = {}
  for (const [t, cond] of JOBS) {
    const n = prep(d, `select count(*) n from ${q(t)} where project_id = ? and ${cond}`).get(project).n
    if (n) {
      jobs[t] = n
      out.push(`${n} ${t} row(s) of the project still at work (${cond}); wait until they end (the Library shows extractions), then run again`)
    }
  }
  return { problems: out, studio: p.studio_id, jobs, nameOk }
}

// The removed ids (every deleted row's id), the selection (fact and entity ids), the rowids per table, the files.
function readPlan(d, schema) {
  const params = { p: project }
  const tables = new Map()
  const removed = new Set()
  for (const t of Object.keys(DELETE)) {
    const hasId = schema.get(t).includes('id')
    const rows = prep(d, `select rowid as r${hasId ? ', id' : ''} from ${q(t)} where ${whereOf(t)} order by rowid`).all(params)
    tables.set(t, rows.map(r => r.r))
    if (hasId) for (const r of rows) if (r.id) removed.add(String(r.id))
  }
  const factIds = prep(d, `select id from facts where ${whereOf('facts')} order by id`).all(params).map(r => r.id)
  const entityIds = prep(d, `select id from entities where ${whereOf('entities')} order by id`).all(params).map(r => r.id)
  const imageIds = prep(d, `select id from images where ${whereOf('images')} order by id`).all(params).map(r => r.id)
  const files = [...entityIds, ...imageIds].filter(id => /^[A-Za-z0-9_-]+$/.test(id)).map(id => join(dataDir, 'portraits', project, id)).filter(f => existsSync(f))
  return { tables, removed, factIds, entityIds, files, selectionSha: sha256([...factIds, ...entityIds].sort().join('\n')) }
}

// Removed ids in a value: every occurrence of a removed id's prefix (up to its "_") followed by the id's length; a value holding a
// backslash that parses as JSON is also searched decoded (every string and key), since JSON may write an id with escapes.
function matcher(ids) {
  const byPrefix = new Map()
  for (const id of ids) {
    const at = id.indexOf('_')
    const prefix = at > 0 ? id.slice(0, at + 1) : id
    const lens = byPrefix.get(prefix) ?? new Set()
    lens.add(id.length)
    byPrefix.set(prefix, lens)
  }
  const idsIn = (v, found = new Set(), depth = 0) => {
    for (const [p, lens] of byPrefix)
      for (let at = v.indexOf(p); at !== -1; at = v.indexOf(p, at + 1))
        for (const n of lens) if (ids.has(v.substr(at, n))) found.add(v.substr(at, n))
    if (depth > 4 || !v.includes('\\') || !'[{"'.includes(v.trimStart()[0])) return found
    let parsed
    try { parsed = JSON.parse(v) } catch { return found }
    const walk = (x) => {
      if (typeof x === 'string') idsIn(x, found, depth + 1)
      else if (Array.isArray(x)) x.forEach(walk)
      else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { idsIn(k, found, depth + 1); walk(y) }
    }
    walk(parsed)
    return found
  }
  return { prefixes: [...byPrefix.keys()], idsIn }
}
// Kept rows (outside HISTORY and the rows to delete), every column as text, for any removed id. Hits in ALLOWED columns are
// counted apart.
function scan(d, schema, ids, plan) {
  const hits = [], allowed = {}
  if (!ids.size) return { hits, allowed }
  const { prefixes, idsIn } = matcher(ids)
  for (const [table, columns] of schema) {
    if (HISTORY.has(table)) continue
    const cols = columns.map(c => `cast(t.${q(c)} as text)`)
    const skip = plan?.tables.get(table)
    const stmt = prep(d, `select t.rowid as "rowid:", ${cols.map((c, i) => `${c} as "c${i}"`).join(', ')} from ${q(table)} t
      where ${skip?.length ? `t.rowid not in (select value from json_each($skip)) and ` : ''}(${cols.map(c => [...prefixes.map(p => `instr(${c}, '${p.replaceAll("'", "''")}') > 0`), `instr(${c}, '\\') > 0`].join(' or ')).join(' or ')})`)
    for (const row of stmt.iterate({ skip: json(skip ?? []) })) {
      columns.forEach((column, i) => {
        const v = row[`c${i}`]
        if (v == null) return
        const found = idsIn(v)
        if (!found.size) return
        if (ALLOWED[table]?.includes(column)) allowed[`${table}.${column}`] = (allowed[`${table}.${column}`] ?? 0) + 1
        else hits.push({ table, column, rowid: row['rowid:'], ids: [...found] })
      })
    }
  }
  return { hits, allowed }
}
const hitLines = (hits, what) => [...hits.slice(0, 50).map(h => `${h.table}.${h.column} rowid ${h.rowid} (${what}) names ${h.ids.slice(0, 5).join(', ')}${h.ids.length > 5 ? ` and ${h.ids.length - 5} more` : ''}`),
  ...(hits.length > 50 ? [`… and ${hits.length - 50} more rows naming a removed id`] : [])]
const allowedLine = a => Object.entries(a).sort(([x], [y]) => x.localeCompare(y)).map(([k, n]) => `${k} ${n} row(s)`).join(', ') || 'none'

function expectProblems(plan) {
  const out = []
  if (expectFacts !== undefined && plan.factIds.length !== expectFacts) out.push(`found ${plan.factIds.length} facts to remove, --expect-facts ${expectFacts}`)
  if (expectEntities !== undefined && plan.entityIds.length !== expectEntities) out.push(`found ${plan.entityIds.length} entities to remove, --expect-entities ${expectEntities}`)
  if (expectSha && plan.selectionSha !== expectSha) out.push(`the facts and entities are not the set the dry run listed: selection_sha256 ${plan.selectionSha}, expected ${expectSha}; run the dry run again`)
  return out
}

const ATTEMPTS = 5

// The full read in one read transaction (one snapshot), with `pragma data_version` taken just before it: the lock compares it.
function fullRead(d, schema) {
  const version = prep(d, 'pragma data_version').get().data_version
  d.exec('begin')
  try {
    const t0 = Date.now()
    const cheap = cheapProblems(d)
    if (!cheap.studio) return { version, cheap, plan: null, scanned: null, ms: Date.now() - t0 }
    const plan = readPlan(d, schema)
    const scanned = scan(d, schema, plan.removed, plan)
    return { version, cheap, plan, scanned, ms: Date.now() - t0 }
  } finally {
    d.exec('commit')
  }
}

function showPlan(cheap, plan, scanned) {
  line(`Project ${project} (studio ${cheap.studio}): name ${cheap.nameOk ? 'matches' : 'DIFFERS from'} --expect-name${actorUser ? `; --actor-user ${actorUser}` : ''}`)
  line(`Running jobs of the project: ${Object.entries(cheap.jobs).map(([t, n]) => `${t} ${n}`).join(', ') || 'none'}`)
  line(`Facts to remove ${plan.factIds.length}, entities to remove ${plan.entityIds.length} (all statuses; stubs included)`)
  line(`selection_sha256 ${plan.selectionSha} (sorted fact and entity ids)${expectSha ? (plan.selectionSha === expectSha ? ' (equals --expect-sha256)' : ' (DIFFERS from --expect-sha256)') : ''}`)
  line('Would delete (rows of this project per table; nothing is cleared; audit_events, admin_audit and model_calls are kept):')
  for (const t of Object.keys(DELETE).sort()) line(`  ${t.padEnd(20)} ${String(plan.tables.get(t).length).padStart(8)}`)
  line(`Would delete ${plan.files.length} portrait file(s) of removed entities and entity images after the commit, under ${join(dataDir, 'portraits', project)}`)
  line(`Reference scan: ${scanned.hits.length} kept row(s) outside the allowed columns name a removed id; allowed (kept, re-read on view): ${allowedLine(scanned.allowed)}`)
  line('Would insert 1 audit_events row project.canon_reset and 1 admin_audit row canon.reset')
}

function main() {
  const d = open(!apply)
  let schema, version
  try {
    schema = schemaOf(d)
    version = checkSchema(d, schema)
  } catch (e) {
    d.close()
    if (e instanceof Refused) { line(`REFUSED (nothing changed): ${e.message}`); return 1 }
    throw e
  }
  line(`${apply ? 'APPLY' : 'DRY RUN (nothing is written; --apply to write)'} on ${args.db}, schema version ${version}, ${schema.size} tables`)
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const { version: version0, cheap, plan, scanned, ms: readMs } = fullRead(d, schema)
    line(`Read and reference scan${attempt > 1 ? ` (attempt ${attempt})` : ''}: ${readMs} ms`)
    if (!plan) {
      d.close()
      line(`REFUSED (nothing changed): ${cheap.problems.join('; ')}`)
      return 1
    }
    showPlan(cheap, plan, scanned)
    const found = [...cheap.problems, ...hitLines(scanned.hits, 'kept')]
    const nothing = [...plan.tables.values()].every(rows => !rows.length)
    if (nothing && !found.length) {
      d.close()
      line(apply ? 'REFUSED (nothing changed): nothing to remove (the project has no fact, entity or row hanging off one); no audit row written.' : 'Nothing to remove: the project has no fact, entity or row hanging off one.')
      return apply ? 1 : 0
    }
    const problems = [...found, ...expectProblems(plan)]
    if (problems.length) {
      d.close()
      line(`REFUSED (nothing changed${apply ? '' : ', dry run'}): ${problems.length} problem(s):\n${problems.map(m => `  - ${m}`).join('\n')}`)
      return 1
    }
    if (!apply) {
      d.close()
      line(`Dry run clean. Apply with: --project ${project} --expect-name "<the same name>" --expect-facts ${plan.factIds.length} --expect-entities ${plan.entityIds.length} --expect-sha256 ${plan.selectionSha} --apply --actor-user <usr_id of the studio owner> --actor "<who runs it>"`)
      return 0
    }
    const r = applyOnce(d, schema, plan, version0)
    if (r === 'changed') {
      line(`The database changed between the read and the lock (another connection committed); rolled back, nothing changed${attempt < ATTEMPTS ? '; reading again' : ''}.`)
      continue
    }
    d.close()
    return r === 'committed' ? afterCommit(schema, plan) : 1
  }
  d.close()
  line(`REFUSED (nothing changed): the database kept changing between the read and the lock (${ATTEMPTS} attempts); run again.`)
  return 1
}

// One short `begin immediate` transaction. If another connection committed since the read began (`pragma data_version` differs),
// the read may be stale: roll back before anything is deleted ('changed'). Else the read is exact under the lock: the cheap checks
// again, the deletes by rowid (counts must equal the read), no fact or entity left in the project, the two audit rows, commit.
function applyOnce(d, schema, plan, version0) {
  const steps = []
  const step = (name, fn) => { const t = Date.now(); const r = fn(); steps.push(`${name} ${Date.now() - t}`); return r }
  let began = false
  const t1 = Date.now()
  try {
    try {
      d.exec('begin immediate')
      began = true
    } catch (e) {
      throw new Refused(`could not take the write lock within 5 s (${e.message}): another writer holds it; run it again`)
    }
    if (prep(d, 'pragma data_version').get().data_version !== version0) {
      d.exec('rollback')
      return 'changed'
    }
    const cheap = step('checks', () => cheapProblems(d))
    if (cheap.problems.length) throw new Refused(`${cheap.problems.length} problem(s):\n${cheap.problems.map(m => `  - ${m}`).join('\n')}`)
    const deleted = {}
    for (const t of deleteOrder(d, Object.keys(DELETE).filter(t => plan.tables.get(t).length))) {
      const rows = plan.tables.get(t)
      const n = step(`delete ${t}`, () => prep(d, `delete from ${q(t)} where rowid in (select value from json_each($rows)) and ${whereOf(t)}`).run({ p: project, rows: json(rows) }).changes)
      if (n !== rows.length) throw new Refused(`${t}: deleted ${n}, read ${rows.length} (rows changed since the read); run it again`)
      deleted[t] = n
    }
    const left = step('left', () => prep(d, 'select (select count(*) from facts where project_id = $p) facts, (select count(*) from entities where project_id = $p) entities').get({ p: project }))
    if (left.facts || left.entities) throw new Refused(`the project still has ${left.facts} facts and ${left.entities} entities after the deletes`)
    const tables = Object.fromEntries(Object.keys(DELETE).sort().map(t => [t, deleted[t] ?? 0]))
    const at = new Date().toISOString()
    prep(d, 'insert into audit_events (id, event_type, target_type, target_id, actor, detail, created_at, project_id) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(`aud_${randomBytes(8).toString('hex')}`, 'project.canon_reset', 'project', project, actorUser, JSON.stringify({ tables, portrait_files: plan.files.length }), at, project)
    const detail = { project_id: project, tables, portrait_files: plan.files.length, facts: plan.factIds.length, entities: plan.entityIds.length, selection_sha256: plan.selectionSha }
    prep(d, 'insert into admin_audit (id, at, actor, via, ip, action, target_email, detail) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(`adm_${randomBytes(8).toString('hex')}`, at, actor, 'api', null, 'canon.reset', null, JSON.stringify(detail))
    d.exec('commit')
    line(`Committed (write lock held ${ms(t1)}): audit_events project.canon_reset (actor ${actorUser}), admin_audit canon.reset ${JSON.stringify(detail)}`)
    line(`Under the lock, ms per step: ${steps.join(', ')}`)
    return 'committed'
  } catch (e) {
    if (began) d.exec('rollback')
    const msg = e instanceof Refused ? e.message : `${e.message} (an error, not a refusal)`
    line(`REFUSED (${began ? `rolled back after ${ms(t1)}, ` : ''}nothing changed): ${msg}`)
    return 'refused'
  }
}

// After the commit nothing can be undone: every failure here is exit 3, with what is left.
function afterCommit(schema, plan) {
  const left = []
  for (const f of plan.files) {
    try {
      rmSync(f, { force: true })
    } catch (e) {
      left.push(`${f} (${e.code ?? e.message})`)
    }
  }
  line(`Deleted ${plan.files.length - left.length} of ${plan.files.length} portrait file(s).`)
  if (left.length) line(`FILES LEFT (${left.length}; remove them by hand, the database rows are gone):\n${left.map(l => `  - ${l}`).join('\n')}`)
  let r
  try {
    r = open(true)
    const counts = prep(r, `select ${Object.keys(DELETE).map(t => `(select count(*) from ${q(t)} where ${whereOf(t)}) ${q(t)}`).join(', ')}`).get({ p: project })
    const rest = Object.entries(counts).filter(([, n]) => n)
    const { hits, allowed } = scan(r, schema, plan.removed, null)
    line(`Left in the project: ${rest.map(([t, n]) => `${t} ${n}`).join(', ') || 'nothing of the deleted tables'}`)
    line(`Reference scan after commit: ${hits.length} row(s) outside the allowed columns name a removed id${hits.length ? `:\n${hitLines(hits, 'left').map(m => `  - ${m}`).join('\n')}` : ''}; allowed: ${allowedLine(allowed)}`)
    const ok = !rest.length && !hits.length && !left.length
    line(ok ? 'OK: the project has no fact, entity or row hanging off one; no kept row outside the allowed columns names a removed id.' : 'FAILED after the commit (the reset is committed; see above for what is left).')
    return ok ? 0 : 3
  } catch (e) {
    line(`FAILED after the commit (the reset is committed): ${e.message}`)
    return 3
  } finally {
    r?.close()
  }
}

let code
try {
  code = main()
} catch (e) {
  if (!(e instanceof Refused)) throw e
  line(`REFUSED (nothing changed): ${e.message}`)
  code = 1
}
process.exit(code)
