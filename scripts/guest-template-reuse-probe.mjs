// Guest template reuse: node scripts/guest-template-reuse-probe.mjs <port>   (after pnpm build; starts its own server in a temporary directory)
// The guest demo's hidden template (server/utils/guest.ts) used to be built at every boot (~1,000 replay model_calls each, never
// used again). c196: a boot reuses the newest template while everything it is made of is unchanged and its rows and files are as
// built; otherwise it builds a new one. Each boot's line "[guest] demo template reused|built" is read from the server's output.
// 1. First boot builds; a guest copies it (0 model_calls copied). 2. Second boot on the same database: reused, 0 users, studios,
//    projects and model_calls added; guest-clone-probe passes on a copy of the reused template (same as a fresh one).
// 3. A changed sample asset builds a new one: one byte of a real asset the key hashes (Sherlock's SOURCES.md) is changed in a
//    probe-owned copy of .output (assets are bundled at build time; the repo's file is never touched), the boot from that copy
//    builds a template with a new key, and the boot from the real build after it builds again with the first key, not the changed.
// 4. A template row changed since its build (not intact) builds a new one. 5. A newer template a crash left half-built (no marker)
//    is never reused, and the complete older one isn't either (only the newest is used, the one ops' cleanup keeps): a new build.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { killOnExit, tempDir } from './lib/temp-dir.mjs'

const port = Number(process.argv[2])
if (!port) { console.error('usage: node scripts/guest-template-reuse-probe.mjs <port>'); process.exit(2) }
const root = new URL('..', import.meta.url).pathname
const base = `http://localhost:${port}`
const cwd = tempDir('guest-template-probe-') // removed on every exit, the server killed first (scripts/lib/temp-dir.mjs)
const dbPath = join(cwd, '.data/storybible.db')
const changedOutput = join(cwd, 'output-changed') // the probe's own copy of the build, outside the repo (goes with cwd)
const password = randomBytes(24).toString('hex')
const ok = msg => console.log(`ok - ${msg}`)
const gitStatus = () => execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })
const statusBefore = gitStatus()

