// One large upload must not stop everyone else (#761): node scripts/upload-responsive-probe.mjs <port>
// (after pnpm build; starts its own server in a temporary directory, recorded mode)
// 22 Dec 2026: a 64 MB recording was collected in memory and then parsed byte by byte on the main thread, so the server
// answered nobody for 7.5 s and grew by about 1.2 GB. While each upload below runs, a separate thread keeps asking for the
// health check and a signed-in page's data; the server's own memory is read from /proc.
// 1. An unreadable 64 MB file (refused 415 once ffprobe has looked at it).
// 2. A real 64 MB WAV in the accepted shape, about 23 minutes (recorded mode has no transcript for it: 503, nothing stored).
// 3. A 16 MB voice clip.
// 4. Two unreadable 64 MB files at once.
// 5. Uploads cut off half way leave nothing behind in the temporary folder, and neither do the others.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { setTimeout as delay } from 'node:timers/promises'
import { killOnExit, tempDir } from './lib/temp-dir.mjs'

const port = Number(process.argv[2])
if (!port) { console.error('usage: node scripts/upload-responsive-probe.mjs <port>'); process.exit(2) }
const root = new URL('..', import.meta.url).pathname
const base = `http://localhost:${port}`
const MB = 1024 * 1024
const SLOWEST_MS = 500 // any other request, while an upload runs (7,453 ms before the fix)

const cwd = tempDir('upload-responsive-')
const tmp = join(cwd, 'tmp')
mkdirSync(tmp)
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NUXT_') && k !== 'NODE_OPTIONS'))
const server = killOnExit(spawn(process.execPath, [join(root, '.output/server/index.mjs')], { cwd, stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...env, PORT: String(port), HOST: 'localhost', TMPDIR: tmp, NUXT_SESSION_PASSWORD: 'x'.repeat(48), NUXT_MODEL_MODE: 'mock' } }))
for (let i = 0; ; i++) {
  if (await fetch(`${base}/api/health`).then(r => r.ok, () => false)) break
  assert.ok(i < 300, 'the server did not start')
  await delay(100)
}
const guest = await fetch(`${base}/api/auth/guest`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
assert.equal(guest.status, 200)
const cookie = guest.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')

const rss = () => Math.round(Number(readFileSync(`/proc/${server.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024)
async function upload(path, field, name, data) {
  const form = new FormData()
  form.append(field, new Blob([data]), name)
  const res = await fetch(base + path, { method: 'POST', headers: { cookie }, body: form })
  return { status: res.status, body: await res.json().catch(() => null) }
}
// The other people: on their own thread, so this process being busy sending the upload is not read as a slow server.
const others = `const { parentPort, workerData } = require('node:worker_threads')
let slowest = 0, asked = 0, failed = 0, on = true
parentPort.once('message', () => { on = false })
const ask = async (path) => { while (on) { const t = performance.now()
  await fetch(workerData.base + path, { headers: { cookie: workerData.cookie } }).then(async r => { await r.arrayBuffer(); if (!r.ok) failed++ }, () => { failed++ })
  slowest = Math.max(slowest, performance.now() - t); asked++; await new Promise(r => setTimeout(r, 20)) } }
parentPort.postMessage('ready')
Promise.all([ask('/api/health'), ask('/api/stats')]).then(() => { parentPort.postMessage({ slowest: Math.round(slowest), asked, failed }); parentPort.close() })`

const wrong = []
async function measured(label, growthMb, run) {
  const worker = new Worker(others, { eval: true, workerData: { base, cookie } })
  await new Promise(r => worker.once('message', r))
  await delay(200)
  const before = rss()
  let peak = before
  const timer = setInterval(() => { peak = Math.max(peak, rss()) }, 15)
  const t0 = performance.now()
  const result = await run()
  const took = Math.round(performance.now() - t0)
  clearInterval(timer)
  worker.postMessage('stop')
  const seen = await new Promise(r => worker.once('message', r))
  console.log(`${label}: ${[result].flat().map(r => r.status).join(', ')} in ${took} ms; others asked ${seen.asked} times, slowest ${seen.slowest} ms, failed ${seen.failed}; memory ${before} → ${peak} MB (+${peak - before})`)
  if (seen.slowest > SLOWEST_MS) wrong.push(`${label}: another request waited ${seen.slowest} ms (limit ${SLOWEST_MS})`)
  if (seen.failed) wrong.push(`${label}: ${seen.failed} other requests failed`)
  if (peak - before > growthMb) wrong.push(`${label}: memory grew by ${peak - before} MB (limit ${growthMb})`)
  return result
}

// Warm: the first upload loads code and starts ffprobe once.
assert.equal((await upload('/api/recordings', 'file', 'warm.mp3', Buffer.alloc(MB))).status, 415)

const junk = Buffer.alloc(64 * MB, 'not audio ')
assert.equal((await measured('unreadable 64 MB recording', 160, () => upload('/api/recordings', 'file', 'junk.mp3', junk))).status, 415)

// A quiet tone, mono 16-bit 24 kHz: 64 MB to the byte.
const wav = Buffer.alloc(64 * MB)
wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40)
for (let i = 44; i < wav.length; i += 2) wav.writeInt16LE(((i >> 1) % 100) * 20 - 1000, i)
const real = await measured('real 64 MB WAV', 320, () => upload('/api/recordings', 'file', 'take.wav', wav))
assert.equal(real.status, 503, JSON.stringify(real.body))

assert.equal((await measured('16 MB voice clip', 100, () => upload('/api/voice/transcribe', 'audio', 'clip.webm', junk.subarray(0, 16 * MB)))).status, 415)

const two = await measured('two 64 MB recordings at once', 240, () => Promise.all([1, 2].map(n => upload('/api/recordings', 'file', `junk-${n}.mp3`, junk))))
assert.deepEqual(two.map(r => r.status), [415, 415])

// A person closes the tab half way.
await Promise.all([1, 2, 3].map(() => new Promise((resolve) => {
  const req = request(`${base}/api/recordings`, { method: 'POST', headers: { cookie, 'content-type': 'multipart/form-data; boundary=cut', 'content-length': String(40 * MB) } })
  req.on('error', () => {}).on('close', resolve)
  req.write('--cut\r\nContent-Disposition: form-data; name="file"; filename="cut.mp3"\r\n\r\n')
  req.write(junk.subarray(0, 8 * MB), () => setTimeout(() => req.destroy(), 200))
})))
for (let i = 0; i < 30 && readdirSync(tmp).length; i++) await delay(100)
if (readdirSync(tmp).length) wrong.push(`left behind in the temporary folder: ${readdirSync(tmp).join(', ')}`)
assert.ok(await fetch(`${base}/api/health`).then(r => r.ok, () => false), 'the server still answers after cut-off uploads')

assert.equal(server.exitCode, null)
if (wrong.length) { console.error(`FAILED\n- ${wrong.join('\n- ')}`); process.exit(1) }
console.log('upload-responsive probe passed')
process.exit(0)
