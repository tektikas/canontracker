// One-off operator tool (c198, the owner's decision of 6 Dec 2026): remove the guest demo users the PM's smoke scripts made in
// production, everything in their demo studios, and nothing else. Not an app feature (no route, no MCP tool). Run by the
// operator after a fresh backup, like purge-rejected-candidates.mjs; self-contained (node built-ins only), so it can be piped
// into the app container (`cat scripts/ops/remove-test-data.mjs | docker exec -i <container> node - --db /app/.data/storybible.db …`).
//
//   node scripts/ops/remove-test-data.mjs --db <path to storybible.db> [--groups smoke_extract,smoke_research[,template_old]]
//   node scripts/ops/remove-test-data.mjs --db <file> [--groups …] --apply --expect-users <n> --expect-projects <n>
//        --expect-sha256 <selection_sha256> --actor "<who runs it>"
//
// Groups: the c197 dry-run SQL's (GROUP_CTE below is that file's `u`, word for word; first match wins):
//   smoke_extract   a guest whose demo studio holds a document with filename GLOB 'smoke-[0-9]*.md' AND title GLOB 'Smoke 2[0-9][0-9][0-9]-*'
//   smoke_research  a guest whose demo studio holds a research note with exactly the PM research smoke's question
//   template_old    a hidden guest template (e-mail GLOB 'template-*@demo.invalid') that is not the newest by created_at
//   template_newest, guest_unmarked, customer: never removed (asking for one is a refusal)
// --groups picks from smoke_extract, smoke_research, template_old; the default is the two smoke groups.
// A user is selected only if, besides that, it has exactly the shape the app writes (GENUINE_CTE): POST /api/auth/guest writes
// guest = 1, password_hash 'guest' (no password ever matches it), e-mail 'guest-' + the id's 16 hex + '@demo.invalid';
// buildTemplate (server/utils/guest.ts) the same with 'template-'. template_newest/template_old are decided among such templates
// only. When the dry run's groups and the genuine selection disagree (a user in a chosen group without the app's shape, e.g. a
// guest that set a password or changed its e-mail, or a non-genuine 'template-…' account that is the newest by created_at) the
// run is refused with the ids, so the after-counts of the dry run's query reach 0 exactly when the run succeeds.
//
// The selection: those users (U), every studio one of them is a member of (S), every project of those studios (P).
// selection_sha256 = sha256 of the sorted ids of U, S and P joined by "\n": the dry run prints it, --apply needs it as
// --expect-sha256 with --expect-users and --expect-projects, and --actor (the person who runs it, as the admin audit names them).
//
// Default is a dry run (read-only). --apply reads the same without a lock (WAL: the server keeps writing), in one read transaction
// (one snapshot) with `pragma data_version` taken just before it: the selection, the checks, the rowids of every row to delete
// (full scans) and the reference scan. Then one `begin immediate` transaction (busy_timeout 5000; a lock not had within 5 s is a
// refusal). If `pragma data_version` differs there, another connection committed since the read began (a row may now name a
// removed id): roll back with nothing deleted and read again, up to 5 times; then refused ("the database kept changing").
// Otherwise the read is exact under the lock and only cheap work follows, so the server's writers (busy_timeout 5000 too) wait
// well under a second: the selection and its checks again (same U, S, P, else refused); the deletes by rowid (each still
// matching its rule; counts must equal the read); the users and projects totals drop by exactly |U| and |P|; one admin_audit
// row; commit. Under the lock it prints the milliseconds of each step.
// After the commit: the folders of the removed projects, then the dry run's group query and the full reference scan.
// Exit 0 done / clean dry run, 1 refused (nothing changed; also "nothing to remove": no audit row), 2 usage, 3 committed but
// something after the commit failed (a folder left, the post-check): printed, with what is left.
//
// What --apply deletes:
// - every row of every table with a project_id in P (model_calls included), except audit_events;
// - the projects rows (P), the studios rows (S), the users rows (U);
// - in the user/studio-keyed tables OWNED (memberships, email_tokens, password_resets, api_tokens, drafts, trial_claims, wallet_entries,
//   addon_requests, invites, model_calls): a row of a project in P; with no project, a row of a studio in S; with neither, a row
//   of a user in U. A row of a selected user that belongs to a studio or project outside the selection is a refusal.
// - after the commit, the folders .data/{portraits,originals,recordings}/<project id>/ of the removed projects only.
// What it keeps: audit_events and admin_audit (append-only, never touched; old events naming a removed id stay), and every other
// row. It writes one admin_audit row: action test_data.removed, actor = --actor, via api, detail = counts per group and per table,
// the files, users_sha256, selection_sha256 (no ids, no e-mails).
// What it refuses (lists, changes nothing): a schema version it doesn't know; a group outside the three; the disagreement above; a
// selected studio with a member outside the selected users; a selected studio with billing (a Stripe customer, a subscription,
// an add-on line, a plan grant, an admin invite) or a wallet entry other than a spend; a row of a selected user or studio
// outside the selection; a row of a selected project billed to a studio outside the selection (model_calls.studio_id: a project
// moved between studios keeps its calls on the old studio's bill); any row it keeps (outside audit_events and admin_audit) that
// names a removed project, studio or user id anywhere in any column (JSON escapes decoded); --expect-* other than the selection; a write lock not had within 5 s; a
// database that changed between the read and the lock 5 times running; nothing to remove.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

