// Schema guard probe: node scripts/schema-guard-probe.mjs <port>   (run `pnpm build` first; uses only that port)
// The app may create its schema only on an empty database, and must refuse anything it can't migrate without changing it.
// A Swarm rollback starts an older image on a volume a newer one already migrated: before this guard, that image dropped every
// table and /api/health still said ok. Each case starts the built server in a temp folder on a prepared .data/storybible.db:
//   (a) user_version = SCHEMA_VERSION + 1 in WAL mode (a newer image's volume), (b) user_version 11 (no migration exists),
//   (c) user_version 0 with a table, (d) no database at all, (e) a version-16 database where a studio still holds data in the
//   retired AI key columns (a stored key), (f) a version-16 database whose studios hold none, with a call recorded as paid with a
//   studio key (staging has such rows).
// (a)–(c), (e): /api/health 503 { ok: false, error: 'DB_REFUSED', schema } on every request, one REFUSED line in the log, and
// after the server stops the .db file is byte-identical, the -wal holds nothing, the version, tables and rows are unchanged.
// (d): created, health 200 { ok: true, schema: SCHEMA_VERSION }.
// (f): migrated in place to SCHEMA_VERSION (migrate16): the retired columns are gone, every row and its other values kept; the
// retired call keeps its usage_source (RETIRED_USAGE_SOURCE) and cost 0 as history.
// The version-16 schema is the one in git at 5cf25b5 (the last build before 17); the retired column names come from db.ts.
// Every check runs even after a failure (so a run against an unguarded build shows what it did); exit 1 if any failed.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { RETIRED_KEY_COLUMNS, RETIRED_USAGE_SOURCE } from '../server/utils/db.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(process.argv[2])
if (!port) { console.log('usage: node scripts/schema-guard-probe.mjs <port>'); process.exit(1) }
const SCHEMA_VERSION = Number(/export const SCHEMA_VERSION = (\d+)/.exec(readFileSync(join(root, 'server/utils/db.ts'), 'utf8'))?.[1])
if (!SCHEMA_VERSION) throw new Error('SCHEMA_VERSION not found in server/utils/db.ts')

