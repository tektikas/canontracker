// Generates the landing illustrations from prompts.json through aiproxy images.
// Usage: AIPROXY_KEY="$(pass show <secret-entry> | head -1)" node scripts/brand/generate-art.mjs <out dir> [name...]
// ART_PROMPTS=<file> reads another prompts file (e.g. scripts/brand/app-art-prompts.json); AIPROXY_BASE_URL overrides the gateway.
// Writes <out dir>/<name>.png (sources stay outside public/; optimise them with ImageMagick, see README.md).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const [out, ...only] = process.argv.slice(2)
const key = process.env.AIPROXY_KEY
const model = process.env.ART_MODEL || 'codex/gpt-5.6-terra'
const gateway = (process.env.AIPROXY_BASE_URL || 'https://gateway.example/v1').replace(/\/$/, '')
if (!out || !key) throw new Error('Usage: AIPROXY_KEY=… node scripts/brand/generate-art.mjs <out dir> [name...]')
mkdirSync(out, { recursive: true })
const spec = JSON.parse(readFileSync(process.env.ART_PROMPTS || new URL('./prompts.json', import.meta.url), 'utf8'))

// The gateway gives up (502) when the image takes too long to start; try each image three times.
async function generate(name, asset, attempt = 1) {
  try { await once(name, asset) }
  catch (e) { if (attempt >= 3) throw e; console.error(`${e.message.slice(0, 120)} (retrying)`); await generate(name, asset, attempt + 1) }
}

async function once(name, { prompt, size }) {
  const res = await fetch(`${gateway}/images/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, prompt, size, n: 1, background: spec.background }),
    signal: AbortSignal.timeout(600_000),
  })
  const body = await res.json().catch(() => ({}))
  const { b64_json, url } = body.data?.[0] || {}
  if (!res.ok || (!b64_json && !url)) throw new Error(`${name}: HTTP ${res.status} ${JSON.stringify(body).slice(0, 300)}`)
  const png = b64_json ? Buffer.from(b64_json, 'base64') : await download(url)
  writeFileSync(join(out, `${name}.png`), png)
  console.log(`${name}: written`)
}

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(600_000) })
  if (!res.ok) throw new Error(`Image download failed (HTTP ${res.status})`)
  return new Uint8Array(await res.arrayBuffer())
}

const names = only.length ? only : Object.keys(spec.assets).filter(n => !existsSync(join(out, `${n}.png`)))
const results = await Promise.allSettled(names.map(n => generate(n, spec.assets[n])))
for (const r of results) if (r.status === 'rejected') console.error(r.reason.message)
if (results.some(r => r.status === 'rejected')) process.exitCode = 1