const KNOWN_SCHEMA = [17] // server/utils/db.ts SCHEMA_VERSION this tool was written against
const HISTORY = new Set(['audit_events', 'admin_audit']) // append-only: never deleted, never scanned
const SELECTABLE = ['smoke_extract', 'smoke_research', 'template_old']
const NEVER = ['template_newest', 'guest_unmarked', 'customer']
const DEFAULT_GROUPS = ['smoke_extract', 'smoke_research']
// Rows a selected user or studio owns, by user_id / studio_id (whichever the table has), besides the project_id rows.
const OWNED = ['memberships', 'email_tokens', 'password_resets', 'api_tokens', 'drafts', 'trial_claims', 'wallet_entries', 'addon_requests', 'invites', 'model_calls']
// A demo studio never has these (guests have no billing; ops refuses admin invites to a demo studio): one is a refusal.
const NOT_TEST = [['subscriptions', 'studio_id'], ['addon_lines', 'studio_id'], ['plan_grants', 'studio_id'], ['user_invites', 'studio_id'], ['user_invites', 'accepted_by']]
const SPENDS = ['allowance_spend', 'credit_spend'] // wallet_entries kinds that are usage; anything else is money in or out: a refusal
const FILE_DIRS = ['portraits', 'originals', 'recordings']
const ID = /^(prj|std|usr)_[0-9a-f]{16}$/
const PREFIXES = ['prj_', 'std_', 'usr_'] // every removed id is one of these + 16 hex: 20 characters

// The c197 dry run's group definition, word for word.
const GROUP_CTE = `with u as (
  select id, case
    when email glob 'template-*@demo.invalid' and created_at = (select max(created_at) from users where email glob 'template-*@demo.invalid') then 'template_newest'
    when email glob 'template-*@demo.invalid' then 'template_old'
    when guest = 1 and exists (select 1 from memberships m join projects p on p.studio_id = m.studio_id join documents d on d.project_id = p.id
      where m.user_id = users.id and d.filename glob 'smoke-[0-9]*.md' and d.title glob 'Smoke 2[0-9][0-9][0-9]-*') then 'smoke_extract'
    when guest = 1 and exists (select 1 from memberships m join projects p on p.studio_id = m.studio_id join research_notes r on r.project_id = p.id
      where m.user_id = users.id and r.question = 'In what year did the Metropolitan Railway station at Baker Street in London open? Cite a source page.') then 'smoke_research'
    when guest = 1 then 'guest_unmarked'
    else 'customer' end as grp
  from users
)`
// The same groups among users with exactly the shape the app writes for a guest (guest.post.ts) or a template (guest.ts).
const SHAPE = (kind, t = 'users') => `(${t}.guest = 1 and ${t}.password_hash = 'guest' and length(${t}.id) = 20 and ${t}.id glob 'usr_[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
  and ${t}.email = '${kind}-' || substr(${t}.id, 5) || '@demo.invalid')`
