// Offline check of scripts/ops/reset-project-canon.mjs (c194: empty one project's canon, keep its documents).
// A throwaway database with the app's real schema (useDb() in a temp folder: SCHEMA plus every column added in place), holding one
// studio with two projects built alike (the target and a second one that must stay byte-identical) and a second studio. Each
// project has what the app stores around canon: two documents (one with a v2), passages, canon / pending / rejected (by a review
// re-run) / superseded facts, a canon fact from an applied change with its impact and tasks, evidence with a re-pin chain (v1 row
// repinned_to the v2 row), critic opinions, a conflict, entity pages, a stub, a merge (entity_merges + the merge snapshot and
// unmerge audit events), fact_entities, an entity portrait and a document cover (images + files), a Create entity run and an
// older entity proposal, a review re-run with its document rows, an Ask conversation whose message names facts, a continuity run,
// model calls and audit events naming facts, notes, folders, tags, a timeline, an extraction row; then one row in every other
// table with a project_id.
// Asserts: usage errors (exit 2); every refusal (wrong name, unknown project, wrong --expect-*, a missing / non-owner
// --actor-user, a running extraction / review re-run / entity run, an unknown schema version, a kept row naming a removed id,
// also JSON-escaped, a commit between the read and the lock naming a removed id) changes nothing (every row of every table,
// every file); the dry run changes nothing and prints the counts and selection_sha256; --apply after an unrelated commit between
// the read and the lock (one re-read) removes exactly the target's rows of the reset tables (entity images only), its entity
// portrait files, leaves every other row of every table byte-identical (the second project entirely), writes one audit_events and
// one admin_audit row without fact or entity ids, and leaves no kept row naming a removed id outside the allowed columns; a
// second run is "nothing to remove" (dry run exit 0, --apply exit 1, no audit row).
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { killOnExit, tempDir } from './lib/temp-dir.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tool = join(root, 'scripts/ops/reset-project-canon.mjs')
const dir = tempDir('reset-project-canon-check-')
mkdirSync(join(dir, '.data'))
process.chdir(dir)
Object.assign(globalThis, { INTERRUPTED: 'Interrupted by a restart' }) // a Nitro auto-import db.ts reads
const { useDb, SCHEMA_VERSION } = await import('../server/utils/db.ts')
const db = useDb()
const file = join(dir, '.data/storybible.db')
const data = join(dir, '.data')

