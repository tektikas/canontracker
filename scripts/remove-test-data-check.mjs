// Offline check of scripts/ops/remove-test-data.mjs (c198: remove the PM's smoke guests from production).
// A throwaway database with the app's real schema (useDb() in a temp folder: SCHEMA plus every column added in place), holding:
// two marked smoke guests (an extraction smoke: smoke-<n>.md titled "Smoke 2026-…" in its Sherlock demo; a research smoke: the
// exact Baker Street question), an unmarked guest (near misses of both markers), an old and a newest guest template, and a
// customer studio with smoke-notes.md "Smoke test plan", a document and a research note carrying the exact smoke markers, a
// sample load's mock:recorded-fixtures model calls, billing and wallet rows. Every demo project gets the three demo projects'
// names; every table with a project_id gets rows in every project (the app's own shapes for the main tables, the rest filled
// column by column); files under .data/{portraits,originals,recordings}/<project>/ for every project.
// Asserts: the tool's group definition is the c197 dry run's, word for word; every refusal (a never-removed group, unknown group,
// missing/wrong --expect-*, a customer in a smoke studio, a selected user that is no guest, an unknown schema version, a kept row
// naming a removed id, billing or a top-up in a smoke studio, a write lock not had within 5 s, a selected project's call billed to
// another studio, a commit between the read and the lock that names a removed id (re-read, then refused), a database that changes
// between every read and the lock) changes nothing (every row of every table, every file); the dry run changes nothing; --apply removes exactly the rows naming the selected users, studios and
// projects and their files, leaves every other row of every table byte-identical (customer, unmarked guest, both templates,
// audit_events, admin_audit plus its one new row), no remaining row outside the audit tables names a removed id; the dry run's
// group query reads 0 for the selected groups after, customer users and projects unchanged; a second --apply is "nothing to
// remove" (exit 1, no audit row); then --groups template_old removes the old template and keeps the newest, after an unrelated
// commit between the read and the lock (one re-read) and with a folder it can't remove (exit 3, folders named).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { killOnExit, tempDir } from './lib/temp-dir.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tool = join(root, 'scripts/ops/remove-test-data.mjs')
const dir = tempDir('remove-test-data-check-')
mkdirSync(join(dir, '.data'))
process.chdir(dir)
Object.assign(globalThis, { INTERRUPTED: 'Interrupted by a restart' }) // a Nitro auto-import db.ts reads
const { useDb, SCHEMA_VERSION } = await import('../server/utils/db.ts')
const db = useDb()
const file = join(dir, '.data/storybible.db')
const data = join(dir, '.data')

// The c197 dry run's group query, word for word (the tool must define the groups the same way).
const DRY_RUN_U = `with u as (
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
const DRY_RUN = `${DRY_RUN_U},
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
const QUESTION = 'In what year did the Metropolitan Railway station at Baker Street in London open? Cite a source page.'
assert.ok(readFileSync(tool, 'utf8').includes(DRY_RUN_U), 'the tool defines the groups exactly as the c197 dry run')
assert.ok(readFileSync(tool, 'utf8').includes(DRY_RUN.slice(DRY_RUN_U.length)), 'the tool reports with the c197 dry run query')