const GENUINE_CTE = `with gu as (
  select id, case
    when ${SHAPE('template')} and created_at = (select max(t.created_at) from users t where ${SHAPE('template', 't')}) then 'template_newest'
    when ${SHAPE('template')} then 'template_old'
    when ${SHAPE('guest')} and exists (select 1 from memberships m join projects p on p.studio_id = m.studio_id join documents d on d.project_id = p.id
      where m.user_id = users.id and d.filename glob 'smoke-[0-9]*.md' and d.title glob 'Smoke 2[0-9][0-9][0-9]-*') then 'smoke_extract'
    when ${SHAPE('guest')} and exists (select 1 from memberships m join projects p on p.studio_id = m.studio_id join research_notes r on r.project_id = p.id
      where m.user_id = users.id and r.question = 'In what year did the Metropolitan Railway station at Baker Street in London open? Cite a source page.') then 'smoke_research'
    else 'not_selectable' end as grp
  from users
)`
// The c197 dry run's report: counts per group (users, studios, projects, model calls, mock calls, facts, document versions, audit events).
const GROUP_REPORT = `${GROUP_CTE},
sg as (select distinct m.studio_id, u.grp from u join memberships m on m.user_id = u.id),
pg as (select p.id as project_id, min(sg.grp) as grp, count(distinct sg.grp) as groups from projects p join sg on sg.studio_id = p.studio_id group by p.id),
g(grp) as (values ('smoke_extract'),('smoke_research'),('template_old'),('template_newest'),('guest_unmarked'),('customer'))
select g.grp,
  (select count(*) from u where u.grp = g.grp) as users,
  (select count(distinct studio_id) from sg where sg.grp = g.grp) as studios,
  (select count(*) from pg where pg.grp = g.grp) as projects,
  (select count(*) from model_calls c join pg on pg.project_id = c.project_id where pg.grp = g.grp) as model_calls,
  (select count(*) from model_calls c join pg on pg.project_id = c.project_id where pg.grp = g.grp and c.model_id = 'mock:recorded-fixtures') as mock_calls,
  (select count(*) from facts f join pg on pg.project_id = f.project_id where pg.grp = g.grp) as facts,
  (select count(*) from documents d join pg on pg.project_id = d.project_id where pg.grp = g.grp) as doc_versions,
  (select count(*) from audit_events a join pg on pg.project_id = a.project_id where pg.grp = g.grp) as audit_events
from g`
// The dry run's safety and total lines.
const SAFETY = [
  `with u as (select id, case when guest = 1 or email glob '*@demo.invalid' then 'demo' else 'customer' end grp from users)
select 'studios_mixed_demo_and_customer' as check_name, count(*) as n from (select m.studio_id from memberships m join u on u.id = m.user_id group by m.studio_id having count(distinct u.grp) > 1)`,
  `select 'mock_calls_outside_projects' as check_name, count(*) as n from model_calls where model_id = 'mock:recorded-fixtures' and project_id not in (select id from projects)`,
  `select 'totals' as check_name, (select count(*) from users) users, (select count(*) from projects) projects, (select count(*) from model_calls where model_id = 'mock:recorded-fixtures') mock_calls`,
]

const usage = 'usage: node scripts/ops/remove-test-data.mjs --db <file> [--data-dir <dir>] [--groups smoke_extract,smoke_research,template_old] [--apply --expect-users <n> --expect-projects <n> --expect-sha256 <selection_sha256> --actor <name>]'
let args
try {
  args = parseArgs({ options: { db: { type: 'string' }, 'data-dir': { type: 'string' }, groups: { type: 'string' }, apply: { type: 'boolean', default: false },
    'expect-users': { type: 'string' }, 'expect-projects': { type: 'string' }, 'expect-sha256': { type: 'string' }, actor: { type: 'string' } } }).values
} catch (e) {
  console.error(`${e.message}\n${usage}`)
  process.exit(2)
}
const line = (s = '') => console.log(s)
if (!args.db) {
  console.error(usage)
  process.exit(2)
}
const groups = args.groups === undefined ? DEFAULT_GROUPS : [...new Set(args.groups.split(',').map(s => s.trim()))]
const never = groups.filter(g => NEVER.includes(g))
if (never.length) {
  line(`REFUSED (nothing changed): ${never.join(', ')} ${never.length > 1 ? 'are' : 'is'} never removed; --groups picks from ${SELECTABLE.join(', ')}.`)
  process.exit(1)
}
const unknownGroups = groups.filter(g => !SELECTABLE.includes(g))
if (unknownGroups.length || !groups.length) {
  console.error(`--groups picks from ${SELECTABLE.join(', ')} (unknown: ${unknownGroups.join(', ') || 'none given'}).\n${usage}`)
  process.exit(2)
}
const apply = args.apply
const count = v => (v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : NaN)
const expectUsers = count(args['expect-users']), expectProjects = count(args['expect-projects'])
const expectSha = args['expect-sha256']?.trim().toLowerCase()
const actor = args.actor?.trim()
if (Number.isNaN(expectUsers) || Number.isNaN(expectProjects) || (expectSha !== undefined && !/^[0-9a-f]{64}$/.test(expectSha))) {
  console.error(`--expect-users and --expect-projects are counts, --expect-sha256 the 64-hex selection_sha256 the dry run printed.\n${usage}`)
  process.exit(2)
}
if (apply && (expectUsers === undefined || expectProjects === undefined || !expectSha || !actor || actor.length > 100)) {
  console.error(`--apply needs --expect-users, --expect-projects and --expect-sha256 from the dry run, and --actor (who runs it, up to 100 characters).\n${usage}`)
  process.exit(2)
}
if (!existsSync(args.db)) {
  console.error(`No database at ${args.db}`)
  process.exit(2)
}
const dataDir = args['data-dir'] ?? dirname(args.db)
const q = name => `"${name.replaceAll('"', '""')}"`
const sha256 = s => createHash('sha256').update(s).digest('hex')
const idsHash = ids => sha256([...ids].sort().join('\n'))
const json = a => JSON.stringify([...a])
const ms = t => `${Date.now() - t} ms`