// --- The fixture ------------------------------------------------------------------------------------------------------------
let seq = 0
const id = p => `${p}_${(++seq).toString(16).padStart(16, '0')}`
const at = (day = 5, m = 0) => new Date(Date.UTC(2026, 11, day, 9, m)).toISOString()
const ins = (sql, ...v) => db.prepare(sql).run(...v)
const columns = t => db.prepare(`pragma table_info("${t}")`).all()
const allTables = () => db.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`).all().map(r => r.name)
const J = v => JSON.stringify(v)

function user(name) {
  const u = id('usr')
  ins(`insert into users (id, email, name, password_hash, created_at, last_seen_release) values (?, ?, ?, 'scrypt$x', ?, '1.0.18')`, u, `${u}@studio.test`, name, at())
  return u
}
function studio(owner) {
  const s = id('std')
  ins('insert into studios (id, name, created_by, created_at) values (?, ?, ?, ?)', s, 'Studio', owner, at())
  ins(`insert into memberships values (?, ?, 'owner', ?)`, s, owner, at())
  return s
}

// One project as the app leaves it after imports, reviews, a change, a merge and unmerge, Create entity, a re-run and Ask.
function project(s, owner, name) {
  const p = id('prj')
  ins('insert into projects (id, studio_id, name, created_at, language) values (?, ?, ?, ?, ?)', p, s, name, at(), 'tr')
  const doc = (filename, version, text, kind = 'scene') => {
    const d = id('doc')
    ins(`insert into documents (id, title, filename, name, kind, sha256, version, content, imported_at, project_id, origin, created_by, kind_source, type, work_state, role) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import', ?, 'name', 'works', 'draft', 'canon')`,
      d, filename, filename, filename, kind, createHash('sha256').update(text).digest('hex'), version, text, at(), p, owner)
    const pas = text.split('\n\n').map((t, i) => {
      const x = id('psg')
      ins('insert into passages (id, document_id, ordinal, start_line, end_line, text, project_id) values (?, ?, ?, ?, ?, ?, ?)', x, d, i, i * 2 + 1, i * 2 + 1, t, p)
      return x
    })
    return { d, pas }
  }
  const s1 = doc('S01.md', 1, 'Odo rings the bell at dawn.\n\nThe Saltgate opens.')
  const s3v1 = doc('S03.md', 1, 'Mara crosses the pass.\n\nOdo waits at the Saltgate.')
  const s3v2 = doc('S03.md', 2, 'Mara crosses the pass at night.\n\nOdo waits at the Saltgate.')
  const lore = doc('lore-the-ashbell.md', 1, 'The bell rings only for its keeper.', 'lore')
  const fact = (status, statement, extra = {}) => {
    const f = id('fact')
    const row = { id: f, kind: 'event', subject: 'Odo', predicate: 'located_at', object: 'Saltgate', statement, status, confidence: 0.9, origin: 'model:extract-v10', model_id: 'muse-spark-1.3', version: 1, created_at: at(), project_id: p, subject_type: 'character', object_type: 'location', ...extra }
    const names = Object.keys(row)
    ins(`insert into facts (${names.join(', ')}) values (${names.map(() => '?').join(', ')})`, ...names.map(n => row[n]))
    return f
  }
  const ev = (f, d, passage, quote, extra = {}) => {
    const e = id('ev')
    ins('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, support, project_id, checked_version, repinned_to) values (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)',
      e, f, d, passage, quote, extra.support ?? 'states', p, extra.checked ?? null, extra.repinned ?? null)
    return e
  }
  // Canon: A cites S03 v1 re-pinned to v2 (a chain); B cites S01.
  const A = fact('canon', 'Odo waits at the Saltgate.', { decided_by: owner, decided_at: at() })
  const evA2 = ev(A, s3v2.d, s3v2.pas[1], 'Odo waits at the Saltgate')
  const evA1 = ev(A, s3v1.d, s3v1.pas[1], 'Odo waits at the Saltgate', { repinned: evA2 })
  const B = fact('canon', 'Odo rings the bell at dawn.', { kind: 'event', predicate: 'acts', object: null, decided_by: owner, decided_at: at() })
  const evB = ev(B, s1.d, s1.pas[0], 'Odo rings the bell at dawn')
  // A world rule changed by a person: the old version superseded, the new one canon from the change.
  const Rold = fact('superseded', 'The bell rings only for its keeper.', { kind: 'rule', subject: 'The Ashbell', predicate: 'rule', object: null, decided_by: owner, decided_at: at() })
  const evR = ev(Rold, lore.d, lore.pas[0], 'The bell rings only for its keeper')
  const chg = id('chg')
  const Rnew = fact('canon', 'The bell rings for whoever carries it.', { kind: 'rule', subject: 'The Ashbell', predicate: 'rule', object: null, origin: `change:${chg}`, version: 2, supersedes_id: Rold, decided_by: owner, decided_at: at() })
  const evRn = ev(Rnew, lore.d, lore.pas[0], 'The bell rings only for its keeper', { support: 'prior_source' })
  const impact = [{ target_type: 'document', target_id: s1.d, label: 'S01.md', kind: 'scene', dependency_type: 'cites_affected_fact', path: [Rold, B], via: B, evidence_ids: [evB], rationale: 'S01 cites a fact about the bell.', confidence: 0.8, hop_count: 2 }]
  ins(`insert into changes (id, target_fact_id, before_statement, proposed_statement, rationale, status, impact, new_fact_id, created_at, decided_at, decided_by, project_id) values (?, ?, ?, ?, ?, 'applied', ?, ?, ?, ?, ?, ?)`,
    chg, Rold, 'The bell rings only for its keeper.', 'The bell rings for whoever carries it.', 'Rule change.', J(impact), Rnew, at(), at(), owner, p)
  ins(`insert into fact_overrides (id, published_fact_id, new_fact_id, change_id, start_kind, start_value, explanation, decided_by, created_at, ended_at, project_id) values (?, ?, ?, ?, 'time', 'D5 10:00', 'After the siege.', ?, ?, null, ?)`,
    id('ovr'), Rold, Rnew, chg, owner, at(), p)
  ins(`insert into tasks (id, change_id, document_id, passage_id, status, path, evidence_ids, rationale, hop_count, created_at, updated_at, project_id) values (?, ?, ?, ?, 'open', ?, ?, ?, 2, ?, ?, ?)`,
    id('task'), chg, s1.d, s1.pas[0], J(impact[0].path), J(impact[0].evidence_ids), impact[0].rationale, at(), at(), p)
  // A conflict between two canon facts.
  ins(`insert into conflicts (id, left_fact_id, right_fact_id, rule, origin, rationale, confidence, status, pair_hash, created_at, project_id, severity) values (?, ?, ?, 'EXACT_TIME_LOCATION', 'rule', 'Two places at once.', 1, 'open', ?, ?, ?, 'hard')`,
    id('conf'), A, B, createHash('sha256').update(`${p}${A}${B}`).digest('hex'), at(), p)
  // Pending candidates: one from Create entity, one plain with a critic opinion naming canon.
  const run = id('erun')
  const P1 = fact('pending', 'Mara crosses the pass at night.', { subject: 'Mara', predicate: 'acts', object: null, origin: `entity-run:${run}` })
  ev(P1, s3v2.d, s3v2.pas[0], 'Mara crosses the pass at night')
  const P2 = fact('pending', 'The Saltgate opens.', { subject: 'Saltgate', predicate: 'state', object: null })
  ev(P2, s1.d, s1.pas[1], 'The Saltgate opens')
  ins(`insert into critic_opinions (id, fact_id, verdict, reason, duplicate_of, explanation, suggestion, seen, canon_seen, model_id, prompt_version, created_at, project_id) values (?, ?, 'needs_edit', 'duplicate', ?, 'Repeats canon.', ?, ?, ?, 'muse-spark-1.3', 'critic-v4', ?, ?)`,
    id('crit'), P2, A, J({ statement: 'The Saltgate opens at dawn.', subject: 'Saltgate', predicate: 'state', object: null, time: null }), `seen-${P2}`, `canon-${A}`, at(), p)
  // Rejected: closed by a review re-run.
  const rr = id('rrr')
  const X = fact('rejected', 'Mara crosses the pass.', { subject: 'Mara', predicate: 'acts', object: null, rerun_closed: rr, decided_by: owner, decided_at: at(), rationale: 'Closed by a review re-run.' })
  ev(X, s3v1.d, s3v1.pas[0], 'Mara crosses the pass')
  ins(`insert into review_reruns (id, project_id, status, started_by, started_by_name, via, started_at, ended_at, closed) values (?, ?, 'done', ?, 'Owner', 'web', ?, ?, 1)`, rr, p, owner, at(), at())
  ins(`insert into review_rerun_docs (run_id, document_key, project_id, status, document_id, version, created, merged, conflicts, conflict_fact_ids, stored, created_ids) values (?, 'S03.md', ?, 'done', ?, 2, 1, 1, 0, ?, 1, ?)`, rr, p, s3v2.d, J([P1]), J([P1]))
  ins(`insert into duplicate_dismissals (project_id, key, a_identity, b_identity, created_by, created_at) values (?, '["s:a","s:b"]', 's:a', 's:b', ?, ?)`, p, owner, at())
  // Entity pages, a stub, a merge then unmerge.
  const ent = (name, kind, origin = 'canon', extra = {}) => {
    const e = id('ent')
    ins(`insert into entities (id, name, analysis_name, kind, summary, aliases, fields, origin, created_at, updated_at, project_id, portrait_type, portrait_at) values (?, ?, ?, ?, '', ?, '{}', ?, ?, ?, ?, ?, ?)`,
      e, name, name, kind, J(extra.aliases ?? []), origin, at(), at(), p, extra.portrait ? 'image/png' : null, extra.portrait ? at() : null)
    return e
  }
  const odo = ent('Odo', 'character', 'canon', { portrait: true, aliases: ['Lamplighter'] })
  const saltgate = ent('Saltgate', 'location', 'canon', { aliases: ['Salt Gate'] })
  const mara = ent('Mara', 'character', 'generated')
  const stub = ent('The Ashbell', 'item', 'stub')
  for (const [f, e, role] of [[A, odo, 'subject'], [A, saltgate, 'object'], [B, odo, 'subject'], [P1, mara, 'subject'], [P2, saltgate, 'subject'], [Rold, stub, 'subject'], [Rnew, stub, 'subject'], [X, mara, 'subject']])
    ins('insert into fact_entities (fact_id, entity_id, role, project_id) values (?, ?, ?, ?)', f, e, role, p)
  const merged = id('aud')
  ins(`insert into entity_merges (name_norm, name, canonical, audit_id, merged_at, merged_by, project_id) values ('salt gate', 'Salt Gate', 'Saltgate', ?, ?, ?, ?)`, merged, at(), owner, p)
  ins('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)', merged, 'entity.merged', 'entity', saltgate, owner, J({ from: { id: id('ent'), name: 'Salt Gate' }, facts: [A, P2] }), at(), p)
  ins('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)', id('aud'), 'entity.merge_snapshot', 'entity', saltgate, owner, J({ merge_audit_id: merged, entities: [{ id: saltgate, name: 'Saltgate' }], fact_entities: [{ fact_id: A, entity_id: saltgate, role: 'object' }] }), at(), p)
  ins('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)', id('aud'), 'candidate.accepted', 'fact', A, owner, J({ statement: 'Odo waits at the Saltgate.' }), at(), p)
  // Images: the entity's portrait (removed with the entity) and a document cover (kept), with their files.
  const portraitImg = id('img'), coverImg = id('img')
  for (const [img, type, target] of [[portraitImg, 'entity', odo], [coverImg, 'document', s1.d]])
    ins(`insert into images (id, target_type, target_id, prompt, style, model_id, mime, bytes, created_at, created_by, applied_at, project_id, source, caption) values (?, ?, ?, '', '', '', 'image/png', 4, ?, ?, ?, ?, 'upload', '')`, img, type, target, at(), owner, at(), p)
  mkdirSync(join(data, 'portraits', p), { recursive: true })
  for (const f of [odo, portraitImg, coverImg, `${odo}.merge.bak`, 'unrelated.bin']) writeFileSync(join(data, 'portraits', p, f), f)
  mkdirSync(join(data, 'originals', p), { recursive: true })
  writeFileSync(join(data, 'originals', p, `${'a'.repeat(64)}.docx`), 'docx')
  // Create entity: the run (results name the page and its candidate) and an older entity proposal.
  ins(`insert into entity_runs (id, project_id, document_id, version, instruction, mode, status, names, results, model_id, created_by, created_at, updated_at) values (?, ?, ?, 2, null, 'names', 'done', ?, ?, 'muse-spark-1.3', ?, ?, ?)`,
    run, p, s3v2.d, J([{ name: 'Mara', type: 'character', match: null }]), J([{ name: 'Mara', names: ['Mara'], entity: { id: mara, name: 'Mara', created: true }, status: 'done', facts: [{ id: P1 }], created_ids: [P1], same: 0, merged: 0, skipped: {}, dropped: {}, model_call_id: null, error: null, error_code: null }]), owner, at(), at())
  ins(`insert into entity_proposals (id, project_id, document_id, version, created_by, name, type, facts, status, created_at, page_entity_id, match_entity_id) values (?, ?, ?, 1, ?, 'Odo', 'character', '[]', 'applied', ?, ?, ?)`, id('epr'), p, s1.d, owner, at(), odo, odo)
  // Ask and continuity: they name facts and stay (allowed).
  const cnv = id('cnv')
  ins(`insert into conversations (id, title, mode, created_by, created_at, updated_by, updated_at, project_id) values (?, 'Where is Odo?', 'canon', ?, ?, ?, ?, ?)`, cnv, owner, at(), owner, at(), p)
  ins(`insert into messages (id, conversation_id, role, author_id, mode, text, parts, context, created_at, project_id) values (?, ?, 'user', ?, 'canon', 'Where is Odo?', ?, ?, ?, ?)`, id('msg'), cnv, owner, J([{ type: 'text', text: 'Where is Odo?' }]), J([{ type: 'entity', id: odo }]), at(), p)
  ins(`insert into messages (id, conversation_id, role, author_id, mode, text, parts, created_at, project_id) values (?, ?, 'assistant', ?, 'canon', 'At the Saltgate.', ?, ?, ?)`, id('msg'), cnv, owner,
    J([{ type: 'canon', status: 'supported', answer: 'At the Saltgate.', fact_ids: [A], asked_as: null, trace_id: id('mc'), model: 'AI', model_error: null }]), at(), p)
  ins(`insert into continuity_runs (id, source, document_id, passage_id, text, report, model_id, prompt_version, created_by, created_at, project_id) values (?, 'passage', ?, ?, 'Odo waits at the Saltgate.', ?, 'muse-spark-1.3', 'continuity-v3', ?, ?, ?)`,
    id('cty'), s3v2.d, s3v2.pas[1], J({ summary: null, findings: [{ kind: 'consistent', fact_ids: [A] }], checks: [{ fact_ids: [A, B] }], dropped: [] }), owner, at(), p)
  // Model calls and audit events naming facts (history, kept).
  ins(`insert into model_calls (id, purpose, model_id, prompt_version, target_type, target_id, input_refs, input, status, latency_ms, created_at, project_id, studio_id, user_id, usage_source, cost_usd) values (?, 'critic', 'muse-spark-1.3', 'critic-v4', 'fact', ?, ?, ?, 'ok', 900, ?, ?, ?, ?, 'provider', 0.001)`,
    id('mc'), P2, J([P2, A]), `${A}: Odo waits at the Saltgate.`, at(), p, s, owner)
  // Kept around canon: a note, a folder, a tag, a timeline, a research note, an extraction row.
  ins(`insert into notes (id, document_id, passage_id, quote, body, status, created_by, created_at, updated_at, project_id) values (?, ?, ?, 'Odo waits', 'Check the night.', 'open', ?, ?, ?, ?)`, id('note'), s3v2.d, s3v2.pas[1], owner, at(), at(), p)
  ins('insert into folders (id, name, parent_id, created_by, created_at, project_id) values (?, ?, null, ?, ?, ?)', id('fld'), 'Kitap 1', owner, at(), p)
  ins(`insert into extractions (document_id, project_id, status, queued_at, started_at, ended_at, created, unverified, skipped) values (?, ?, 'done', ?, ?, ?, 2, 0, 0)`, s3v2.d, p, at(), at(), at())
  // Every other table with a project_id: one row, every required column filled.
  const known = { user_id: owner, created_by: owner, author_id: owner, document_id: s1.d, passage_id: s1.pas[0], studio_id: s }
  for (const t of allTables()) {
    const cols = columns(t)
    if (t === 'audit_events' || !cols.some(c => c.name === 'project_id')) continue
    if (db.prepare(`select count(*) n from "${t}" where project_id = ?`).get(p).n) continue
    const row = { project_id: p }
    for (const c of cols) {
      if (c.name in row) continue
      if (c.name === 'id') row.id = id(t.replace(/[^a-z]/g, '').slice(0, 4))
      else if (c.name in known) row[c.name] = known[c.name]
      else if (c.notnull && c.dflt_value == null) row[c.name] = /_at$/.test(c.name) ? at() : /int|real/i.test(c.type) ? 0 : /^(claims|sources|calculations|searches|options)$/.test(c.name) ? '[]' : `x${++seq}`
    }
    const names = Object.keys(row)
    ins(`insert into "${t}" (${names.map(n => `"${n}"`).join(', ')}) values (${names.map(() => '?').join(', ')})`, ...names.map(n => row[n]))
  }
  ins('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)', id('aud'), 'sample.loaded', 'project', p, owner, J({ set: 'ashbell-pass' }), at(), p)
  return { p, facts: [A, B, Rold, Rnew, P1, P2, X], entities: [odo, saltgate, mara, stub], docs: { s1, s3v2 }, files: { removed: [odo, portraitImg], kept: [coverImg, `${odo}.merge.bak`, 'unrelated.bin'] }, odo, A, chg, run }
}