// --- The fixture ------------------------------------------------------------------------------------------------------------
let seq = 0
const hex = () => (++seq).toString(16).padStart(16, '0')
const id = p => `${p}_${hex()}`
const at = (day = 5, m = 0) => new Date(Date.UTC(2026, 11, day, 9, m)).toISOString()
const ins = (sql, ...v) => db.prepare(sql).run(...v)
const columns = t => db.prepare(`pragma table_info("${t}")`).all()
const allTables = () => db.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`).all().map(r => r.name)

// A user, a studio they own, as the app inserts them (guest.post.ts, guest.ts buildTemplate, signup).
// A guest: guest = 1, password 'guest', e-mail guest-<its id's hex>@demo.invalid; a template the same with template-.
function account({ email, guest = 0, template = false, created = at(), name = guest ? 'Guest' : 'Owner' }) {
  const u = id('usr'), s = id('std')
  ins(`insert into users (id, email, name, password_hash, created_at, guest, last_seen_release) values (?, ?, ?, ?, ?, ?, '1.0.18')`, u, email ?? `${template ? 'template' : guest ? 'guest' : 'x'}-${u.slice(4)}@demo.invalid`, name, guest ? 'guest' : 'scrypt$x', created, guest)
  ins('insert into studios (id, name, created_by, created_at) values (?, ?, ?, ?)', s, guest ? 'Demo studio' : `${name}’s studio`, u, created)
  ins(`insert into memberships values (?, ?, 'owner', ?)`, s, u, created)
  return { u, s, projects: [] }
}
const FILE_SUBS = ['portraits', 'originals', 'recordings']
const DEMO = ['Broken Tide (demo)', 'The Ashbell Pass (demo)', 'Sherlock Holmes (demo)']

// A project with the rows a sample load and a few clicks leave (documents, passages, facts, evidence, critic opinions, mock model
// calls, audit events, an entity, a conversation), then one row in every other table with a project_id.
function project(acc, name, { docs = [['S01.md', 'Scene one']], research = [], live = false } = {}) {
  const p = id('prj')
  ins('insert into projects (id, studio_id, name, created_at) values (?, ?, ?, ?)', p, acc.s, name, at())
  acc.projects.push(p)
  ins('update users set last_project_id = ? where id = ?', p, acc.u)
  let firstDoc, firstPassage, firstFact
  for (const [filename, title] of docs) {
    const d = id('doc'), text = `${title}: Watson walks to Baker Street at dawn.\n\nHolmes waits.`
    ins(`insert into documents (id, title, filename, name, kind, sha256, version, content, imported_at, project_id, origin, created_by, kind_source) values (?, ?, ?, ?, 'scene', ?, 1, ?, ?, ?, 'import', ?, 'name')`,
      d, title, filename, filename, createHash('sha256').update(text).digest('hex'), text, at(), p, acc.u)
    const pas = text.split('\n\n').map((t, i) => {
      const x = id('pas')
      ins('insert into passages (id, document_id, ordinal, start_line, end_line, text, project_id) values (?, ?, ?, ?, ?, ?, ?)', x, d, i, i * 2 + 1, i * 2 + 1, t, p)
      return x
    })
    const f = id('fact')
    ins(`insert into facts (id, kind, subject, predicate, object, statement, status, confidence, origin, model_id, created_at, project_id, subject_type, object_type) values (?, 'event', 'Watson', 'located_at', 'Baker Street', 'Watson is at Baker Street.', 'pending', 0.8, 'model:extract-v9', 'mock:recorded-fixtures', ?, ?, 'character', 'location')`, f, at(), p)
    ins('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, project_id) values (?, ?, ?, ?, ?, 1, ?)', id('ev'), f, d, pas[0], 'Watson walks to Baker Street', p)
    ins(`insert into critic_opinions (id, fact_id, verdict, reason, explanation, seen, canon_seen, model_id, prompt_version, created_at, project_id) values (?, ?, 'keep', 'supported', 'Reads as stated.', ?, '', 'mock:recorded-fixtures', 'critic-v4', ?, ?)`, id('crit'), f, `seen-${f}`, at(), p)
    ins(`insert into model_calls (id, purpose, model_id, prompt_version, target_type, target_id, input_refs, input, status, latency_ms, output_summary, created_at, project_id, studio_id, user_id, usage_source, cost_usd, units, unit_kind) values (?, 'extract', 'mock:recorded-fixtures', 'extract-v9', 'document', ?, ?, ?, 'ok', 0, '1 candidate', ?, ?, ?, ?, 'replay', 0, 0, 'tokens')`,
      id('trc'), d, JSON.stringify([d]), text.slice(0, 40), at(), p, acc.s, acc.u)
    ins('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)', id('aud'), 'candidate.created', 'fact', f, acc.u, JSON.stringify({ document_id: d }), at(), p)
    firstDoc ??= d
    firstPassage ??= pas[0]
    firstFact ??= f
  }
  for (const question of research)
    ins(`insert into research_notes (id, question, answer, verdict, why, claims, sources, calculations, searches, model_id, prompt_version, recorded, created_by, created_at, project_id) values (?, ?, '1863.', 'established', 'A cited page says so.', '[]', '[]', '[]', '[]', 'muse-spark-1.3', 'research-v2', 0, ?, ?, ?)`, id('rsn'), question, acc.u, at(), p)
  if (live) ins(`insert into model_calls (id, purpose, model_id, prompt_version, target_type, target_id, input_refs, status, latency_ms, created_at, project_id, studio_id, user_id, usage_source, cost_usd, input_tokens, output_tokens, units, unit_kind) values (?, 'research', 'muse-spark-1.3', 'research-v2', 'research', ?, '[]', 'ok', 2000, ?, ?, ?, ?, 'provider', 0.01, 1200, 300, 1500, 'tokens')`, id('trc'), p, at(), p, acc.s, acc.u)
  ins('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)', id('aud'), 'sample.loaded', 'project', p, acc.u, JSON.stringify({ set: name }), at(), p)
  ins(`insert into entities (id, name, analysis_name, kind, summary, aliases, fields, origin, created_at, updated_at, project_id) values (?, 'Watson', 'Watson', 'character', '', '[]', '{}', 'manual', ?, ?, ?)`, id('ent'), at(), at(), p)
  const cnv = id('cnv')
  ins(`insert into conversations (id, title, mode, created_by, created_at, updated_by, updated_at, project_id) values (?, 'Where is Watson?', 'canon', ?, ?, ?, ?, ?)`, cnv, acc.u, at(), acc.u, at(), p)
  ins(`insert into messages (id, conversation_id, role, author_id, mode, text, parts, created_at, project_id) values (?, ?, 'assistant', ?, 'canon', 'At Baker Street.', ?, ?, ?)`, id('msg'), cnv, acc.u,
    JSON.stringify([{ type: 'canon', status: 'supported', fact_ids: [firstFact], project_id: p }]), at(), p)
  // Every other table with a project_id: one row, every required column filled (ids of this project where a column names one).
  const firstChg = id('chg')
  ins(`insert into changes (id, target_fact_id, before_statement, proposed_statement, rationale, status, created_at, project_id) values (?, ?, 'a', 'b', 'r', 'applied', ?, ?)`, firstChg, firstFact, at(), p)
  const known = { user_id: acc.u, created_by: acc.u, author_id: acc.u, decided_by: acc.u, document_id: firstDoc, passage_id: firstPassage, fact_id: firstFact, published_fact_id: firstFact, new_fact_id: firstFact, change_id: firstChg, conversation_id: cnv, studio_id: acc.s }
  for (const t of allTables()) {
    const cols = columns(t)
    if (t === 'audit_events' || !cols.some(c => c.name === 'project_id')) continue
    if (db.prepare(`select count(*) n from "${t}" where project_id = ?`).get(p).n) continue
    const row = { project_id: p }
    for (const c of cols) {
      if (c.name in row) continue
      if (c.name === 'id') row.id = id(t.replace(/[^a-z]/g, '').slice(0, 4))
      else if (c.name in known) row[c.name] = known[c.name]
      else if (c.notnull && c.dflt_value == null) row[c.name] = /_at$/.test(c.name) ? at() : /int|real/i.test(c.type) ? 0 : /^(path|evidence_ids|impact|results|claims|sources|facts|aliases|options)$/.test(c.name) ? '[]' : `x${++seq}`
    }
    const names = Object.keys(row)
    ins(`insert into "${t}" (${names.map(n => `"${n}"`).join(', ')}) values (${names.map(() => '?').join(', ')})`, ...names.map(n => row[n]))
  }
  // Files the app keeps per project.
  for (const sub of ['portraits', 'originals', 'recordings']) {
    mkdirSync(join(data, sub, p, 'nested'), { recursive: true })
    writeFileSync(join(data, sub, p, `${sub}.bin`), p)
    writeFileSync(join(data, sub, p, 'nested', 'x.bin'), p)
  }
  return p
}
// A demo studio: the three demo projects (the guest copy), with extra documents/research on the Sherlock one.
function demo(acc, sherlock = {}) {
  for (const n of DEMO) project(acc, n, n.startsWith('Sherlock') ? { ...sherlock, live: true } : {})
  return acc
}

const templateOld = demo(account({ template: true, guest: 1, created: at(1) }))
const templateNew = demo(account({ template: true, guest: 1, created: at(5) }))
const smokeX = demo(account({ guest: 1 }), { docs: [['S01.md', 'Scene one'], ['smoke-1764930000.md', 'Smoke 2026-12-05 10:00 extraction']] })
const smokeR = demo(account({ guest: 1 }), { research: [QUESTION] })
// Near misses: a smoke-named file with an ordinary title, a smoke title on another file name, the question without its tail.
const unmarked = demo(account({ guest: 1 }), { docs: [['smoke-1.md', 'Smoke test'], ['notes.md', 'Smoke 2026-12-05 run']], research: [QUESTION.replace(' Cite a source page.', '')] })
const customer = account({ email: 'owner@studio.test', name: 'Owner' })
const custProject = project(customer, 'Lantern Row (sample)', { docs: [['smoke-notes.md', 'Smoke test plan'], ['smoke-7.md', 'Smoke 2026-12-01 run']], research: [QUESTION], live: true })
project(customer, 'My novel', { docs: [['chapter-1.md', 'Chapter one']] })
const colleague = account({ email: 'writer@studio.test', name: 'Writer' })
ins(`insert into memberships values (?, ?, 'editor', ?)`, customer.s, colleague.u, at())
// Customer-only rows the tool must keep: an e-mail token, the Free allowance claim, wallet usage, a Stripe subscription.
ins('insert into email_tokens (id, user_id, email, token_hash, created_at, expires_at) values (?, ?, ?, ?, ?, ?)', id('etk'), customer.u, 'owner@studio.test', 'h'.repeat(64), at(), at(7))
ins('insert into password_resets (id, user_id, email, token_hash, created_at, expires_at) values (?, ?, ?, ?, ?, ?)', id('pwr'), customer.u, 'owner@studio.test', 'p'.repeat(64), at(), at(1))
ins('insert into trial_claims values (?, ?, ?, ?)', 'c'.repeat(64), customer.s, customer.u, at())
ins(`insert into wallet_entries (id, studio_id, kind, amount_usd, cost_usd, period_start, model_call_id, user_id, created_at) values (?, ?, 'allowance_spend', 0, 0.01, ?, null, ?, ?)`, id('wal'), customer.s, at(1), customer.u, at())
ins(`insert into subscriptions (id, studio_id, customer_id, plan, status, price_id, current_period_start, current_period_end, created_at, updated_at) values ('sub_customer', ?, 'cus_customer', 'team', 'active', 'price_x', ?, ?, ?, ?)`, customer.s, at(1), at(30), at(), at())
// A smoke guest's own rows outside its projects: an e-mail token, a password reset, a claim, wallet usage, a model call outside a project.
ins('insert into email_tokens (id, user_id, email, token_hash, created_at, expires_at) values (?, ?, ?, ?, ?, ?)', id('etk'), smokeX.u, 'guest@demo.invalid', 'g'.repeat(64), at(), at(7))
ins('insert into password_resets (id, user_id, email, token_hash, created_at, expires_at) values (?, ?, ?, ?, ?, ?)', id('pwr'), smokeX.u, 'guest@demo.invalid', 'q'.repeat(64), at(), at(1))
ins('insert into trial_claims values (?, ?, ?, ?)', 'd'.repeat(64), smokeX.s, smokeX.u, at())
ins(`insert into wallet_entries (id, studio_id, kind, amount_usd, cost_usd, period_start, user_id, created_at) values (?, ?, 'credit_spend', -0.01, 0.01, ?, ?, ?)`, id('wal'), smokeR.s, at(1), smokeR.u, at())
ins(`insert into model_calls (id, purpose, model_id, prompt_version, target_type, target_id, input_refs, status, latency_ms, created_at, project_id, studio_id, user_id, usage_source) values (?, 'answer', 'mock:recorded-fixtures', 'answer-v5', 'qa', 'x', '[]', 'ok', 0, ?, '', ?, ?, 'replay')`, id('trc'), at(), smokeR.s, smokeR.u)
// System rows: a model test outside any studio, the operator's earlier admin_audit, site settings.
ins(`insert into model_calls (id, purpose, model_id, prompt_version, target_type, target_id, input_refs, status, latency_ms, created_at, project_id, usage_source) values (?, 'answer', 'mock:recorded-fixtures', 'model-test-v1', 'model_test', 'answer', '[]', 'ok', 0, ?, '', 'replay')`, id('trc'), at())
ins(`insert into admin_audit values (?, ?, 'probe', 'api', null, 'user.disabled', 'someone@studio.test', '{}')`, id('adm'), at())
ins(`insert into site_settings values ('plan.free.seats', '3', ?, ?)`, customer.u, at())

const REMOVED = { users: [smokeX.u, smokeR.u], studios: [smokeX.s, smokeR.s], projects: [...smokeX.projects, ...smokeR.projects] }
const REMOVED_TEMPLATE = { users: [templateOld.u], studios: [templateOld.s], projects: templateOld.projects }
const sha = ids => createHash('sha256').update([...ids].sort().join('\n')).digest('hex')
const selectionSha = r => sha([...r.users, ...r.studios, ...r.projects])

// --- Helpers --------------------------------------------------------------------------------------------------------------------
const run = (...a) => {
  const r = spawnSync(process.execPath, [tool, '--db', file, ...a], { encoding: 'utf8' })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}
const peek = fn => { const d = new DatabaseSync(file, { readOnly: true, timeout: 5000 }); try { return fn(d) } finally { d.close() } }
const val = v => (v instanceof Uint8Array ? `blob:${Buffer.from(v).toString('hex')}` : v)
// Every row of every table, keyed by table, each row as JSON (rowid included).
const dump = () => peek(d => Object.fromEntries(d.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`).all()
  .map(({ name }) => [name, d.prepare(`select rowid as "rowid:", * from "${name}" order by rowid`).all().map(r => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, val(v)]))))])))
