// Temp folders go on every exit (scripts/lib/temp-dir.mjs): node scripts/temp-dir-check.mjs [--real <port>]
// Offline: tiny child scripts use the helper and end normally, throw, process.exit(3), get SIGTERM or SIGINT while waiting, get
// SIGTERM with their own SIGTERM handler (it runs and its exit code 7 stands), or get SIGTERM with a read-only subfolder inside their
// folder. Each holds a child process registered with killOnExit. After each, its folder is gone, the exit code is 0, 1, 3, 143, 130,
// 7 or 143, and the held child is dead. --real <port> (after pnpm build): guest-template-reuse-probe.mjs gets SIGTERM during its first boot; its
// guest-template-probe-* folder and its server are gone afterwards.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { killOnExit, tempDir } from './lib/temp-dir.mjs'

const root = new URL('..', import.meta.url).pathname
const helper = pathToFileURL(join(root, 'scripts/lib/temp-dir.mjs')).href
const work = tempDir('temp-dir-check-')
const ok = msg => console.log(`ok - ${msg}`)
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }

// Each child prints its folder (and the held child's pid), then does `end`.
const ENDS = {
  normal: { code: 0, end: '' },
  throw: { code: 1, end: `throw new Error('a failed assertion')` },
  exit: { code: 3, end: `process.exit(3)` },
  sigterm: { code: 143, signal: 'SIGTERM', end: `setInterval(() => {}, 1000)` },
  sigint: { code: 130, signal: 'SIGINT', end: `setInterval(() => {}, 1000)` },
  own_handler: { code: 7, signal: 'SIGTERM', says: 'own_handler_ran',
    end: `process.on('SIGTERM', () => { console.log('own_handler_ran'); process.exit(7) }); setInterval(() => {}, 1000)` },
  read_only: { code: 143, signal: 'SIGTERM',
    end: `mkdirSync(join(dir, 'ro', 'inner'), { recursive: true }); writeFileSync(join(dir, 'ro', 'inner', 'f'), 'x')
chmodSync(join(dir, 'ro', 'inner'), 0o555); chmodSync(join(dir, 'ro'), 0o555); setInterval(() => {}, 1000)` },
}
async function runChild(name, { code, signal, says, end }) {
  const file = join(work, `${name}.mjs`)
  writeFileSync(file, [
    `import { spawn } from 'node:child_process'`,
    `import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'`,
    `import { join } from 'node:path'`,
    `import { tempDir, killOnExit } from '${helper}'`,
    `const dir = tempDir('temp-dir-check-child-')`,
    `writeFileSync(join(dir, 'data.txt'), 'x'.repeat(1000))`,
    `const held = killOnExit(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }))`,
    `held.unref() // a script that ends with a server still running: exit kills it`,
    `console.log(JSON.stringify({ dir, pid: held.pid }))`,
    end,
  ].join('\n'))
  const child = killOnExit(spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'pipe'] }))
  let out = ''
  child.stdout.on('data', d => { out += d })
  child.stderr.on('data', () => {}) // the thrown case prints its stack
  const exited = new Promise(r => child.once('exit', (c, s) => r({ code: c, signal: s })))
  let info
  for (let i = 0; i < 100 && !info; i++) { try { info = JSON.parse(out.split('\n')[0]) } catch { await delay(50) } }
  assert.ok(info, `${name}: the child printed its folder`)
  assert.ok(info.dir.startsWith(tmpdir()), `${name}: the folder is under the temp dir`)
  if (signal) { assert.ok(existsSync(info.dir), `${name}: the folder exists while it waits`); child.kill(signal) }
  const result = await Promise.race([exited, delay(10_000, null)])
  assert.ok(result, `${name}: the child exited`)
  assert.equal(result.code, code, `${name}: exit code`)
  assert.equal(existsSync(info.dir), false, `${name}: the folder is gone`)
  if (says) assert.match(out, new RegExp(says), `${name}: the script's own handler ran`)
  for (let i = 0; i < 40 && alive(info.pid); i++) await delay(50)
  assert.equal(alive(info.pid), false, `${name}: the held child process is gone`)
  ok(`${name}: exit ${code}, folder and held child gone`)
}
for (const [name, c] of Object.entries(ENDS)) await runChild(name, c)

const at = process.argv.indexOf('--real')
if (at !== -1) {
  const port = Number(process.argv[at + 1])
  assert.ok(port, 'usage: --real <port>')
  assert.ok(existsSync(join(root, '.output/server/index.mjs')), 'needs pnpm build first')
  const probeDirs = () => new Set(readdirSync(tmpdir()).filter(n => n.startsWith('guest-template-probe-')))
  const before = probeDirs()
  const probe = killOnExit(spawn(process.execPath, [join(root, 'scripts/guest-template-reuse-probe.mjs'), String(port)], { stdio: 'ignore' }))
  let mine
  for (let i = 0; i < 600 && !mine; i++) {
    const up = await fetch(`http://localhost:${port}/api/health`, { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false)
    if (up) mine = [...probeDirs()].find(n => !before.has(n))
    else await delay(100)
  }
  assert.ok(mine, 'the probe made its folder and its server answers')
  console.log(`probe folder ${join(tmpdir(), mine)}, server up on ${port}; sending SIGTERM to the probe (pid ${probe.pid})`)
  const exited = new Promise(r => probe.once('exit', (c, s) => r({ code: c, signal: s })))
  probe.kill('SIGTERM')
  const result = await Promise.race([exited, delay(20_000, null)])
  assert.deepEqual(result, { code: 143, signal: null }, 'the probe exits 143')
  assert.equal(existsSync(join(tmpdir(), mine)), false, 'the probe folder is gone')
  let free = false
  for (let i = 0; i < 40 && !free; i++) {
    free = await new Promise(r => { const s = createServer(); s.once('error', () => r(false)); s.listen(port, 'localhost', () => s.close(() => r(true))) })
    if (!free) await delay(100)
  }
  assert.ok(free, 'the probe server is gone (its port is free)')
  ok('guest-template-reuse-probe killed during its first boot: folder and server gone')
}
console.log('temp-dir-check: all passed')