const owner = user('Owner')
const editor = user('Editor')
const stranger = user('Stranger')
const S = studio(owner)
ins(`insert into memberships values (?, ?, 'editor', ?)`, S, editor, at())
const S2 = studio(stranger)
const T = project(S, owner, 'Bern (test)') // the target
const K = project(S, owner, 'Kept novel') // must stay byte-identical
project(S2, stranger, 'Another studio')
ins(`insert into site_settings values ('plan.free.seats', '3', ?, ?)`, owner, at())
ins(`insert into admin_audit values (?, ?, 'probe', 'api', null, 'user.disabled', 'someone@studio.test', '{}')`, id('adm'), at())

const sha = ids => createHash('sha256').update([...ids].sort().join('\n')).digest('hex')
const SELECTION = sha([...T.facts, ...T.entities])

// --- Helpers --------------------------------------------------------------------------------------------------------------------
const base = ['--db', file, '--project', T.p, '--expect-name', 'Bern (test)']
const run = (...a) => {
  const r = spawnSync(process.execPath, [tool, ...a], { encoding: 'utf8' })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}
const peek = fn => { const d = new DatabaseSync(file, { readOnly: true, timeout: 5000 }); try { return fn(d) } finally { d.close() } }
const val = v => (v instanceof Uint8Array ? `blob:${Buffer.from(v).toString('hex')}` : v)
const dumpRows = d => Object.fromEntries(d.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`).all()
  .map(({ name }) => [name, d.prepare(`select rowid as "rowid:", * from "${name}" order by rowid`).all().map(r => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, val(v)]))))]))
const dump = () => peek(dumpRows)
const listFiles = (p = data) => readdirSync(p, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? listFiles(join(p, e.name)) : [join(p, e.name)]))
  .filter(f => !/storybible\.db/.test(f)).sort()
const snapshot = () => ({ rows: dump(), files: listFiles() })
const unchanged = (label, before) => {
  const after = snapshot()
  assert.deepEqual(after.files, before.files, `${label}: files unchanged`)
  assert.deepEqual(Object.keys(after.rows), Object.keys(before.rows), `${label}: tables unchanged`)
  for (const t of Object.keys(before.rows)) assert.deepEqual(after.rows[t], before.rows[t], `${label}: ${t} unchanged`)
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
  const m = /--expect-facts (\d+) --expect-entities (\d+) --expect-sha256 ([0-9a-f]{64})/.exec(out)
  assert.ok(m, `the dry run prints the --expect-* to apply with\n${out}`)
  return { facts: m[1], entities: m[2], sha: m[3] }
}
const applyArgs = (e, actorUser = owner) => [...base, '--apply', '--expect-facts', e.facts, '--expect-entities', e.entities, '--expect-sha256', e.sha, '--actor-user', actorUser, '--actor', 'Umur Gorur']
// Runs --apply in a child; `onRead(n)` once the child finished its n-th read (before it takes the lock), `onRetry(n)` once it
// rolled back its n-th lock because the database changed.
const racing = (a, onRead, onRetry = () => {}) => new Promise((resolve) => {
  const child = killOnExit(spawn(process.execPath, [tool, ...a], { stdio: ['ignore', 'pipe', 'pipe'] }))
  let out = '', reads = 0, retries = 0
  child.stdout.on('data', (c) => {
    out += c
    const n = out.split('Would insert 1 audit_events row').length - 1
    while (reads < n) onRead(++reads)
    const m = out.split('reading again.').length - 1
    while (retries < m) onRetry(++retries)
  })
  child.stderr.on('data', (c) => { out += c })
  child.on('close', code => resolve({ code, out }))
})
const leaks = s => (s.match(/\b(fact|ent|ev|conf|chg|task|crit|img|erun|epr|rrr)_[0-9a-f]{16}\b/g) ?? [])
// The tool never prints names, statements, quotes or document text.
const SECRET_TEXT = ['Bern (test)', 'Odo waits', 'Saltgate', 'Mara', 'bell', 'Where is Odo', 'Kitap']
const quiet = (label, out) => {
  const outside = out.replace(/--expect-name "Bern \(test\)"/g, '')
  for (const s of SECRET_TEXT) assert.ok(!outside.includes(s), `${label}: prints no customer text (${s})\n${out}`)
}

// --- Usage ------------------------------------------------------------------------------------------------------------------
refused('no --expect-name', ['--db', file, '--project', T.p], /--expect-name are required/, 2)
refused('--apply without --expect-*', [...base, '--apply', '--actor-user', owner, '--actor', 'Umur'], /--apply needs --expect-facts/, 2)
refused('--apply without --actor-user', [...base, '--apply', '--expect-facts', '7', '--expect-entities', '4', '--expect-sha256', SELECTION, '--actor', 'Umur'], /--actor-user/, 2)
refused('a bad --expect-sha256', [...base, '--expect-sha256', 'xyz'], /64-hex/, 2)
refused('no database file', ['--db', join(dir, 'missing.db'), '--project', T.p, '--expect-name', 'x'], /No database/, 2)

// --- Dry run ----------------------------------------------------------------------------------------------------------------
const before = snapshot()
const dry = run(...base)
assert.equal(dry.code, 0, dry.out)
unchanged('dry run', before)
quiet('dry run', dry.out)
const exp = expectArgs(dry.out)
assert.deepEqual(exp, { facts: '7', entities: '4', sha: SELECTION }, 'the dry run selects the target\'s 7 facts (every status) and 4 entities (stub included); selection_sha256 = sha256 of the sorted fact and entity ids')
assert.match(dry.out, /evidence\s+8\n/, 'evidence: every row, re-pin history included')
assert.match(dry.out, /images\s+1\n/, 'images: the entity portrait only')
assert.match(dry.out, /Would delete 2 portrait file\(s\)/)
assert.match(dry.out, /allowed \(kept, re-read on view\): continuity_runs\.report 1 row\(s\), messages\.context 1 row\(s\), messages\.parts 1 row\(s\)\n/)
console.log('ok - dry run changes nothing, prints counts, the allowed references and the hash, no customer text')

// --- Refusals ---------------------------------------------------------------------------------------------------------------
refused('a name that does not match', ['--db', file, '--project', T.p, '--expect-name', 'Bern'], /name is not --expect-name/)
refused('a name differing only in case', ['--db', file, '--project', T.p, '--expect-name', 'bern (test)'], /name is not --expect-name/)
refused('an unknown project', ['--db', file, '--project', 'prj_ffffffffffffffff', '--expect-name', 'Bern (test)'], /no project prj_ffffffffffffffff/)
refused('wrong --expect-facts', applyArgs({ ...exp, facts: '6' }), /--expect-facts 6/)
refused('wrong --expect-entities', applyArgs({ ...exp, entities: '3' }), /--expect-entities 3/)
refused('wrong --expect-sha256', applyArgs({ ...exp, sha: 'f'.repeat(64) }), /not the set the dry run listed/)
refused('an --actor-user that does not exist', applyArgs(exp, 'usr_ffffffffffffffff'), /no user usr_ffffffffffffffff/)
refused('an --actor-user who is an editor', applyArgs(exp, editor), /is not an owner of studio/)
refused('an --actor-user who owns another studio', applyArgs(exp, stranger), /is not an owner of studio/)
// Running jobs of the project.
ins(`update extractions set status = 'reading' where document_id = ?`, T.docs.s3v2.d)
refused('an extraction reading (dry run)', base, /1 extractions row\(s\) of the project still at work/)
refused('an extraction reading (apply)', applyArgs(exp), /extractions row\(s\) of the project still at work/)
ins(`update extractions set status = 'queued' where document_id = ?`, T.docs.s3v2.d)
refused('an extraction queued', applyArgs(exp), /extractions row\(s\) of the project still at work/)
ins(`update extractions set status = 'critic' where document_id = ?`, T.docs.s3v2.d)
refused('an extraction in its critic step', applyArgs(exp), /extractions row\(s\) of the project still at work/)
ins(`update extractions set status = 'done' where document_id = ?`, T.docs.s3v2.d)
ins(`update review_reruns set status = 'running' where project_id = ?`, T.p)
refused('a review re-run running', applyArgs(exp), /review_reruns row\(s\) of the project still at work/)
ins(`update review_reruns set status = 'done' where project_id = ?`, T.p)
ins(`update entity_runs set status = 'extracting' where id = ?`, T.run)
refused('an entity run extracting', applyArgs(exp), /entity_runs row\(s\) of the project still at work/)
ins(`update entity_runs set status = 'done' where id = ?`, T.run)
// A job of the OTHER project never blocks this one (checked below by the apply itself running with it).
ins(`update extractions set status = 'reading' where project_id = ?`, K.p)
// Unknown schema version.
db.exec('pragma user_version = 18')
refused('schema version 18', applyArgs(exp), /schema version 18/)
db.exec(`pragma user_version = ${SCHEMA_VERSION}`)
// A kept row naming a removed id: the other project's research note citing a target fact; a note naming an entity; JSON escapes.
const rn = db.prepare('select id, claims from research_notes where project_id = ?').get(K.p)
ins('update research_notes set claims = ? where id = ?', J([{ text: 'x', fact: T.A }]), rn.id)
refused('a kept row in another project names a removed fact', base, new RegExp(`research_notes\\.claims rowid \\d+ \\(kept\\) names ${T.A}`))
ins('update research_notes set claims = ? where id = ?', J([{ text: 'x', fact: T.A }]).replace(T.A, `\\u0066${T.A.slice(1)}`), rn.id)
refused('a JSON-escaped removed id in a kept row', applyArgs(exp), new RegExp(`research_notes\\.claims rowid \\d+ \\(kept\\) names ${T.A}`))
ins('update research_notes set claims = ? where id = ?', rn.claims, rn.id)
const note = db.prepare('select id, body from notes where project_id = ?').get(T.p)
ins('update notes set body = ? where id = ?', `See ${T.odo}`, note.id)
refused('a kept note in the project names a removed entity', base, new RegExp(`notes\\.body rowid \\d+ \\(kept\\) names ${T.odo}`))
ins('update notes set body = ? where id = ?', note.body, note.id)
// A commit between the read and the lock that names a removed id: re-read, then refused, nothing deleted.
{
  const before = snapshot()
  const holder = new DatabaseSync(file, { timeout: 5000 })
  holder.exec('begin immediate')
  holder.prepare('update notes set body = ? where id = ?').run(`See ${T.A}`, note.id)
  let r
  try {
    r = await racing(applyArgs(exp), (n) => { if (n === 1) holder.exec('commit') })
  } finally {
    if (holder.isTransaction) holder.exec('rollback')
    holder.close()
  }
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /The database changed between the read and the lock \(another connection committed\); rolled back, nothing changed; reading again/)
  assert.match(r.out, /Read and reference scan \(attempt 2\)/)
  assert.match(r.out, new RegExp(`notes\\.body rowid \\d+ \\(kept\\) names ${T.A}`))
  assert.doesNotMatch(r.out, /Committed/)
  ins('update notes set body = ? where id = ?', note.body, note.id)
  unchanged('race: refused after a re-read', before)
  console.log('ok - refused: a commit between the read and the lock naming a removed id (re-read, nothing deleted)')
}

// --- Apply ------------------------------------------------------------------------------------------------------------------
const RESET_TABLES = ['facts', 'evidence', 'critic_opinions', 'conflicts', 'changes', 'fact_overrides', 'tasks', 'entities', 'entity_merges', 'fact_entities', 'images', 'entity_runs', 'entity_proposals', 'review_reruns', 'review_rerun_docs', 'duplicate_dismissals']
const pre = snapshot()
// The rows expected to go: the target's rows of the reset tables (images: target_type entity only).
const goneRows = peek(d => Object.fromEntries(RESET_TABLES.map(t => [t, new Set(d.prepare(`select rowid as "rowid:", * from "${t}" where project_id = ? ${t === 'images' ? `and target_type = 'entity'` : ''} order by rowid`).all(T.p)
  .map(r => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, val(v)])))))])))
for (const t of RESET_TABLES) assert.ok(goneRows[t].size, `the fixture has target rows in ${t}`)
// The second project's rows, per table, as hashes.
const rowsOf = (rows, p) => Object.fromEntries(Object.entries(rows).map(([t, rs]) => [t, createHash('sha256').update(rs.filter(r => r.includes(p)).join('\n')).digest('hex')]))
const keptBefore = rowsOf(pre.rows, K.p)
// An unrelated commit by another connection between the read and the lock: the lock rolls back, reads again, then commits.
const setting = db.prepare(`select updated_at from site_settings where key = 'plan.free.seats'`).get().updated_at
const holder = new DatabaseSync(file, { timeout: 5000 })
holder.exec('begin immediate')
holder.prepare(`update site_settings set updated_at = ? where key = 'plan.free.seats'`).run(at(9))
let applied
try {
  applied = await racing(applyArgs(exp), (n) => { if (n === 1) holder.exec('commit') })
} finally {
  if (holder.isTransaction) holder.exec('rollback')
  holder.close()
}
assert.equal(applied.code, 0, applied.out)
if (process.env.VERBOSE) console.log(`${dry.out}\n${applied.out}`)
quiet('apply', applied.out)
assert.match(applied.out, /The database changed between the read and the lock .* reading again/)
assert.match(applied.out, /Read and reference scan \(attempt 2\)/)
assert.match(applied.out, /Committed \(write lock held/)
assert.match(applied.out, /OK: the project has no fact, entity or row hanging off one/)
ins(`update site_settings set updated_at = ? where key = 'plan.free.seats'`, setting) // put back what the test itself did
const post = snapshot()
for (const t of Object.keys(pre.rows)) {
  if (t === 'audit_events' || t === 'admin_audit') {
    assert.deepEqual(post.rows[t].slice(0, pre.rows[t].length), pre.rows[t], `${t}: earlier rows byte-identical`)
    assert.equal(post.rows[t].length, pre.rows[t].length + 1, `${t}: one new row`)
    continue
  }
  const gone = goneRows[t] ?? new Set()
  assert.deepEqual(post.rows[t], pre.rows[t].filter(r => !gone.has(r)), `${t}: exactly the target's reset rows are gone; every other row byte-identical`)
}
assert.deepEqual(rowsOf(post.rows, K.p), keptBefore, 'the second project: every table byte-identical (row hashes per table)')
// Files: exactly the removed entity's portrait and its image; the cover, other files and the other projects' files stay.
const removedFiles = T.files.removed.map(f => join(data, 'portraits', T.p, f))
assert.deepEqual(post.files, pre.files.filter(f => !removedFiles.includes(f)), 'only the removed entity\'s portrait files are gone')
for (const f of T.files.kept) assert.ok(existsSync(join(data, 'portraits', T.p, f)), `kept: ${f}`)
// Nothing left that names a removed fact or entity outside the history tables and the allowed columns.
const removedIds = [...T.facts, ...T.entities]
const naming = Object.entries(post.rows).filter(([t]) => !['audit_events', 'admin_audit', 'model_calls'].includes(t))
  .flatMap(([t, rs]) => rs.filter(r => removedIds.some(x => r.includes(x))).map(r => `${t}: ${r}`))
  .filter(r => !/^(messages|continuity_runs):/.test(r))