const listFiles = (p = data) => readdirSync(p, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? listFiles(join(p, e.name)) : [join(p, e.name)]))
  .filter(f => !/storybible\.db/.test(f)).sort()
const snapshot = () => ({ rows: dump(), files: listFiles() })
const groupsNow = () => Object.fromEntries(peek(d => d.prepare(DRY_RUN).all()).map(r => [r.grp, { ...r }]))
const unchanged = (label, before) => {
  const after = snapshot()
  assert.deepEqual(after.files, before.files, `${label}: files unchanged`)
  for (const t of Object.keys(before.rows)) assert.deepEqual(after.rows[t], before.rows[t], `${label}: ${t} unchanged`)
  assert.deepEqual(Object.keys(after.rows), Object.keys(before.rows), `${label}: tables unchanged`)
}
const refused = (label, a, pattern, code = 1) => {
  const before = snapshot()
  const r = run(...a)
  assert.equal(r.code, code, `${label}: exit ${code}\n${r.out}`)
  if (pattern) assert.match(r.out, pattern, `${label}: says why\n${r.out}`)
  unchanged(label, before)
  console.log(`ok - refused: ${label}`)
  return r
}
const expectArgs = (out) => {
  const m = /--expect-users (\d+) --expect-projects (\d+) --expect-sha256 ([0-9a-f]{64})/.exec(out)
  assert.ok(m, `the dry run prints the --expect-* to apply with\n${out}`)
  return { users: m[1], projects: m[2], sha: m[3] }
}
// Rows (outside the audit tables) holding any of the ids anywhere, as a substring of any column.
const naming = (rows, ids) => Object.fromEntries(Object.entries(rows).filter(([t]) => t !== 'audit_events' && t !== 'admin_audit')
  .map(([t, rs]) => [t, rs.filter(r => ids.some(x => r.includes(x)))]).filter(([, rs]) => rs.length))