class Refused extends Error {}

function open(readOnly) {
  const d = new DatabaseSync(args.db, { readOnly, timeout: 5000 })
  d.exec('pragma busy_timeout = 5000')
  return d
}
// Statements take the one object { p, s, u } of id lists; each uses the ones it names.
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
  const need = { users: ['id', 'email', 'guest', 'created_at', 'password_hash'], studios: ['id', 'stripe_customer_id'], memberships: ['studio_id', 'user_id'], projects: ['id', 'studio_id', 'name'],
    documents: ['project_id', 'filename', 'title'], research_notes: ['project_id', 'question'], model_calls: ['project_id', 'studio_id', 'user_id', 'model_id'],
    facts: ['project_id'], audit_events: ['project_id'], admin_audit: ['id', 'at', 'actor', 'via', 'ip', 'action', 'target_email', 'detail'], wallet_entries: ['studio_id', 'kind'] }
  for (const [t, cols] of Object.entries(need)) {
    const have = schema.get(t)
    if (!have) throw new Refused(`table ${t} is missing.`)
    const missing = cols.filter(c => !have.includes(c))
    if (missing.length) throw new Refused(`${t} lacks ${missing.join(', ')}.`)
  }
  return version
}

// Delete order: a table whose foreign key names another table is emptied before it (evidence before facts, passages before
// documents, memberships before users and studios, projects before studios).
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

// The rows --apply deletes from a table, as SQL over the named parameters $p, $s, $u (JSON arrays of project, studio, user ids).
const inSet = (col, set) => `${q(col)} in (select value from json_each($${set}))`
function predicate(table, cols) {
  if (HISTORY.has(table)) return null
  const parts = []
  if (table === 'projects') parts.push(inSet('id', 'p'))
  if (table === 'studios') parts.push(inSet('id', 's'))
  if (table === 'users') parts.push(inSet('id', 'u'))
  const hasP = cols.includes('project_id'), hasS = cols.includes('studio_id'), hasU = cols.includes('user_id')
  if (hasP) parts.push(inSet('project_id', 'p'))
  if (OWNED.includes(table)) {
    // No project: the row's studio decides; no studio either: its user.
    const noProject = hasP ? `coalesce(project_id, '') = ''` : null
    if (hasS) parts.push([noProject, inSet('studio_id', 's')].filter(Boolean).join(' and '))
    if (hasU) parts.push([noProject, hasS && 'studio_id is null', inSet('user_id', 'u')].filter(Boolean).join(' and '))
  }
  return parts.length ? parts.map(p => `(${p})`).join(' or ') : null
}

// U, S, P: the users of the chosen groups with the app's guest/template shape, their studios, those studios' projects. A user in a
// chosen group by the dry run's query but not by the genuine rule (or the other way round) is a refusal.
function selection(d) {
  const c197 = prep(d, `${GROUP_CTE} select u.id, u.grp from u where u.grp in (select value from json_each(?)) order by u.id`).all(json(groups)).map(r => ({ ...r }))
  const genuine = prep(d, `${GENUINE_CTE} select gu.id, gu.grp from gu where gu.grp in (select value from json_each(?)) order by gu.id`).all(json(groups)).map(r => ({ ...r }))
  const problems = []
  const gIds = new Set(genuine.map(r => r.id)), cIds = new Map(c197.map(r => [r.id, r.grp]))
  for (const r of c197) if (!gIds.has(r.id)) problems.push(`user ${r.id} is ${r.grp} by the dry run's query but has not the shape the app writes for a guest or template (guest = 1, password 'guest', e-mail guest-|template-<its id's hex>@demo.invalid, or a non-genuine template is newer); never selected`)
  for (const r of genuine) if (!cIds.has(r.id)) problems.push(`user ${r.id} is ${r.grp} among genuine templates but ${cIds.get(r.id) ?? 'another group'} by the dry run's query (a 'template-…' account without the app's shape is newer); refused`)
  for (const r of genuine) if (cIds.has(r.id) && cIds.get(r.id) !== r.grp) problems.push(`user ${r.id} is ${r.grp} by the genuine rule but ${cIds.get(r.id)} by the dry run's query`)
  const U = genuine.map(r => r.id)
  const S = prep(d, `select distinct studio_id from memberships where user_id in (select value from json_each(?)) order by studio_id`).all(json(U)).map(r => r.studio_id)
  const P = prep(d, `select id from projects where studio_id in (select value from json_each(?)) order by id`).all(json(S)).map(r => r.id)
  for (const x of [...U, ...S, ...P]) if (!ID.test(x)) problems.push(`id ${JSON.stringify(x)} is not of the shape <prj|std|usr>_<16 hex>`)
  const params = { p: json(P), s: json(S), u: json(U) }
  return { selected: genuine, U, S, P, params, problems, usersSha: idsHash(U), selectionSha: idsHash([...U, ...S, ...P]) }
}

