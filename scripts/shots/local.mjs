// One command for the whole job: a throwaway local server, the shots admin, the runner, cleanup.
//   pnpm build && node scripts/shots/local.mjs [run.mjs options: --only a,b --theme light --viewport mobile --out dir --palette id --keep-going]
// Starts the built app (.output) on a free localhost port with its own empty .data in a temp directory, the default (mock) AI mode and
// no other environment of yours (NUXT_* and STRIPE_* are dropped). It signs up the shots admin, restarts the server with that user as a
// site admin so the runner can raise the Free plan's seat limit (the Team page then shows the invite form), runs scripts/shots/run.mjs
// against it, then stops the server and deletes the temp directory. Real data is never touched; the runner itself refuses any host but localhost.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { prepareAdmin } from './states.mjs'
import { killOnExit, tempDir } from '../lib/temp-dir.mjs'

const ROOT = new URL('../../', import.meta.url).pathname
const entry = join(ROOT, '.output/server/index.mjs')
if (!existsSync(entry)) { console.error('No build: run `pnpm build` first (.output/server/index.mjs is missing).'); process.exit(2) }
if (process.argv.slice(2).some(a => /^https?:\/\//.test(a) || a === '--prepare-admin')) { console.error('local.mjs starts its own server: pass only run.mjs options (--only, --theme, --viewport, --out, --palette, --keep-going).'); process.exit(2) }

const port = await new Promise((ok, fail) => {
  const s = createServer().once('error', fail).listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => ok(p)) })
})
const base = `http://localhost:${port}`
const data = tempDir('canontracker-shots-data-')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(NUXT_|STRIPE_|NITRO_)/.test(k)))
const password = randomBytes(24).toString('hex')

let server = null
const start = async (extra = {}) => {
  server = killOnExit(spawn(process.execPath, [entry], { cwd: data, env: { ...env, HOST: 'localhost', PORT: String(port), NUXT_SESSION_PASSWORD: password, NUXT_MODEL_MODE: 'mock', ...extra }, stdio: 'ignore' }))
  for (let i = 0; i < 300; i++) {
    if (server.exitCode !== null) throw new Error(`the server exited early (code ${server.exitCode})`)
    try { if ((await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) })).ok) return } catch {}
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error('the server did not answer /api/health in 60 s')
}
const stop = () => new Promise((done) => {
  if (!server || server.exitCode !== null) return done()
  server.once('exit', () => done())
  server.kill()
})

let status = 1
try {
  await start()
  const admin = await prepareAdmin(base)
  await stop()
  await start({ NUXT_SITE_ADMINS: admin })
  console.log(`local server ${base} (empty data in ${data}), shots admin ${admin}`)
  status = await new Promise((done) => {
    const run = killOnExit(spawn(process.execPath, [join(ROOT, 'scripts/shots/run.mjs'), base, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env }), 'SIGTERM') // run.mjs removes its own temp folder
    run.on('exit', code => done(code ?? 1))
  })
}
catch (e) { console.error(e.message) }
finally {
  await stop()
}
process.exit(status)