// --- Before anything: the groups as the dry run reads them --------------------------------------------------------------------
// Imported here, after the fixture: the lead review's harness reuses the fixture above with its own imports of these.
const { spawn } = await import('node:child_process')
const { chmodSync } = await import('node:fs')
const g0 = groupsNow()
assert.deepEqual(Object.fromEntries(Object.entries(g0).map(([g, r]) => [g, [r.users, r.studios, r.projects]])), {
  smoke_extract: [1, 1, 3], smoke_research: [1, 1, 3], template_old: [1, 1, 3], template_newest: [1, 1, 3], guest_unmarked: [1, 1, 3], customer: [2, 2, 2],
}, 'the fixture lands in the dry run groups as designed')
assert.ok(g0.customer.mock_calls > 0, 'the customer sample load has mock:recorded-fixtures calls')

// --- Usage and refusals -----------------------------------------------------------------------------------------------------
refused('template_newest is never removed', ['--groups', 'template_newest'], /never removed/)
refused('guest_unmarked is never removed', ['--groups', 'smoke_extract,guest_unmarked'], /never removed/)
refused('customer is never removed', ['--groups', 'customer'], /never removed/)
refused('an unknown group', ['--groups', 'smoke'], /picks from/, 2)
refused('--apply without --expect-*', ['--apply', '--actor', 'Umur'], /needs --expect-users/, 2)

// The dry run: changes nothing, prints the counts and the hash.
const before = snapshot()
const dry = run()
assert.equal(dry.code, 0, dry.out)
unchanged('dry run', before)
const exp = expectArgs(dry.out)
assert.equal(exp.users, '2')
assert.equal(exp.projects, '6')
assert.equal(exp.sha, selectionSha(REMOVED), '--expect-sha256 = selection_sha256: sha256 of the sorted selected user, studio and project ids')
assert.match(dry.out, new RegExp(`users_sha256 ${sha(REMOVED.users)}`))
assert.match(dry.out, /smoke_extract\s+1 users, 1 studios, 3 projects/)
assert.match(dry.out, /"Sherlock Holmes \(demo\)" 2/)
console.log('ok - dry run changes nothing and prints --expect-users 2 --expect-projects 6 and the hash')
const applyArgs = (e = exp, actor = 'Umur Gorur') => ['--apply', '--expect-users', e.users, '--expect-projects', e.projects, '--expect-sha256', e.sha, '--actor', actor]