// The cheap checks (index or small tables): run in the read and again under the lock.
function cheapProblems(d, schema, sel) {
  const out = []
  const { params } = sel
  for (const m of prep(d, `select studio_id, user_id from memberships where studio_id in (select value from json_each($s)) and user_id not in (select value from json_each($u)) order by studio_id, user_id`).all(params))
    out.push(`studio ${m.studio_id} has a member outside the selection (${m.user_id}); a studio with someone else in it is never removed`)
  for (const s of prep(d, `select id from studios where id in (select value from json_each($s)) and stripe_customer_id is not null`).all(params))
    out.push(`studio ${s.id} has a Stripe customer; billing is not test data`)
  for (const [t, c] of NOT_TEST) {
    if (!schema.get(t)?.includes(c)) continue
    const n = prep(d, `select count(*) n from ${q(t)} where ${q(c)} in (select value from json_each($${c === 'studio_id' ? 's' : 'u'}))`).get(params).n
    if (n) out.push(`${n} ${t} row(s) name a selected ${c === 'studio_id' ? 'studio' : 'user'} (${c}); billing and admin invites are not test data`)
  }
  for (const w of prep(d, `select kind, count(*) n from wallet_entries where studio_id in (select value from json_each($s)) and kind not in (select value from json_each($k)) group by kind`).all({ ...params, k: json(SPENDS) }))
    out.push(`${w.n} wallet_entries of kind ${w.kind} in a selected studio; only usage (${SPENDS.join(', ')}) is removed`)
  return out
}

// The read (one read transaction, no lock): per table the rowids to delete, rows of a selected user or studio outside the
// selection, rows of a selected project billed to another studio, and the full reference scan.
function readPlan(d, schema, sel) {
  const problems = [...sel.problems, ...cheapProblems(d, schema, sel)]
  const tables = new Map()
  for (const [t, cols] of schema) {
    const where = predicate(t, cols)
    const rows = where ? prep(d, `select rowid as r from ${q(t)} where ${where} order by rowid`).all(sel.params).map(r => r.r) : []
    tables.set(t, { where, rows })
    // A row of a selected project billed or booked to a studio outside the selection (a project moved between studios keeps its
    // earlier calls on the old studio's bill): another studio's ledger is never removed, so the run is refused.
    if (where && !HISTORY.has(t) && cols.includes('project_id') && cols.includes('studio_id')) {
      const n = prep(d, `select count(*) n from ${q(t)} where ${inSet('project_id', 'p')} and coalesce(studio_id, '') <> '' and studio_id not in (select value from json_each($s))`).get(sel.params).n
      if (n) problems.push(`${n} ${t} row(s) of a selected project are recorded for a studio outside the selection (studio_id: that studio's usage and bill); another studio's rows are never removed`)
    }
    // A selected user's or studio's row this tool keeps (another studio's wallet, claim, add-on request, call…): refused.
    if (where && !HISTORY.has(t) && OWNED.includes(t)) {
      const own = [cols.includes('studio_id') && inSet('studio_id', 's'), cols.includes('user_id') && inSet('user_id', 'u')].filter(Boolean)
      const n = prep(d, `select count(*) n from ${q(t)} where (${own.join(' or ')}) and not coalesce(${where}, 0)`).get(sel.params).n
      if (n) problems.push(`${n} ${t} row(s) of a selected user or studio belong to a studio or project outside the selection; nothing of another studio is removed`)
    }
  }
  const ids = new Set([...sel.U, ...sel.S, ...sel.P])
  const hits = scan(d, schema, ids, tables, sel.params)
  problems.push(...hitLines(hits, 'kept'))
  return { tables, problems, files: projectFiles(sel.P), perGroup: perGroup(d, sel) }
}
const hitLines = (hits, what) => [...hits.slice(0, 50).map(h => `${h.table}.${h.column} rowid ${h.rowid} (${what}) names ${h.ids.join(', ')}`),
  ...(hits.length > 50 ? [`… and ${hits.length - 50} more rows naming a removed id`] : [])]