assert.deepEqual(naming, [], 'no kept row outside the audit tables, model_calls, messages and continuity_runs names a removed fact or entity')
// The audit rows.
const audit = JSON.parse(post.rows.audit_events.at(-1))
assert.equal(audit.event_type, 'project.canon_reset')
assert.equal(audit.target_type, 'project')
assert.equal(audit.target_id, T.p)
assert.equal(audit.project_id, T.p)
assert.equal(audit.actor, owner)
const adetail = JSON.parse(audit.detail)
assert.deepEqual(adetail.tables, Object.fromEntries(RESET_TABLES.sort().map(t => [t, goneRows[t].size])), 'audit_events detail: counts per table')
assert.equal(adetail.portrait_files, 2)
assert.doesNotMatch(audit.detail, /[a-z]+_[0-9a-f]{16}/, 'audit_events detail: no ids')
const admin = JSON.parse(post.rows.admin_audit.at(-1))
assert.equal(admin.action, 'canon.reset')
assert.equal(admin.actor, 'Umur Gorur')
assert.equal(admin.via, 'api')
assert.equal(admin.target_email, null)
const mdetail = JSON.parse(admin.detail)
assert.equal(mdetail.selection_sha256, SELECTION)
assert.equal(mdetail.project_id, T.p)
assert.deepEqual([mdetail.facts, mdetail.entities], [7, 4])
assert.deepEqual(leaks(admin.detail), [], 'admin_audit detail: no fact or entity ids')
console.log('ok - --apply (after one re-read) removed exactly the target\'s canon rows and portrait files; the second project and every other row byte-identical; one audit_events and one admin_audit row')

// A second run: nothing to remove.
const dry2 = run(...base)
assert.equal(dry2.code, 0, dry2.out)
assert.match(dry2.out, /Nothing to remove/)
refused('second --apply: nothing to remove', applyArgs(exp), /nothing to remove/)

ins(`update extractions set status = 'done' where project_id = ?`, K.p)
console.log('reset-project-canon-check: all ok')
process.exit(0)