refused('wrong --expect-users', [...applyArgs({ ...exp, users: '3' })], /--expect-users 3/)
refused('wrong --expect-projects', [...applyArgs({ ...exp, projects: '5' })], /--expect-projects 5/)
refused('wrong --expect-sha256', [...applyArgs({ ...exp, sha: 'f'.repeat(64) })], /not the set the dry run listed/)

// A customer in a smoke studio: the studio is never removed (dry run and apply).
ins(`insert into memberships values (?, ?, 'editor', ?)`, smokeX.s, colleague.u, at())
refused('a customer in a smoke studio (dry run)', [], /member outside the selection/)
refused('a customer in a smoke studio (apply)', applyArgs(), /member outside the selection/)
ins('delete from memberships where studio_id = ? and user_id = ?', smokeX.s, colleague.u)

// A selected user that is not a guest (the old template with guest = 0).
ins('update users set guest = 0 where id = ?', templateOld.u)
refused('a selected user that is no guest', ['--groups', 'template_old'], /has not the shape the app writes/)
ins('update users set guest = 1 where id = ?', templateOld.u)

// An unknown schema version.
db.exec('pragma user_version = 18')
refused('schema version 18', applyArgs(), /schema version 18/)
db.exec(`pragma user_version = ${SCHEMA_VERSION}`)

// A kept row naming a removed id (a customer's last project pointing into a smoke studio; a JSON value in a kept project).
ins('update users set last_project_id = ? where id = ?', smokeX.projects[0], colleague.u)
refused('a kept row names a removed project (users.last_project_id)', applyArgs(), /users\.last_project_id .* names prj_/)
ins('update users set last_project_id = null where id = ?', colleague.u)
const msg = db.prepare('select id, parts from messages where project_id = ?').get(custProject)
ins('update messages set parts = ? where id = ?', JSON.stringify([{ type: 'canon', note: `see ${smokeR.u}` }]), msg.id)
refused('a kept row names a removed user inside JSON', [], /messages\.parts .* names usr_/)
ins('update messages set parts = ? where id = ?', msg.parts, msg.id)
// A kept row with NULL keys (a model test outside any studio) naming a removed studio in its text.
ins(`update model_calls set input = ? where prompt_version = 'model-test-v1'`, `asked from ${smokeX.s}`)
refused('a kept row with null keys names a removed studio', [], /model_calls\.input .* names std_/)
ins(`update model_calls set input = null where prompt_version = 'model-test-v1'`)

// Billing and money in a smoke studio are not test data.
ins(`insert into subscriptions (id, studio_id, customer_id, plan, status, price_id, current_period_start, current_period_end, created_at, updated_at) values ('sub_smoke', ?, 'cus_smoke', 'team', 'active', 'price_x', ?, ?, ?, ?)`, smokeX.s, at(1), at(30), at(), at())
refused('a subscription in a smoke studio', applyArgs(), /subscriptions row\(s\) name a selected studio/)
ins(`delete from subscriptions where id = 'sub_smoke'`)
ins(`insert into wallet_entries (id, studio_id, kind, amount_usd, cost_usd, user_id, ref, created_at) values ('wal_topup', ?, 'topup', 10, null, ?, 'cs_x', ?)`, smokeR.s, smokeR.u, at())
refused('a top-up in a smoke studio', applyArgs(), /wallet_entries of kind topup/)
ins(`delete from wallet_entries where id = 'wal_topup'`)
ins('update studios set stripe_customer_id = ? where id = ?', 'cus_smoke', smokeR.s)
refused('a Stripe customer on a smoke studio', applyArgs(), /has a Stripe customer/)
ins('update studios set stripe_customer_id = null where id = ?', smokeR.s)

// The write lock held by another writer for longer than 5 s.
{
  const holder = new DatabaseSync(file, { timeout: 5000 })
  holder.exec('begin immediate')
  const snap = snapshot()
  const t = Date.now()
  const r = run(...applyArgs())
  holder.exec('rollback')
  holder.close()
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /could not take the write lock within 5 s/, r.out)
  assert.ok(Date.now() - t >= 4500, 'waited for the lock about 5 s')
  unchanged('write lock not had', snap)
  console.log(`ok - refused: write lock held elsewhere (waited ${Date.now() - t} ms)`)
}