// Per selected group: users, studios, projects (the audit detail; counts only).
function perGroup(d, sel) {
  const out = {}
  for (const g of groups) {
    const us = sel.selected.filter(r => r.grp === g).map(r => r.id)
    const ss = prep(d, `select distinct studio_id from memberships where user_id in (select value from json_each(?))`).all(json(us)).map(r => r.studio_id).filter(s => sel.S.includes(s))
    const ps = prep(d, `select count(*) n from projects where studio_id in (select value from json_each(?))`).get(json(ss)).n
    out[g] = { users: us.length, studios: ss.length, projects: ps }
  }
  return out
}

// A value's removed ids: every exact 20-character occurrence; a value holding a backslash that parses as JSON is also searched
// decoded (every string and key, nested JSON strings too), since JSON may write an id with escapes ("prj_…").
function idsIn(v, ids, found = new Set(), depth = 0) {
  for (const p of PREFIXES) for (let at = v.indexOf(p); at !== -1; at = v.indexOf(p, at + 1)) if (ids.has(v.substr(at, 20))) found.add(v.substr(at, 20))
  if (depth > 4 || !v.includes('\\') || !'[{"'.includes(v.trimStart()[0])) return found
  let parsed
  try { parsed = JSON.parse(v) } catch { return found }
  const walk = (x) => {
    if (typeof x === 'string') idsIn(x, ids, found, depth + 1)
    else if (Array.isArray(x)) x.forEach(walk)
    else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { idsIn(k, ids, found, depth + 1); walk(y) }
  }
  walk(parsed)
  return found
}
// Kept rows (outside the history tables and the rows --apply deletes), every column as text, for any removed id.
function scan(d, schema, ids, tables, params) {
  if (!ids.size) return []
  const out = []
  for (const [table, columns] of schema) {
    if (HISTORY.has(table)) continue
    const cols = columns.map(c => `cast(t.${q(c)} as text)`)
    const where = tables?.get(table)?.where
    // coalesce: a row whose keys are NULL reads NULL under the delete rule; it is kept, so it is scanned.
    const stmt = prep(d, `select t.rowid as "rowid:", ${cols.map((c, i) => `${c} as "c${i}"`).join(', ')} from ${q(table)} t
      where ${where ? `not coalesce(${where}, 0) and ` : ''}(${cols.map(c => `instr(${c}, 'prj_') > 0 or instr(${c}, 'std_') > 0 or instr(${c}, 'usr_') > 0 or instr(${c}, '\\') > 0`).join(' or ')})`)
    for (const row of stmt.iterate(params)) {
      columns.forEach((column, i) => {
        const v = row[`c${i}`]
        if (v == null) return
        const found = idsIn(v, ids)
        if (found.size) out.push({ table, column, rowid: row['rowid:'], ids: [...found] })
      })
    }
  }
  return out
}

// The files of the removed projects: .data/<dir>/<project id>/ (counts of files in each).
function projectFiles(P) {
  const out = []
  for (const dir of FILE_DIRS)
    for (const p of P) {
      if (!ID.test(p)) continue
      const path = join(dataDir, dir, p)
      if (existsSync(path)) out.push({ dir, project: p, path, files: countFiles(path) })
    }
  return out
}
function countFiles(path) {
  if (!statSync(path).isDirectory()) return 1
  return readdirSync(path, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(join(path, e.name)) : 1), 0)
}

function showGroups(d, label) {
  line(`${label} (the c197 dry run's query):`)
  const rows = prep(d, GROUP_REPORT).all()
  const cols = ['users', 'studios', 'projects', 'model_calls', 'mock_calls', 'facts', 'doc_versions', 'audit_events']
  line(`  ${'group'.padEnd(16)}${cols.map(c => c.padStart(14)).join('')}`)
  for (const r of rows) line(`  ${r.grp.padEnd(16)}${cols.map(c => String(r[c]).padStart(14)).join('')}`)
  for (const s of SAFETY) {
    const r = prep(d, s).get()
    line(`  ${Object.entries(r).map(([k, v]) => (k === 'check_name' ? v : `${k} ${v}`)).join('  ')}`)
  }
  return Object.fromEntries(rows.map(r => [r.grp, { ...r }]))
}