let failed = 0
const check = (name, got, want) => {
  if (isDeepStrictEqual(got, want)) return console.log(`ok    ${name}`)
  failed++
  const show = v => { const t = JSON.stringify(v); return t.length > 600 ? `${t.slice(0, 600)}… (${t.length} chars)` : t }
  console.log(`FAIL  ${name}\n        got:  ${show(got)}\n        want: ${show(want)}`)
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const peek = (file, fn) => { const d = new DatabaseSync(file, { readOnly: true }); try { return fn(d) } finally { d.close() } }
// What a database holds: its version, every schema entry and every row of every table.
const contents = file => peek(file, d => {
  const entries = d.prepare(`select type, name, sql from sqlite_master order by type, name`).all().map(r => ({ ...r }))
  const rows = Object.fromEntries(entries.filter(e => e.type === 'table').map(t => [t.name, d.prepare(`select * from "${t.name}" order by rowid`).all().map(r => ({ ...r }))]))
  return { user_version: d.prepare('pragma user_version').get().user_version, journal_mode: d.prepare('pragma journal_mode').get().journal_mode, entries, rows }
})

async function boot(dir, label) {
  const log = join(dir, 'server.log')
  const fd = openSync(log, 'w')
  const server = spawn(process.execPath, [join(root, '.output/server/index.mjs')], { cwd: dir, stdio: ['ignore', fd, fd],
    env: { ...process.env, PORT: String(port), HOST: 'localhost', NUXT_SESSION_PASSWORD: randomBytes(24).toString('hex'), NUXT_MODEL_MODE: 'mock' } })
  closeSync(fd)
  const exited = new Promise(r => server.once('exit', r))
  const base = `http://localhost:${port}`
  for (let i = 0; ; i++) {
    try { await fetch(`${base}/api/health`); break } catch {}
    if (i > 150 || server.exitCode !== null) { server.kill(); throw new Error(`${label}: server did not start (log: ${readFileSync(log, 'utf8').slice(-2000)})`) }
    await sleep(100)
  }
  const health = async () => { const r = await fetch(`${base}/api/health`); return { status: r.status, body: await r.json().catch(() => null) } }
  return { log, health, stop: async () => { server.kill(); await exited } }
}

// A refused database: the server stays up, health fails on every request, the log says why once, nothing in the file changes.
async function refused(label, version, prepare) {
  console.log(`-- (${label}) user_version ${version}`)
  const dir = mkdtempSync(join(tmpdir(), 'sb-guard-'))
  try {
    mkdirSync(join(dir, '.data'))
    const file = join(dir, '.data/storybible.db')
    const db = new DatabaseSync(file)
    prepare(db)
    db.close()
    check('prepared: no -wal left', existsSync(`${file}-wal`), false)
    const before = { hash: sha(file), contents: contents(file) }
    const app = await boot(dir, label)
    let first, second
    try {
      first = await app.health()
      await sleep(1500) // past the guest template (0.5 s after boot) and a checkpoint interval (1 s): any write would have happened
      second = await app.health()
    } finally { await app.stop() }
    const refusal = { ok: false, error: 'DB_REFUSED', schema: version }
    check('health is 503 DB_REFUSED with the found version', first, { status: 503, body: refusal })
    check('a later request is refused the same way (no retry into a write)', second, { status: 503, body: refusal })
    const lines = readFileSync(app.log, 'utf8').split('\n').filter(l => l.includes('[db] REFUSED'))
    check('the log has one REFUSED line naming the file and version', [lines.length, lines.length > 0 && lines[0].includes(`.data/storybible.db: schema version ${version}`)], [1, true])
    if (lines[0]) console.log(`        log: ${lines[0].trim()}`)
    check('the .db file is byte-identical (sha256)', sha(file), before.hash)
    check('the -wal holds nothing', existsSync(`${file}-wal`) ? statSync(`${file}-wal`).size : 0, 0)
    const after = contents(file)
    check('version and journal mode unchanged', [after.user_version, after.journal_mode], [before.contents.user_version, before.contents.journal_mode])
    check('schema entries unchanged', after.entries.map(e => `${e.type} ${e.name}`), before.contents.entries.map(e => `${e.type} ${e.name}`))
    check('schema SQL unchanged', isDeepStrictEqual(after.entries, before.contents.entries), true)
    check('rows unchanged', Object.fromEntries(Object.keys(before.contents.rows).map(t => [t, after.rows[t] ?? '(table gone)'])), before.contents.rows)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

const users = db => {
  db.exec(`create table users (id text primary key, email text not null unique, name text not null, created_at text not null)`)
  db.prepare('insert into users values (?, ?, ?, ?)').run('usr_guard', 'guard@schema-guard-probe.test', 'Ada', '2026-12-01T10:00:00.000Z')
}

// (a) the audit case: an older image on a volume a newer image already migrated (WAL, checkpointed).
await refused('a', SCHEMA_VERSION + 1, db => {
  db.exec('pragma journal_mode = wal')
  users(db)
  db.exec(`create table future_things (id text primary key, note text); insert into future_things values ('ft_1', 'added by a newer build')`)
  db.exec(`create index future_things_note on future_things(note)`)
  db.exec(`pragma user_version = ${SCHEMA_VERSION + 1}`)
  db.exec('pragma wal_checkpoint(truncate)')
})
// (b) a version no migration exists for.
await refused('b', 11, db => {
  users(db)
  db.exec(`create table facts (id text primary key, project_id text not null); insert into facts values ('fct_1', 'prj_1')`)
  db.exec('pragma user_version = 11')
})
// (c) version 0, but not empty: some other file, or a schema that never set its version.
await refused('c', 0, db => {
  db.exec(`create table notes (id integer primary key, body text); insert into notes (body) values ('not ours')`)
})

// A version-16 database as that build made it: its schema (git 5cf25b5), the retired columns it added in place (with
// model_calls.usage_source, added the same way), a studio, an ordinary model call and one recorded as paid with a studio key.
// keyHeld: the studio still holds a key in the retired columns.
const V16 = (() => {
  const old = execFileSync('git', ['show', '5cf25b5:server/utils/db.ts'], { cwd: root, encoding: 'utf8' })
  if (!/export const SCHEMA_VERSION = 16\b/.test(old)) throw new Error('5cf25b5 is not the version-16 db.ts')
  const start = old.indexOf('const SCHEMA = `') + 'const SCHEMA = `'.length
  return old.slice(start, old.indexOf('\n`\n', start))
})()
const RETIRED = Object.entries(RETIRED_KEY_COLUMNS).flatMap(([table, columns]) => columns.map(c => [table, c]))
function version16(db, keyHeld) {
  db.exec(V16)
  db.exec('alter table model_calls add column usage_source text; alter table model_calls add column cost_usd real')
  for (const [table, c] of RETIRED) db.exec(`alter table ${table} add column ${c} text`)
  db.prepare('insert into studios (id, name, created_by, created_at) values (?, ?, ?, ?)').run('std_guard', 'Guard studio', 'usr_guard', '2026-12-01T10:00:00.000Z')
  db.prepare(`insert into model_calls (id, purpose, model_id, prompt_version, target_type, target_id, input_refs, status, latency_ms, created_at, project_id, usage_source, cost_usd)
    values ('mc_guard', 'extract', 'muse-spark-1.3', 'extract-v8', 'document', 'doc_guard', '[]', 'ok', 12, '2026-12-01T10:00:00.000Z', 'prj_guard', 'provider', 0.0042)`).run()
  db.prepare(`insert into model_calls (id, purpose, model_id, prompt_version, target_type, target_id, input_refs, status, latency_ms, created_at, project_id, usage_source, cost_usd, ${RETIRED_KEY_COLUMNS.model_calls[0]})
    values ('mc_retired', 'answer', 'gpt-6.2-astra', 'answer-v5', 'question', 'q_guard', '[]', 'ok', 30, '2026-12-01T10:01:00.000Z', 'prj_guard', ?, 0, 'openai')`).run(RETIRED_USAGE_SOURCE)
  if (keyHeld) db.prepare(`update studios set ${RETIRED_KEY_COLUMNS.studios[0]} = 'meta', ${RETIRED_KEY_COLUMNS.studios[1]} = 'v1:sealed' where id = 'std_guard'`).run()
  db.exec('pragma user_version = 16')
}
// (e) version 16 with a studio still holding a key in the retired columns: dropping them would lose it, so it is refused.
await refused('e', 16, db => version16(db, true))

// (f) version 16 with the retired columns empty: migrated in place, nothing else changes.
{
  console.log('-- (f) user_version 16, no studio key data, a retired call in the ledger')
  const dir = mkdtempSync(join(tmpdir(), 'sb-guard-'))
  try {
    mkdirSync(join(dir, '.data'))
    const file = join(dir, '.data/storybible.db')
    const db = new DatabaseSync(file)
    version16(db, false)
    db.close()
    const app = await boot(dir, 'f')
    let h
    try { h = await app.health() } finally { await app.stop() }
    check('health 200, ok, current schema', [h.status, h.body?.ok, h.body?.schema], [200, true, SCHEMA_VERSION])
    check('no REFUSED line', readFileSync(app.log, 'utf8').includes('[db] REFUSED'), false)
    peek(file, (d) => {
      const columns = t => d.prepare(`pragma table_info(${t})`).all().map(r => r.name)
      check('the file is at the current version', d.prepare('pragma user_version').get().user_version, SCHEMA_VERSION)
      check('the retired columns are gone', RETIRED.filter(([t, c]) => columns(t).includes(c)), [])
      check('the studio row is kept', { ...d.prepare(`select id, name, created_by, created_at from studios where id = 'std_guard'`).get() }, { id: 'std_guard', name: 'Guard studio', created_by: 'usr_guard', created_at: '2026-12-01T10:00:00.000Z' })
      check('the model call is kept with its usage and cost', { ...d.prepare(`select id, purpose, model_id, status, usage_source, cost_usd from model_calls where id = 'mc_guard'`).get() }, { id: 'mc_guard', purpose: 'extract', model_id: 'muse-spark-1.3', status: 'ok', usage_source: 'provider', cost_usd: 0.0042 })
      check('the retired call is kept as history (its usage_source, cost 0)', { ...d.prepare(`select id, purpose, model_id, status, usage_source, cost_usd, created_at from model_calls where id = 'mc_retired'`).get() }, { id: 'mc_retired', purpose: 'answer', model_id: 'gpt-6.2-astra', status: 'ok', usage_source: RETIRED_USAGE_SOURCE, cost_usd: 0, created_at: '2026-12-01T10:01:00.000Z' })
      check('model_calls keeps both rows', d.prepare('select count(*) n from model_calls').get().n, 2)
    })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// (d) no database yet: created and served.
{
  console.log('-- (d) fresh data folder')
  const dir = mkdtempSync(join(tmpdir(), 'sb-guard-'))
  try {
    const app = await boot(dir, 'd')
    let h
    try { h = await app.health() } finally { await app.stop() }
    check('health 200, ok, current schema', [h.status, h.body?.ok, h.body?.schema], [200, true, SCHEMA_VERSION])
    check('no REFUSED line', readFileSync(app.log, 'utf8').includes('[db] REFUSED'), false)
    const file = join(dir, '.data/storybible.db')
    check('database created with the schema', peek(file, d => [d.prepare('pragma user_version').get().user_version, d.prepare(`select count(*) n from sqlite_master where type = 'table' and name = 'users'`).get().n]), [SCHEMA_VERSION, 1])
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

if (failed) { console.log(`schema guard probe: ${failed} check(s) FAILED`); process.exit(1) }
console.log('schema guard probe: all checks passed')