// --- The lead review's cases (c198r) -----------------------------------------------------------------------------------------
// Identity: only the app's exact guest shape is selected. A smoke guest that set a password, and a guest = 1 account with another
// e-mail holding the exact markers, are smoke_extract by the dry run's query: refused, nothing changed.
{
  const { hashSecret } = await import('../server/utils/password.ts')
  ins('update users set password_hash = ? where id = ?', hashSecret('a real password'), smokeX.u)
  refused('identity: a smoke guest with a password', applyArgs(), new RegExp(`user ${smokeX.u} is smoke_extract by the dry run's query but has not the shape`))
  ins(`update users set password_hash = 'guest' where id = ?`, smokeX.u)
  const doc = db.prepare(`select id, title from documents where filename = 'smoke-1.md' and project_id in (select value from json_each(?))`).get(JSON.stringify(unmarked.projects))
  const email = db.prepare('select email from users where id = ?').get(unmarked.u).email
  ins(`update documents set title = 'Smoke 2026-run' where id = ?`, doc.id)
  ins(`update users set email = 'writer@demo.invalid' where id = ?`, unmarked.u)
  refused('identity: guest = 1 with another e-mail and the exact markers', applyArgs(), new RegExp(`user ${unmarked.u} is smoke_extract by the dry run's query but has not the shape`))
  ins('update documents set title = ? where id = ?', doc.title, doc.id)
  ins('update users set email = ? where id = ?', email, unmarked.u)
}
// Ledger: a selected user's rows in a studio outside the selection (a customer studio's wallet entry, top-up, claim, add-on
// request, a projectless model call) refuse the run.
{
  const wallet = db.prepare('select id, user_id from wallet_entries where studio_id = ?').get(customer.s)
  ins('update wallet_entries set user_id = ? where id = ?', smokeX.u, wallet.id)
  refused('ledger: a customer studio\'s wallet spend by a smoke guest', applyArgs(), /1 wallet_entries row\(s\) of a selected user or studio belong to a studio or project outside the selection/)
  ins('update wallet_entries set user_id = ? where id = ?', wallet.user_id, wallet.id)
  ins(`insert into wallet_entries (id, studio_id, kind, amount_usd, user_id, ref, note, created_at) values ('wal_ledgertopup', ?, 'topup', 10, ?, 'cs_fixture', 'Credit top-up', ?)`, customer.s, smokeX.u, at())
  refused('ledger: a customer studio\'s top-up by a smoke guest', applyArgs(), /wallet_entries row\(s\) of a selected user or studio belong to a studio or project outside/)
  ins(`delete from wallet_entries where id = 'wal_ledgertopup'`)
  ins('update trial_claims set user_id = ? where studio_id = ?', smokeX.u, customer.s)
  refused('ledger: a customer studio\'s claim by a smoke guest', applyArgs(), /trial_claims row\(s\) of a selected user or studio belong/)
  ins('update trial_claims set user_id = ? where studio_id = ?', customer.u, customer.s)
  ins(`insert into addon_requests (request_id, studio_id, user_id, target, outcome, created_at) values ('req_ledger', ?, ?, 2, 'changed', ?)`, customer.s, smokeX.u, at())
  refused('ledger: a customer studio\'s add-on request by a smoke guest', applyArgs(), /addon_requests row\(s\) of a selected user or studio belong/)
  ins(`delete from addon_requests where request_id = 'req_ledger'`)
  ins(`update model_calls set studio_id = ? where project_id = '' and user_id = ?`, customer.s, smokeR.u)
  refused('ledger: a customer studio\'s projectless model call by a smoke guest', applyArgs(), /model_calls row\(s\) of a selected user or studio belong/)
  ins(`update model_calls set studio_id = ? where project_id = '' and user_id = ?`, smokeR.s, smokeR.u)
}
// Template: a newer 'template-…' account without the app's shape makes the dry run's query call the newest genuine template old:
// refused (template_newest is decided among genuine templates only).
{
  const owner = account({ email: 'template-owner@demo.invalid', created: at(6) })
  refused('template: a newer non-genuine template-… account', ['--groups', 'template_old'], new RegExp(`user ${templateNew.u} is template_old by the dry run's query but has not the shape`))
  ins('delete from memberships where user_id = ?', owner.u)
  ins('delete from studios where id = ?', owner.s)
  ins('delete from users where id = ?', owner.u)
}
// Drift: the dry run reviewed a project in a smoke studio; it moved to a customer studio and another took its place (same counts):
// the selection hash covers projects and studios, so the apply is refused.
{
  const p = id('prj'), next = id('prj')
  ins('insert into projects (id, studio_id, name, created_at) values (?, ?, ?, ?)', p, smokeX.s, 'Reviewed project', at())
  const dexp = expectArgs(run().out)
  ins('update projects set studio_id = ? where id = ?', customer.s, p)
  ins('insert into projects (id, studio_id, name, created_at) values (?, ?, ?, ?)', next, smokeX.s, 'Unreviewed replacement', at())
  refused('drift: a reviewed project swapped for another', applyArgs(dexp), /not the set the dry run listed/)
  ins('delete from projects where id in (?, ?)', p, next)
}
// JSON: a kept message naming a removed project with a JSON escape (\u0070rj_…) is found.
{
  const m = db.prepare('select id, parts from messages where project_id = ?').get(custProject)
  const target = smokeR.projects[0]
  ins('update messages set parts = ? where id = ?', JSON.stringify([{ type: 'canon', project_id: target }]).replace(target, `\\u0070${target.slice(1)}`), m.id)
  refused('json: an escaped id in a kept row', [], new RegExp(`messages\\.parts rowid \\d+ \\(kept\\) names ${target}`))
  ins('update messages set parts = ? where id = ?', m.parts, m.id)
}