function showPlan(sel, plan, d) {
  line(`Groups selected: ${groups.join(', ')}`)
  for (const [g, c] of Object.entries(plan.perGroup)) line(`  ${g.padEnd(16)} ${c.users} users, ${c.studios} studios, ${c.projects} projects`)
  const names = prep(d, `select name, count(*) n from projects where id in (select value from json_each(?)) group by name order by n desc, name`).all(json(sel.P))
  line(`Projects by name: ${names.map(r => `"${r.name}" ${r.n}`).join(', ') || 'none'}`)
  line(`users_sha256 ${sel.usersSha}`)
  line(`selection_sha256 ${sel.selectionSha} (users, studios and projects)${expectSha ? (sel.selectionSha === expectSha ? ' (equals --expect-sha256)' : ' (DIFFERS from --expect-sha256)') : ''}`)
  line(`Would delete (per table; audit_events and admin_audit are kept):`)
  for (const [t, x] of [...plan.tables].filter(([, x]) => x.rows.length).sort(([a], [b]) => a.localeCompare(b))) line(`  ${t.padEnd(22)} ${String(x.rows.length).padStart(8)}`)
  line(`Would delete files of the removed projects after the commit: ${plan.files.reduce((n, f) => n + f.files, 0)} file(s) in ${plan.files.length} folder(s)${plan.files.length ? ` (${FILE_DIRS.map(dir => `${dir} ${plan.files.filter(f => f.dir === dir).length}`).join(', ')})` : ''} under ${dataDir}`)
  line('Would insert 1 admin_audit row test_data.removed')
}

function expectProblems(sel) {
  const out = []
  if (expectUsers !== undefined && sel.U.length !== expectUsers) out.push(`found ${sel.U.length} users to remove, --expect-users ${expectUsers}`)
  if (expectProjects !== undefined && sel.P.length !== expectProjects) out.push(`found ${sel.P.length} projects to remove, --expect-projects ${expectProjects}`)
  if (expectSha && sel.selectionSha !== expectSha) out.push(`the users, studios and projects are not the set the dry run listed: selection_sha256 ${sel.selectionSha}, expected ${expectSha}; run the dry run again`)
  return out
}
// Users and projects of every group never removed (projects of a studio one of the group's users is a member of): read before the
// lock and after the commit, where they may only have grown (the live server keeps making guests and accounts). Under the lock the
// users and projects totals must drop by exactly |U| and |P|.
const keptCounts = d => Object.fromEntries(prep(d, `${GROUP_CTE}, sg as (select distinct m.studio_id, u.grp from u join memberships m on m.user_id = u.id)
  select g.grp, (select count(*) from u where u.grp = g.grp) users, (select count(*) from projects p where p.studio_id in (select studio_id from sg where sg.grp = g.grp)) projects
  from (select value grp from json_each(?)) g`).all(json(NEVER)).map(r => [r.grp, { users: r.users, projects: r.projects }]))
const showKept = k => NEVER.map(g => `${g} ${k[g].users} users / ${k[g].projects} projects`).join(', ')

const ATTEMPTS = 5 // reads before giving up when other connections keep committing between the read and the lock

// The full read in one read transaction (one snapshot), with `pragma data_version` taken just before it: the lock compares it.
function fullRead(d, schema) {
  const version = prep(d, 'pragma data_version').get().data_version
  d.exec('begin')
  try {
    const t0 = Date.now()
    const read = selection(d)
    const plan = readPlan(d, schema, read)
    const keptBefore = apply ? keptCounts(d) : null
    return { version, read, plan, keptBefore, ms: Date.now() - t0 }
  } finally {
    d.exec('commit')
  }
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
  showGroups(d, 'Groups now')
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const { version: version0, read, plan, keptBefore, ms: readMs } = fullRead(d, schema)
    line(`Read and reference scan${attempt > 1 ? ` (attempt ${attempt})` : ''}: ${readMs} ms`)
    showPlan(read, plan, d)
    if (!read.U.length && !read.problems.length) {
      d.close()
      line(apply ? 'REFUSED (nothing changed): nothing to remove (no user in the selected groups); no audit row written.' : 'Nothing to remove: no user in the selected groups.')
      return apply ? 1 : 0
    }
    const problems = [...plan.problems, ...expectProblems(read)]
    if (problems.length) {
      d.close()
      line(`REFUSED (nothing changed${apply ? '' : ', dry run'}): ${problems.length} problem(s):\n${problems.map(m => `  - ${m}`).join('\n')}`)
      return 1
    }
    if (!apply) {
      d.close()
      line(`Dry run clean. Apply with: --groups ${groups.join(',')} --expect-users ${read.U.length} --expect-projects ${read.P.length} --expect-sha256 ${read.selectionSha} --apply --actor "<who runs it>"`)
      return 0
    }
    const r = applyOnce(d, schema, read, plan, version0)
    if (r === 'changed') {
      line(`The database changed between the read and the lock (another connection committed); rolled back, nothing changed${attempt < ATTEMPTS ? '; reading again' : ''}.`)
      continue
    }
    d.close()
    return r === 'committed' ? afterCommit(schema, read, plan, keptBefore) : 1
  }
  d.close()
  line(`REFUSED (nothing changed): the database kept changing between the read and the lock (${ATTEMPTS} attempts); run again.`)
  return 1
}