let server
let out = ''
async function boot(output = join(root, '.output')) {
  out = ''
  server = killOnExit(spawn(process.execPath, [join(output, 'server/index.mjs')], { cwd, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NUXT_'))), PORT: String(port), HOST: 'localhost', NUXT_SESSION_PASSWORD: password, NUXT_MODEL_MODE: 'mock' } }))
  server.stdout.on('data', (d) => { out += d })
  for (let i = 0; i < 1200; i++) {
    const m = out.match(/\[guest\] demo template (reused|built)/)
    if (m) return m[1]
    if (/demo template failed/.test(out)) throw new Error(`template failed:\n${out}`)
    if (server.exitCode !== null || server.signalCode !== null) throw new Error(`server exited (${server.exitCode ?? server.signalCode}):\n${out}`)
    await delay(100)
  }
  throw new Error(`no template line within 120 s:\n${out}`)
}
async function stop() { // returns at once for a child that already exited (its close event may be gone); bounded otherwise
  if (!server || server.exitCode !== null || server.signalCode !== null) return
  const done = new Promise(r => server.once('exit', () => r(true)))
  server.kill('SIGTERM')
  if (await Promise.race([done, delay(15_000, false)])) return
  server.kill('SIGKILL')
  await Promise.race([done, delay(5_000)])
}
function counts() {
  const db = new DatabaseSync(dbPath, { timeout: 5000 })
  const n = t => db.prepare(`select count(*) n from ${t}`).get().n
  const c = { users: n('users'), studios: n('studios'), projects: n('projects'), model_calls: n('model_calls') }
  db.close()
  return c
}
function write(sql, ...args) { // only while the server is stopped
  const db = new DatabaseSync(dbPath, { timeout: 5000 })
  db.prepare(sql).run(...args)
  db.close()
}
function marker() { // the newest template's user and its stored key
  const db = new DatabaseSync(dbPath, { timeout: 5000 })
  const r = db.prepare(`select u.id user, s.guest_template m from users u join studios s on s.created_by = u.id where u.guest = 1 and u.email glob 'template-*@demo.invalid' order by u.created_at desc, u.rowid desc limit 1`).get()
  db.close()
  return { user: r.user, key: r.m && JSON.parse(r.m).key }
}
const newest = `(select s.id from users u join studios s on s.created_by = u.id where u.guest = 1 and u.email glob 'template-*@demo.invalid' order by u.created_at desc, u.rowid desc limit 1)`
async function guest() {
  const res = await fetch(`${base}/api/auth/guest`, { method: 'POST', headers: { 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.7` } })
  assert.equal(res.status, 200, 'guest made')
  return res.json()
}

try {
  assert.equal(await boot(), 'built', 'first boot builds the template')
  const g1 = await guest()
  assert.equal(g1.projects.length, 3)
  await stop()
  ok('first boot built the template; a guest copied it')

  const before = counts()
  assert.equal(await boot(), 'reused', `second boot reuses the template:\n${out}`)
  assert.deepEqual(counts(), before, 'the second boot added nothing')
  ok(`second boot reused it: 0 users, studios, projects, model_calls added (${JSON.stringify(before)})`)
  const g2before = counts()
  await guest()
  const g2 = counts()
  assert.deepEqual([g2.users - g2before.users, g2.projects - g2before.projects, g2.model_calls - g2before.model_calls], [1, 3, 0], 'a guest adds 1 user, 3 projects, 0 model_calls')
  ok('a guest from the reused template: 1 user, 3 projects, 0 model_calls')
  execFileSync(process.execPath, [join(root, 'scripts/guest-clone-probe.mjs'), base, dbPath], { stdio: 'inherit' })
  ok('guest-clone-probe green on a copy of the reused template')
  await stop()

  const { user: user0, key: key0 } = marker()
  const heading = readFileSync(join(root, 'server/assets/sherlock-holmes/SOURCES.md'), 'utf8').split('\n')[0]
  cpSync(join(root, '.output'), changedOutput, { recursive: true, verbatimSymlinks: true })
  const raw = join(changedOutput, 'server/chunks/raw')
  const hits = readdirSync(raw).filter(f => readFileSync(join(raw, f), 'utf8').includes(heading))
  assert.equal(hits.length, 1, `exactly one bundled copy of SOURCES.md: ${hits}`)
  const file = join(raw, hits[0])
  writeFileSync(file, readFileSync(file, 'utf8').replace(heading, heading.replace('sources', 'Sources'))) // one byte
  const b3 = counts()
  assert.equal(await boot(changedOutput), 'built', `a changed sample asset builds a new template:\n${out}`)
  const m3 = marker()
  assert.equal(counts().users, b3.users + 1, 'a new template user')
  assert.notEqual(m3.user, user0, 'the old template is not reused')
  assert.notEqual(m3.key, key0, 'the changed asset changed the key')
  await stop()
  ok('a changed sample asset (one byte of SOURCES.md in the build) built a new template with a new key')
  const b3b = counts()
  assert.equal(await boot(), 'built', `the asset put back builds again:\n${out}`)
  const m3b = marker()
  assert.equal(counts().users, b3b.users + 1, 'a new template user')
  assert.notEqual(m3b.key, m3.key, 'the key with the asset put back differs from the changed one')
  assert.equal(m3b.key, key0, 'the asset put back gives the first key again')
  await stop()
  ok('the asset put back built a new template whose key is the first one again, not the changed one')

  assert.equal(await boot(), 'reused', 'the new template is reused in turn')
  await stop()
  write(`update facts set statement = statement || ' (edited)' where rowid = (select f.rowid from facts f join projects p on p.id = f.project_id where p.studio_id = ${newest} limit 1)`)
  assert.equal(await boot(), 'built', 'a template changed since its build is not reused')
  await stop()
  ok('a template whose rows changed since its build was not reused')

  const hex = randomBytes(8).toString('hex')
  const at = new Date().toISOString()
  write(`insert into users (id, email, name, password_hash, created_at, guest) values (?, ?, 'Guest', 'guest', ?, 1)`, `usr_${hex}`, `template-${hex}@demo.invalid`, at)
  write(`insert into studios (id, name, created_by, created_at) values (?, 'Demo studio', ?, ?)`, `std_${hex}`, `usr_${hex}`, at)
  const b5 = counts()
  assert.equal(await boot(), 'built', 'a newer half-built template is never reused, nor an older one past it')
  assert.equal(counts().users, b5.users + 1)
  await guest()
  ok('a half-built newer template (no marker) made the boot build a new one; guests still work')
} finally {
  await stop()
}
assert.equal(gitStatus(), statusBefore, 'the probe changed no file in the repo')
ok('git status is as before the probe')
console.log('guest-template-reuse-probe: all passed')