// Billing (c198r2): a customer project moved into a smoke studio keeps its earlier calls billed to the customer studio. Removing
// the project would remove another studio's billed call: refused (dry run and apply), the paid call still there.
{
  const paid = db.prepare(`select id from model_calls where project_id = ? and studio_id = ? and usage_source = 'provider'`).get(custProject, customer.s)
  assert.ok(paid, 'the customer project has a paid call billed to the customer studio')
  const bexp = expectArgs(run().out)
  ins('update projects set studio_id = ? where id = ?', smokeX.s, custProject)
  refused('billing: a moved project\'s paid call of another studio (dry run)', [], /3 model_calls row\(s\) of a selected project are recorded for a studio outside the selection/)
  refused('billing: a moved project\'s paid call of another studio (apply)', applyArgs(bexp), /recorded for a studio outside the selection/)
  assert.equal(db.prepare('select count(*) n from model_calls where id = ?').get(paid.id).n, 1, 'the paid call is still there')
  ins('update projects set studio_id = ? where id = ?', customer.s, custProject)
}
// Runs --apply in a child; `onRead(n)` is called each time the child has finished its n-th read (before it takes the lock),
// `onRetry(n)` each time it rolled back its n-th lock because the database changed (before its next read).
const racing = (a, onRead, onRetry = () => {}) => new Promise((resolve) => {
  const child = killOnExit(spawn(process.execPath, [tool, '--db', file, ...a], { stdio: ['ignore', 'pipe', 'pipe'] }))
  let out = '', reads = 0, retries = 0
  child.stdout.on('data', (c) => {
    out += c
    const n = out.split('Would insert 1 admin_audit row').length - 1
    while (reads < n) onRead(++reads)
    const m = out.split('reading again.').length - 1
    while (retries < m) onRetry(++retries)
  })
  child.stderr.on('data', (c) => { out += c })
  child.on('close', code => resolve({ code, out }))
})
// Race (c198r2): another connection changes a kept message to name a removed project and commits between the read and the lock.
// The lock sees `pragma data_version` changed, rolls back, reads again, finds the message: refused, nothing deleted, the
// customer's message intact.
{
  const m = db.prepare('select id, parts from messages where project_id = ?').get(custProject)
  const target = smokeR.projects[0]
  const changed = JSON.stringify([{ type: 'canon', project_id: target }])
  const before = snapshot()
  const holder = new DatabaseSync(file, { timeout: 5000 })
  holder.exec('begin immediate')
  holder.prepare('update messages set parts = ? where id = ?').run(changed, m.id)
  let r
  try {
    r = await racing(applyArgs(), (n) => { if (n === 1) holder.exec('commit') })
  } finally {
    if (holder.isTransaction) holder.exec('rollback')
    holder.close()
  }
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /The database changed between the read and the lock \(another connection committed\); rolled back, nothing changed; reading again/)
  assert.match(r.out, /Read and reference scan \(attempt 2\)/)
  assert.match(r.out, new RegExp(`messages\\.parts rowid \\d+ \\(kept\\) names ${target}`))
  assert.doesNotMatch(r.out, /Committed/)
  assert.equal(db.prepare('select parts from messages where id = ?').get(m.id).parts, changed, 'the other connection\'s message is intact')
  ins('update messages set parts = ? where id = ?', m.parts, m.id)
  unchanged('race: refused after a re-read', before)
  console.log('ok - refused: a commit between the read and the lock naming a removed id (re-read, nothing deleted)')
}
// Kept changing: another connection commits between every read and the lock: 5 reads, then refused, nothing changed. The other
// connection holds the write lock with its change while the child reads (WAL: reads go on), commits when the read is done (the
// child waits for the lock, so the commit lands first) and takes the lock again once the child has rolled back (before its next
// read ends: a read takes tens of ms).
{
  const before = snapshot()
  const holder = new DatabaseSync(file, { timeout: 5000 })
  // A new value every round: SQLite doesn't count a write of the same value as a change (data_version stays).
  let round = 0
  const touch = () => { holder.exec('begin immediate'); holder.prepare(`update site_settings set updated_at = ? where key = 'plan.free.seats'`).run(at(9, ++round)) }
  const setting = db.prepare(`select updated_at from site_settings where key = 'plan.free.seats'`).get().updated_at
  touch()
  let r
  try {
    r = await racing(applyArgs(), () => holder.exec('commit'), touch)
  } finally {
    if (holder.isTransaction) holder.exec('rollback')
    holder.close()
  }
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /REFUSED \(nothing changed\): the database kept changing between the read and the lock \(5 attempts\); run again/)
  assert.equal(r.out.split('Read and reference scan').length - 1, 5)
  ins(`update site_settings set updated_at = ? where key = 'plan.free.seats'`, setting)
  unchanged('kept changing', before)
  console.log('ok - refused: the database changed between the read and the lock 5 times running')
}

// --- Apply ------------------------------------------------------------------------------------------------------------------
const pre = snapshot()
const ids = [...REMOVED.users, ...REMOVED.studios, ...REMOVED.projects]
const expectedGone = naming(pre.rows, ids) // every row outside the audit tables naming a removed id
for (const t of ['users', 'studios', 'memberships', 'projects', 'documents', 'passages', 'facts', 'evidence', 'critic_opinions', 'model_calls', 'research_notes', 'email_tokens', 'password_resets', 'trial_claims', 'wallet_entries', 'api_tokens', 'share_links', 'drafts'])
  assert.ok(expectedGone[t]?.length, `the fixture has ${t} rows of the smoke guests`)