// One short `begin immediate` transaction, cheap work only (indexes, small tables, rowids). If another connection committed since
// the read began (`pragma data_version` differs), the read may be stale: roll back before anything is deleted ('changed').
// Else the read is exact under the lock: the selection and its cheap checks again, the deletes by rowid (each still matching its
// rule; counts must equal the read), the users and projects totals drop by exactly |U| and |P|, one admin_audit row, commit.
function applyOnce(d, schema, read, plan, version0) {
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
    const sel = step('selection', () => selection(d))
    const again = [...sel.problems, ...expectProblems(sel), ...step('checks', () => cheapProblems(d, schema, sel))]
    if (again.length) throw new Refused(`${again.length} problem(s):\n${again.map(m => `  - ${m}`).join('\n')}`)
    if (json([...sel.U, ...sel.S, ...sel.P]) !== json([...read.U, ...read.S, ...read.P])) throw new Refused('the selection changed since the read; run it again')
    const totals = () => prep(d, 'select (select count(*) from users) users, (select count(*) from projects) projects').get()
    const totalsBefore = step('totals', totals)
    const deleted = {}
    for (const t of deleteOrder(d, [...plan.tables].filter(([, x]) => x.rows.length).map(([t]) => t))) {
      const x = plan.tables.get(t)
      const n = step(`delete ${t}`, () => prep(d, `delete from ${q(t)} where rowid in (select value from json_each($rows)) and (${x.where})`).run({ ...sel.params, rows: json(x.rows) }).changes)
      if (n !== x.rows.length) throw new Refused(`${t}: deleted ${n}, read ${x.rows.length} (rows changed since the read); run it again`)
      deleted[t] = n
    }
    const totalsAfter = step('totals', totals)
    if (totalsAfter.users !== totalsBefore.users - sel.U.length || totalsAfter.projects !== totalsBefore.projects - sel.P.length)
      throw new Refused(`users ${totalsBefore.users} → ${totalsAfter.users}, projects ${totalsBefore.projects} → ${totalsAfter.projects}; expected exactly ${sel.U.length} and ${sel.P.length} fewer`)
    const detail = { groups: plan.perGroup, tables: Object.fromEntries(Object.entries(deleted).sort(([a], [b]) => a.localeCompare(b))),
      files: plan.files.reduce((n, f) => n + f.files, 0), users_sha256: sel.usersSha, selection_sha256: sel.selectionSha }
    prep(d, 'insert into admin_audit (id, at, actor, via, ip, action, target_email, detail) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(`adm_${randomBytes(8).toString('hex')}`, new Date().toISOString(), actor, 'api', null, 'test_data.removed', null, JSON.stringify(detail))
    d.exec('commit')
    line(`Committed (write lock held ${ms(t1)}): admin_audit test_data.removed ${JSON.stringify(detail)}`)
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
function afterCommit(schema, sel, plan, keptBefore) {
  const left = []
  let removedFiles = 0
  for (const f of plan.files) {
    try {
      rmSync(f.path, { recursive: true, force: true })
      removedFiles += f.files
    } catch (e) {
      left.push(`${f.path} (${e.code ?? e.message})`)
    }
  }
  line(`Deleted ${removedFiles} file(s) in ${plan.files.length - left.length} of ${plan.files.length} project folder(s).`)
  if (left.length) line(`FOLDERS LEFT (${left.length}; remove them by hand, the database rows are gone):\n${left.map(l => `  - ${l}`).join('\n')}`)
  let r
  try {
    r = open(true)
    const after = showGroups(r, 'Groups after')
    const hits = scan(r, schema, new Set([...sel.U, ...sel.S, ...sel.P]), new Map(), {})
    const keptNow = keptCounts(r)
    const zero = groups.every(g => after[g].users === 0 && after[g].studios === 0 && after[g].projects === 0)
    // Read just before the lock and now (the live server may have added guests or accounts since): growth only.
    const kept = NEVER.every(g => keptNow[g].users >= keptBefore[g].users && keptNow[g].projects >= keptBefore[g].projects)
    line(`Never removed, before the lock: ${showKept(keptBefore)}; now: ${showKept(keptNow)}`)
    line(`Reference scan after commit: ${hits.length} row(s) outside ${[...HISTORY].join(', ')} name a removed id${hits.length ? `:\n${hitLines(hits, 'left').map(m => `  - ${m}`).join('\n')}` : ''}`)
    const ok = zero && kept && !hits.length && !left.length
    line(ok ? `OK: the selected groups are 0; ${NEVER.join(', ')} kept; no row outside the audit tables names a removed id.` : 'FAILED after the commit (the removal is committed; see above for what is left).')
    return ok ? 0 : 3
  } catch (e) {
    line(`FAILED after the commit (the removal is committed): ${e.message}`)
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