const projectTables = allTables().filter(t => t !== 'audit_events' && columns(t).some(c => c.name === 'project_id'))
for (const t of projectTables) assert.ok(expectedGone[t]?.length, `every table with a project_id has rows in the smoke projects: ${t}`)
const auditBefore = pre.rows.admin_audit.length
const applied = run(...applyArgs())
assert.equal(applied.code, 0, applied.out)
if (process.env.VERBOSE) console.log(`${dry.out}\n${applied.out}`)
assert.match(applied.out, /OK: the selected groups are 0/)
const post = snapshot()
for (const t of Object.keys(pre.rows)) {
  const gone = new Set(expectedGone[t] ?? [])
  if (t === 'admin_audit') {
    assert.deepEqual(post.rows[t].slice(0, auditBefore), pre.rows[t], 'admin_audit: earlier rows byte-identical')
    continue
  }
  assert.deepEqual(post.rows[t], pre.rows[t].filter(r => !gone.has(r)), `${t}: exactly the rows naming a removed id are gone; every other row byte-identical`)
}
assert.deepEqual(post.rows.audit_events, pre.rows.audit_events, 'audit_events untouched (also the smoke projects\' events)')
assert.deepEqual(naming(post.rows, ids), {}, 'no row outside the audit tables names a removed project, studio or user id')
// The one admin_audit row: counts and the users' hash, no ids, no e-mails.
assert.equal(post.rows.admin_audit.length, auditBefore + 1)
const row = JSON.parse(post.rows.admin_audit.at(-1))
assert.equal(row.action, 'test_data.removed')
assert.equal(row.actor, 'Umur Gorur')
assert.equal(row.via, 'api')
assert.equal(row.target_email, null)
const detail = JSON.parse(row.detail)
assert.equal(detail.users_sha256, sha(REMOVED.users))
assert.equal(detail.selection_sha256, exp.sha)
assert.deepEqual(detail.groups, { smoke_extract: { users: 1, studios: 1, projects: 3 }, smoke_research: { users: 1, studios: 1, projects: 3 } })
assert.equal(detail.tables.users, 2)
assert.equal(detail.tables.projects, 6)
for (const [t, gone] of Object.entries(expectedGone)) assert.equal(detail.tables[t], gone.length, `detail counts ${t}`)
assert.doesNotMatch(row.detail, /(usr|std|prj)_[0-9a-f]{16}|@/, 'the detail holds no ids and no e-mails')
// Files: only the removed projects' folders.
for (const p of REMOVED.projects) for (const sub of ['portraits', 'originals', 'recordings']) assert.ok(!existsSync(join(data, sub, p)), `${sub}/${p} removed`)
assert.deepEqual(post.files, pre.files.filter(f => !REMOVED.projects.some(p => f.includes(`/${p}/`))), 'every other file kept')
assert.ok(post.files.length > 0)
// The dry run's groups after: the smoke groups 0, everything else as before.
const g1 = groupsNow()
for (const g of ['smoke_extract', 'smoke_research']) assert.deepEqual([g1[g].users, g1[g].studios, g1[g].projects, g1[g].model_calls, g1[g].mock_calls], [0, 0, 0, 0, 0], `${g} after`)
for (const g of ['template_old', 'template_newest', 'guest_unmarked', 'customer']) assert.deepEqual(g1[g], g0[g], `${g} unchanged`)
console.log('ok - --apply removed exactly the smoke guests\' rows and files; every other row byte-identical; one admin_audit row')

// A second apply: nothing to remove, exit 1, no audit row.
refused('second --apply: nothing to remove', applyArgs(), /nothing to remove/)

// --- template_old -----------------------------------------------------------------------------------------------------------
const tdry = run('--groups', 'template_old')
assert.equal(tdry.code, 0, tdry.out)
const texp = expectArgs(tdry.out)
assert.equal(texp.sha, selectionSha(REMOVED_TEMPLATE))
const tpre = snapshot()
const tGone = naming(tpre.rows, [...REMOVED_TEMPLATE.users, ...REMOVED_TEMPLATE.studios, ...REMOVED_TEMPLATE.projects])
// Run with an unrelated commit by another connection between the read and the lock (a site setting: the lock rolls back and reads
// again, then commits on the clean second read) and one folder that can't be removed (unlink): committed, exit 3, folders named.
const setting = db.prepare(`select updated_at from site_settings where key = 'plan.free.seats'`).get().updated_at
const holder = new DatabaseSync(file, { timeout: 5000 })
holder.exec('begin immediate')
holder.prepare(`update site_settings set updated_at = ? where key = 'plan.free.seats'`).run(at(9))
chmodSync(join(data, 'originals'), 0o555)
let tr
try {
  tr = await racing(['--groups', 'template_old', ...applyArgs(texp)], (n) => { if (n === 1) holder.exec('commit') })
} finally {
  chmodSync(join(data, 'originals'), 0o755)
  if (holder.isTransaction) holder.exec('rollback')
  holder.close()
}
assert.equal(tr.code, 3, `after the commit: exit 3\n${tr.out}`)
assert.match(tr.out, /The database changed between the read and the lock .* reading again/)
assert.match(tr.out, /Read and reference scan \(attempt 2\)/)
assert.match(tr.out, /Committed \(write lock held/)
assert.match(tr.out, /FOLDERS LEFT \(3;/)
for (const p of templateOld.projects) assert.ok(tr.out.includes(join(data, 'originals', p)), `the folder left is named: ${p}`)
assert.match(tr.out, /Reference scan after commit: 0 row\(s\)/)
assert.match(tr.out, /FAILED after the commit/)
console.log('ok - an unrelated commit between the read and the lock (clean re-read, then committed) and a folder that cannot be removed: exit 3, folders named')
// Put back what the test itself did (the setting, the folders) and compare every row.
ins(`update site_settings set updated_at = ? where key = 'plan.free.seats'`, setting)
for (const p of templateOld.projects) rmSync(join(data, 'originals', p), { recursive: true, force: true })
const tpost = snapshot()
for (const t of Object.keys(tpre.rows)) {
  if (t === 'admin_audit') continue
  const gone = new Set(tGone[t] ?? [])
  assert.deepEqual(tpost.rows[t], tpre.rows[t].filter(r => !gone.has(r)), `template_old: ${t}`)
}
const g2 = groupsNow()
assert.deepEqual([g2.template_old.users, g2.template_old.projects], [0, 0])
for (const g of ['template_newest', 'guest_unmarked', 'customer']) assert.deepEqual(g2[g], g0[g], `${g} unchanged after template_old`)
assert.ok(templateNew.projects.every(p => existsSync(join(data, 'portraits', p))), 'the newest template keeps its files')
assert.ok(templateOld.projects.every(p => FILE_SUBS.every(sub => !existsSync(join(data, sub, p)))), 'the old template\'s folders are gone')
assert.equal(tpost.rows.admin_audit.length, tpre.rows.admin_audit.length + 1, 'one audit row for the template removal')
console.log('ok - --groups template_old removed the old template only; the newest kept')

console.log('remove-test-data-check: all ok')
process.exit(0)
