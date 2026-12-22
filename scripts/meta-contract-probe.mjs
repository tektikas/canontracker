// Runs CanonTracker's real Meta Model API code paths (extraction, Ask, image generation) against responses Meta really
// returned, replayed by scripts/meta-fake.mjs. Start both first:
//   node scripts/meta-fake.mjs 4281
//   HOST=localhost PORT=4280 NUXT_SESSION_PASSWORD=<32+ chars> NUXT_MODEL_MODE=live NUXT_META_API_KEY=fixture \
//     NUXT_META_BASE_URL=http://localhost:4281/v1 node .output/server/index.mjs
//   node scripts/meta-contract-probe.mjs http://localhost:4280 http://localhost:4281
// Checks: the app parses each real envelope (success, 400, 404, image b64), every top-level key it sends was in a request
// Meta accepted (2xx) on that endpoint, the Bearer key is sent, and failures are shown, never replaced with recorded output.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'

const app = process.argv[2] ?? 'http://localhost:4280'
const fake = process.argv[3] ?? 'http://localhost:4281'
const dataDir = process.argv[4] ?? ''
const dir = new URL('../server/assets/meta-fixtures/', import.meta.url)
const fixtures = Object.fromEntries(readdirSync(dir).map(f => [f.slice(0, -5), JSON.parse(readFileSync(new URL(f, dir), 'utf8'))]))
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }

// Keys Meta accepted per endpoint, from the recorded 2xx requests.
const accepted = {}
for (const f of Object.values(fixtures)) {
  if (f.status < 200 || f.status >= 300 || !f.request.body) continue
  const set = accepted[f.request.path] ??= new Set()
  Object.keys(f.request.body).forEach(k => set.add(k))
}

// c195: NUXT_MODEL_MODE=live, or its old name meta (check-all starts this server with meta), reads as live.
check('/api/health says the model mode is live', (await fetch(`${app}/api/health`).then(r => r.json())).model, 'live')

let cookie = ''
async function api(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(app + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0])
  if (set.length) cookie = set.join('; ')
  const text = await res.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  return { status: res.status, data }
}
const queue = names => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: names }) }).then(r => r.json())
// What the app sent since the last call; every request must have used a queued fixture of the right endpoint.
async function sent(label, n, path) {
  const { requests, queued } = await fetch(`${fake}/_requests`).then(r => r.json())
  check(`${label}: ${n} request(s) to ${path}, queue drained`, { n: requests.length, paths: [...new Set(requests.map(r => r.path))], queued }, { n, paths: [`/v1${path}`], queued: [] })
  for (const r of requests) {
    assert.ok(r.bearer, `${label}: Bearer key sent`)
    const unknown = Object.keys(r.body).filter(k => !accepted[path]?.has(k))
    check(`${label}: request keys ${Object.keys(r.body).join(', ')} were all accepted by Meta on ${path}`, unknown, [])
  }
  return requests
}

await fetch(`${fake}/_requests`) // start clean
const run = Date.now().toString(36)
// /api/model-calls is site-admin only (c142): the first account is the one the server lists in NUXT_SITE_ADMINS (METRICS_ADMIN_EMAIL;
// scripts/check-all.mjs signs it up and restarts the server with its id).
const METRICS_ADMIN = process.env.METRICS_ADMIN_EMAIL
assert.equal((await (METRICS_ADMIN ? api('/api/auth/login', { email: METRICS_ADMIN, password: 'correct horse battery staple' }) : api('/api/auth/signup', { name: 'Contract', email: `contract-${run}@meta-probe.test`, password: 'correct horse' }))).status, 200)
const studio = (await api('/api/studios', { name: 'Contract Studio' })).data
const project = (await api('/api/projects', { auto_extract: true, name: 'Contract', studio_id: studio.id })).data
assert.ok(project.id, 'project created')
const projectId = project.id

// 1. Extraction. A sample loads from its recording even in live mode (no model call); then re-extracting its 3 documents makes
// one chat call each. The real envelope parses; its content is a verdict object, not {"candidates":[…]}, so no candidates
// come out (and none are invented). The preloaded canon stays.
const load = await api('/api/demo/load', { set: 'lantern-row' })
check('demo load in live mode replays, no model call', { status: load.status, facts: load.data.facts, candidates: load.data.results.map(r => r.candidates ?? 0) }, { status: 200, facts: 5, candidates: [0, 0, 0] })
await queue(['chat-json-schema', 'chat-json-schema', 'chat-json-schema'])
const lanternDocs = await fetch(`${app}/api/documents`, { headers: { cookie } }).then(r => r.json())
for (const d of lanternDocs) await api(`/api/documents/${d.id}/extract`, {})
const extract = await sent('extract', 3, '/chat/completions')
check('extract request: system + user messages, temperature 0', extract.map(r => [r.body.messages.map(m => m.role), r.body.temperature]), Array(3).fill([['system', 'user'], 0]))

// 2. Ask: a real 200 envelope with JSON content that is not an answer → "unknown", no error.
const question = 'Where is Ines at 20:30 on Day 1?'
await queue(['chat-json-schema'])
let ask = await api('/api/qa', { question })
check('ask with a real 200 envelope', { status: ask.status, answer: ask.data.status, error: ask.data.model_error }, { status: 200, answer: 'unknown', error: null })
await sent('ask', 1, '/chat/completions')

// 3. Ask against Meta's real 404 and 400 bodies: no recorded fallback. What the Ask answer carries (stored in the conversation
// and read by every member) is the plain sentence; Meta's own code and message stay in the model-call trace (site admins only).
const lastFailure = async () => (await api('/api/model-calls')).data.find(c => c.purpose === 'answer' && c.status === 'failed')?.error
await queue(['error-bad-model'])
ask = await api('/api/qa', { question })
check('ask with real 404 model_not_found: a plain sentence, no recorded fallback', [ask.data.status, ask.data.answer, ask.data.model_error],
  ['source_only', null, 'Model call failed: the AI service couldn’t handle this request. Nothing was replaced with recorded output.'])
check('…and Meta’s code and message in the trace', await lastFailure(), 'Model call failed: AI provider error 404 — model_not_found: The requested model was not found. Nothing was replaced with recorded output.')
await sent('ask 404', 1, '/chat/completions')
await queue(['error-bad-param'])
ask = await api('/api/qa', { question })
assert.equal(ask.data.model_error, 'Model call failed: the AI service couldn’t handle this request. Nothing was replaced with recorded output.')
assert.match(await lastFailure(), /^Model call failed: AI provider error 400 — only `"auto"` is supported for `tool_choice`/)
console.log('ok  ask with real 400 (code null): a plain sentence, Meta’s message in the trace')
await sent('ask 400', 1, '/chat/completions')

// 4. Image generation with the real b64_json envelope (webp; the image is the real one, downscaled for the repo).
const entity = (await api('/api/entities')).data.find(e => e.name === 'Ines')
await queue(['images-b64'])
const img = await api('/api/images', { target_type: 'entity', target_id: entity.id, prompt: 'Ines at the furnace', n: 1 })
check('image from real b64_json', { status: img.status, n: img.data.length, mime: img.data[0]?.mime, model: img.data[0]?.model_id }, { status: 200, n: 1, mime: 'image/webp', model: 'muse-image-1.0' })
const imgReq = await sent('image', 1, '/images/generations')
check('image request: model, prompt, n', [imgReq[0].body.model, imgReq[0].body.n, typeof imgReq[0].body.prompt], ['muse-image-1.0', 1, 'string'])

// 5. Every call above is in model_calls: ok rows for the parsed envelopes, failed rows for the 404 and 400.
const rows = (await api('/api/model-calls')).data.map(c => `${c.purpose}:${c.status}`)
for (const want of ['extract:ok', 'answer:ok', 'answer:failed', 'image:ok']) assert.ok(rows.includes(want), `model_calls has ${want} (${rows.join(', ')})`)
check('model_calls: 2 failed answers recorded', rows.filter(r => r === 'answer:failed').length, 2)

// 6. The fake refuses a fixture for the wrong endpoint, so a probe can't pass on the wrong code path.
await queue(['images-b64'])
await api('/api/qa', { question })
const wrong = await fetch(`${fake}/_requests`).then(r => r.json())
check('fake refuses a fixture queued for another endpoint', wrong.requests.length, 1)

// 7. A continuity check of a private draft that fails on Meta's real 400: the error reaches the writer, and the failed run's
// trace (it holds the draft text) is the author's alone on both trace endpoints.
const draft = `Ines waits alone by the furnace at 20:30 on Day 1 (${run}).`
await queue(['error-responses-bad-combo'])
const cty = await api('/api/continuity', { text: draft })
check('continuity on a real 400: Meta\'s message shown', [cty.status, /^Continuity check failed: AI provider error 400/.test(cty.data.message)], [503, true])
await sent('continuity 400', 1, '/responses')
const mine = (await api('/api/agents/runs?purpose=continuity')).data
check('author: the failed run is in agent activity', mine.map(r => [r.status, r.steps.some(s => s.input?.includes(draft))]), [['failed', true]])
check('author: and in the model-call trace', (await api('/api/model-calls')).data.some(c => c.purpose === 'continuity' && c.input?.includes(draft)), true)
check('author: no report for a failed run', (await api(`/api/continuity/${mine[0].id}`)).status, 404)
const link = (await api('/api/team/invites', { role: 'editor', days: 1 })).data
const owner = cookie
cookie = ''
assert.equal((await api('/api/auth/signup', { name: 'Other', email: `contract-other-${run}@meta-probe.test`, password: 'correct horse' })).status, 200)
check('another editor joins', (await api(`/api/invites/${link.token}/accept`, {})).status, 200)
// Agent activity is site-admin only too (c155): the other editor is refused, so the draft text can't reach them there either.
const theirRuns = await api('/api/agents/runs?purpose=continuity')
const theirRun = await api(`/api/agents/runs?run=${mine[0].id}`)
check('other editor: agent activity is refused (site admins only), by list and by id, with no run or draft text', [theirRuns.status, theirRun.status, JSON.stringify([theirRuns.data, theirRun.data]).includes(draft)], [403, 403, false])
const theirs = await api('/api/model-calls')
check('other editor: the model-call trace is refused (site admins only), so it holds neither the run nor the draft text', [theirs.status, JSON.stringify(theirs.data).includes(draft)], [403, false])

// 7b. Image generation declined by content policy (real 400 content_policy_violation, recorded 9 Dec 2026) vs another 400:
// - Member (non-site-admin editor) gets HTTP 422 IMAGE_DECLINED with the exact plain sentence, no provider wording, no image row or file.
// - Agent over MCP (ct_images generate) gets code IMAGE_DECLINED with the same plain sentence.
// - Site admin gets HTTP 422 IMAGE_DECLINED and also reads the provider's own words.
// - model_calls records the declined call at $0 (usage_source none) with the provider code/message so it stands apart from a fault.
// - Right after it, a different 400 still returns today's 503 MODEL_UNAVAILABLE plain sentence and its own fault row.
{
  const DECLINED_PLAIN = 'The image AI declined this request because of its content rules. No image was saved. Blood, nudity, intimacy and drugs are often declined: describe the appearance, clothes or setting instead, or upload your own picture.'
  const imagesBefore = (await api(`/api/images?target_type=entity&target_id=${entity.id}`)).data.images.length
  const portraitDir = dataDir && projectId ? join(dataDir, 'portraits', projectId) : ''
  const filesBefore = portraitDir && existsSync(portraitDir) ? readdirSync(portraitDir).sort() : null

  await queue(['error-image-declined'])
  const declined = await api('/api/images', { target_type: 'entity', target_id: entity.id, prompt: 'Ines with a bloodied cloak', n: 1 })
  check('image declined (member): 422 IMAGE_DECLINED with exact plain text', {
    status: declined.status,
    statusMessage: declined.data.statusMessage,
    code: declined.data.data?.code,
    message: declined.data.message,
  }, {
    status: 422,
    statusMessage: 'IMAGE_DECLINED',
    code: 'IMAGE_DECLINED',
    message: DECLINED_PLAIN,
  })
  await sent('image declined (member)', 1, '/images/generations')

  const tok = (await api('/api/agent-tokens', { name: `Contract images ${run}`, level: 'full' })).data
  assert.ok(tok?.secret, 'created full MCP token')
  await queue(['error-image-declined'])
  const mcpRes = await fetch(`${app}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.secret}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ct_images', arguments: { action: 'generate', target_type: 'entity', target: entity.id, prompt: 'Ines with a bloodied cloak', n: 1 } } }),
  })
  const mcpPayload = JSON.parse((await mcpRes.json()).result?.content?.[0]?.text ?? '{}')
  check('image declined (MCP ct_images): code IMAGE_DECLINED with plain line', mcpPayload.error, { code: 'IMAGE_DECLINED', message: DECLINED_PLAIN })
  await sent('image declined (MCP)', 1, '/images/generations')

  await queue([{ fixture: 'images-b64', status: 400 }])
  const other400 = await api('/api/images', { target_type: 'entity', target_id: entity.id, prompt: 'Ines at the furnace', n: 1 })
  check('different image 400 (member): still 503 MODEL_UNAVAILABLE with today’s plain text', {
    status: other400.status,
    statusMessage: other400.data.statusMessage,
    message: other400.data.message,
  }, {
    status: 503,
    statusMessage: 'MODEL_UNAVAILABLE',
    message: 'Image generation failed: the AI service couldn’t handle this request. No image was saved.',
  })
  await sent('image other 400', 1, '/images/generations')

  check('declined and failed image calls saved no image row', (await api(`/api/images?target_type=entity&target_id=${entity.id}`)).data.images.length, imagesBefore)
  if (filesBefore) check('declined and failed image calls wrote no image file', readdirSync(portraitDir).sort(), filesBefore)

  cookie = owner
  const isSiteAdmin = (await api('/api/me')).data.user.site_admin
  await queue(['error-image-declined'])
  const adminDeclined = await api('/api/images', { target_type: 'entity', target_id: entity.id, prompt: 'Ines with a bloodied cloak', n: 1 })
  check('image declined (site admin): 422 IMAGE_DECLINED with plain text and provider words', {
    status: adminDeclined.status,
    statusMessage: adminDeclined.data.statusMessage,
    code: adminDeclined.data.data?.code,
    hasPlain: adminDeclined.data.message?.includes(DECLINED_PLAIN),
    hasProvider: isSiteAdmin
      ? adminDeclined.data.message?.includes('content_policy_violation') && adminDeclined.data.message?.includes('content management policy')
      : adminDeclined.data.message === DECLINED_PLAIN,
  }, {
    status: 422,
    statusMessage: 'IMAGE_DECLINED',
    code: 'IMAGE_DECLINED',
    hasPlain: true,
    hasProvider: true,
  })
  await sent('image declined (site admin)', 1, '/images/generations')
  check('site admin declined call saved no image row', (await api(`/api/images?target_type=entity&target_id=${entity.id}`)).data.images.length, imagesBefore)
  if (filesBefore) check('site admin declined call wrote no image file', readdirSync(portraitDir).sort(), filesBefore)

  const imgCalls = (await api('/api/model-calls')).data.filter(c => c.purpose === 'image' && c.status === 'failed')
  const declinedRow = imgCalls.find(c => c.error?.includes('content_policy_violation'))
  const faultRow = imgCalls.find(c => c.error?.startsWith('Image generation failed: AI provider error 400'))
  check('model_calls: declined call recorded at $0 and distinct from a 400 fault', {
    hasDeclined: !!declinedRow && !declinedRow.error.startsWith('Image generation failed:'),
    declinedProviderMsg: !!declinedRow?.error?.includes('content management policy'),
    declinedZeroCost: declinedRow?.cost_usd === 0 && declinedRow?.usage_source === 'none',
    hasFault: !!faultRow,
  }, {
    hasDeclined: true,
    declinedProviderMsg: true,
    declinedZeroCost: true,
    hasFault: true,
  })
}

// Voice checks below turn off auto_extract on this project (lantern-row already claimed the calendar suggestion) so
// background=1 imports do not race extra /chat/completions calls against the fake's queue.
assert.equal((await api(`/api/projects/${project.id}`, { auto_extract: false }, 'PATCH')).status, 200)

function makeWav(seconds, rate = 16_000, fill) {
  const pcmLen = seconds * rate * 2
  const wav = Buffer.alloc(44 + pcmLen)
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + pcmLen, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(pcmLen, 40)
  if (fill) {
    const samples = new Int16Array(wav.buffer, wav.byteOffset + 44, seconds * rate)
    fill(samples, rate)
  }
  return wav
}

// Raw node:http multipart upload to /api/recordings so we observe the exact arrival time of every byte (or drop mid-delay).
function rawUploadRecording(filename, wavBuf, fields = {}, { dropAfterMs } = {}) {
  const bnd = `----recalive${run}${Math.random().toString(36).slice(2)}`
  const parts = []
  for (const [k, v] of Object.entries(fields))
    parts.push(Buffer.from(`--${bnd}\r\ncontent-disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`))
  parts.push(Buffer.from(`--${bnd}\r\ncontent-disposition: form-data; name="file"; filename="${filename}"\r\ncontent-type: audio/wav\r\n\r\n`))
  parts.push(wavBuf)
  parts.push(Buffer.from(`\r\n--${bnd}--\r\n`))
  const payload = Buffer.concat(parts)
  return new Promise((resolve, reject) => {
    const u = new URL('/api/recordings', app)
    const times = []
    const chunks = []
    let status = 0, headers = {}, startAt = 0, dropped = false, dropTimer = null
    const req = httpRequest(u, {
      method: 'POST',
      headers: { cookie, 'content-type': `multipart/form-data; boundary=${bnd}`, 'content-length': payload.length },
    }, (res) => {
      status = res.statusCode ?? 0
      headers = res.headers
      res.on('data', (c) => { times.push(Date.now()); chunks.push(c) })
      res.on('end', () => {
        if (dropTimer) clearTimeout(dropTimer)
        if (!dropped) resolve({ status, headers, startAt, times, endAt: Date.now(), body: Buffer.concat(chunks).toString('utf8') })
      })
      res.on('error', (e) => { if (!dropped) reject(e) })
    })
    req.on('error', (e) => { if (!dropped) reject(e) })
    startAt = Date.now()
    req.end(payload)
    if (dropAfterMs != null) {
      dropTimer = setTimeout(() => {
        dropped = true
        req.destroy()
        resolve({ dropped: true, status, headers, startAt, times })
      }, dropAfterMs)
    }
  })
}

const baseTurns = fixtures['asr-transcribe'].body.turns

// 8. Keep-alive (25 s delay with background=1) + client disconnect mid-delay, run concurrently.
{
  // Distinct clip lengths so meta-fake routes the 25 s delay to the keep-alive clip and the 4 s delay to the dropped clip.
  const keepAliveWav = makeWav(2, 16_000) // ~64 KB
  const dropWav = makeWav(4, 16_000) // ~128 KB
  const keepName = `keepalive-${run}.wav`
  const dropName = `dropped-${run}.wav`
  await queue([
    { fixture: 'asr-transcribe', bytes_lt: 96_000, delay_ms: 25_000 },
    { fixture: 'asr-transcribe', bytes_gt: 96_000, delay_ms: 4_000, content: `Dropped client take (${run}).` },
  ])
  const [kept, dropped] = await Promise.all([
    rawUploadRecording(keepName, keepAliveWav, { background: '1' }),
    (async () => {
      const d = await rawUploadRecording(dropName, dropWav, { background: '1' }, { dropAfterMs: 1_500 })
      // Wait for the server to finish importing the recording even though the client dropped the connection.
      let found = null
      for (let i = 0; i < 40 && !found; i++) {
        await new Promise(r => setTimeout(r, 250))
        const docs = (await api('/api/documents')).data
        found = docs.find(x => x.name === dropName)
      }
      const health = await fetch(`${app}/api/health`).then(r => r.status)
      return { ...d, found, health }
    })(),
  ])
  const marks = [kept.startAt, ...kept.times, kept.endAt]
  let maxGap = 0
  for (let i = 1; i < marks.length; i++) maxGap = Math.max(maxGap, marks[i] - marks[i - 1])
  assert.ok(kept.times.length >= 2, `keep-alive sent multiple chunks during 25 s delay (got ${kept.times.length}, first byte after ${(kept.times[0] ?? kept.endAt) - kept.startAt} ms)`)
  assert.ok(maxGap <= 12_000, `keep-alive max gap between bytes was ${maxGap} ms (> 12000 ms)`)
  check('keep-alive headers (200, json, no-store/no-transform, x-accel-buffering)', [
    kept.status,
    String(kept.headers['content-type']).startsWith('application/json'),
    String(kept.headers['cache-control']).includes('no-store') && String(kept.headers['cache-control']).includes('no-transform'),
    kept.headers['x-accel-buffering'],
    kept.body.startsWith(' '),
  ], [200, true, true, 'no', true])
  const parsed = JSON.parse(kept.body)
  check('keep-alive body parses and recording is stored with passages', [
    parsed.results?.[0]?.status,
    (await api(`/api/documents/${parsed.results?.[0]?.document_id}`)).data.passages.length,
  ], ['imported', baseTurns.length])
  console.log(`ok  keep-alive 25 s: ${kept.times.length} chunks, first byte ${(kept.times[0] - kept.startAt)} ms, max gap ${maxGap} ms`)

  check('client disconnect mid-delay: recording still stored and server healthy', [
    dropped.dropped,
    Boolean(dropped.found?.id),
    dropped.health,
  ], [true, true, 200])
  const { requests: kaReqs, queued: kaQueued } = await fetch(`${fake}/_requests`).then(r => r.json())
  check('keep-alive + disconnect: both voice requests ran, queue drained', [kaReqs.length, kaQueued], [2, []])
}

// 9. Provider failure (500) with and without background=1.
{
  const clip = makeWav(2, 16_000, s => { for (let i = 0; i < s.length; i++) s[i] = Math.round(Math.sin(i / 8) * 1500) })
  const docsBefore = (await api('/api/documents')).data.length
  // 500 is retried 3 more times (4 tries total) for recordings.
  await queue(Array.from({ length: 4 }, () => ({ fixture: 'asr-transcribe', status: 500 })))
  const bg = await rawUploadRecording(`fail-bg-${run}.wav`, clip, { background: '1' })
  const bgData = JSON.parse(bg.body)
  check('provider 500 with background=1: 200 with error result and plain sentence', [
    bg.status,
    bgData.results?.[0]?.filename,
    bgData.results?.[0]?.status,
    bgData.results?.[0]?.error,
  ], [200, `fail-bg-${run}.wav`, 'error', 'Transcription failed: the AI service isn’t available right now. No transcript was saved.'])
  check('provider 500 with background=1: nothing stored', (await api('/api/documents')).data.length, docsBefore)
  const bgReqs = await fetch(`${fake}/_requests`).then(r => r.json())
  check('provider 500 with background=1: 4 tries, queue drained', [bgReqs.requests.length, bgReqs.queued], [4, []])

  await queue(Array.from({ length: 4 }, () => ({ fixture: 'asr-transcribe', status: 500 })))
  const fgForm = new FormData()
  fgForm.append('file', new Blob([clip], { type: 'audio/wav' }), `fail-fg-${run}.wav`)
  const fgRes = await fetch(`${app}/api/recordings`, { method: 'POST', headers: { cookie }, body: fgForm })
  check('provider 500 without background=1: still 503', fgRes.status, 503)
  check('provider 500 without background=1: nothing stored', (await api('/api/documents')).data.length, docsBefore)
  const fgReqs = await fetch(`${fake}/_requests`).then(r => r.json())
  check('provider 500 without background=1: 4 tries, queue drained', [fgReqs.requests.length, fgReqs.queued], [4, []])
}

// 10. Retries: 2-piece recording with 503 on piece 2, 503 on every try, 400 (no retry), dictation 503 (no retry).
{
  const docsBefore = (await api('/api/documents')).data.length
  // 3 min 10 s silence at 16 kHz -> piece 0 = 3 min (~5.76 MB), piece 1 = 10 s (~320 KB).
  const twoPiece = makeWav(190, 16_000)
  await queue([
    { fixture: 'asr-transcribe', bytes_gt: 1_000_000 },
    { fixture: 'asr-transcribe', bytes_lt: 1_000_000, status: 503 },
    { fixture: 'asr-transcribe', bytes_lt: 1_000_000 },
  ])
  const retryForm = new FormData()
  retryForm.append('file', new Blob([twoPiece], { type: 'audio/wav' }), `retry-two-${run}.wav`)
  const retryRes = await fetch(`${app}/api/recordings`, { method: 'POST', headers: { cookie }, body: retryForm })
  const retryData = await retryRes.json()
  check('retry 2-piece recording: 200 imported', [retryRes.status, retryData.results?.[0]?.status], [200, 'imported'])
  const retryReqs = await fetch(`${fake}/_requests`).then(r => r.json())
  check('retry 2-piece: exactly 3 requests (piece 1 once, piece 2 twice), queue drained', [
    retryReqs.requests.length,
    retryReqs.requests.filter(r => r.bytes > 1_000_000).length,
    retryReqs.requests.filter(r => r.bytes < 1_000_000).length,
    retryReqs.queued,
  ], [3, 1, 2, []])
  const retryDoc = (await api(`/api/documents/${retryData.results[0].document_id}`)).data
  const expectedTwoTimes = [0, 3 * 60_000].flatMap(off => baseTurns.map(t => [t.startMs + off, t.endMs + off]))
  check('retry 2-piece: turns from both pieces with shifted times', retryDoc.passages.map(p => [p.start_ms, p.end_ms]), expectedTwoTimes)
  const fixtureSec = fixtures['asr-transcribe'].body.audioDurationMs / 1000
  const retryCall = (await api('/api/model-calls')).data.find(c => c.purpose === 'transcribe' && c.status === 'ok')
  check('retry 2-piece: failed try cost nothing, trace notes 1 retry', [
    Math.abs((retryCall?.units ?? 0) - 2 * fixtureSec) < 1e-6,
    /\(1 retry\)/.test(retryCall?.output_summary ?? ''),
  ], [true, true])

  const afterRetry = (await api('/api/documents')).data.length
  assert.equal(afterRetry, docsBefore + 1)

  // 503 on every try: fails with plain sentence after 4 tries, nothing stored.
  const shortClip = makeWav(2, 16_000, s => { for (let i = 0; i < s.length; i++) s[i] = Math.round(Math.cos(i / 6) * 1800) })
  await queue(Array.from({ length: 4 }, () => ({ fixture: 'asr-transcribe', status: 503 })))
  const all503 = await rawUploadRecording(`all503-${run}.wav`, shortClip, { background: '1' })
  const all503Data = JSON.parse(all503.body)
  check('503 on every try: fails with plain sentence', [all503.status, all503Data.results?.[0]?.status, all503Data.results?.[0]?.error],
    [200, 'error', 'Transcription failed: the AI service isn’t available right now. No transcript was saved.'])
  check('503 on every try: nothing stored', (await api('/api/documents')).data.length, afterRetry)
  const r503 = await fetch(`${fake}/_requests`).then(r => r.json())
  check('503 on every try: exactly 4 tries', [r503.requests.length, r503.queued], [4, []])

  // 400: never retried (exactly 1 try), nothing stored.
  await queue([{ fixture: 'asr-transcribe', status: 400 }])
  const r400Form = new FormData()
  r400Form.append('file', new Blob([shortClip], { type: 'audio/wav' }), `bad400-${run}.wav`)
  const r400Res = await fetch(`${app}/api/recordings`, { method: 'POST', headers: { cookie }, body: r400Form })
  check('400: fails without retry, nothing stored', [r400Res.status, (await api('/api/documents')).data.length], [503, afterRetry])
  const r400 = await fetch(`${fake}/_requests`).then(r => r.json())
  check('400: exactly 1 try', [r400.requests.length, r400.queued], [1, []])

  // Dictation with 503: never retried (exactly 1 try).
  await queue([{ fixture: 'asr-transcribe', status: 503 }])
  const dictForm = new FormData()
  dictForm.append('audio', new Blob([shortClip], { type: 'audio/wav' }), 'dict.wav')
  const dictRes = await fetch(`${app}/api/voice/transcribe`, { method: 'POST', headers: { cookie }, body: dictForm })
  check('dictation 503: fails with 503', dictRes.status, 503)
  const rDict = await fetch(`${fake}/_requests`).then(r => r.json())
  check('dictation 503: exactly 1 try', [rDict.requests.length, rDict.queued], [1, []])
}

// 11. Concurrency, ordering and quiet-gap cut: 10-minute 16 kHz WAV (4 pieces), max 3 in flight, piece 0 answers last
// yet turns land in audio order, piece 0 cuts inside a 1 s silent gap at 170–171 s, and metering counts all 4 pieces once.
{
  const RATE = 16_000
  const tenMin = makeWav(10 * 60, RATE, (samples, rate) => {
    for (let i = 0; i < samples.length; i++) samples[i] = (i & 16) ? 6000 : -6000
    // 1 s silent gap near the end of piece 0 (170 s..171 s, within the last 15 s of 180 s).
    samples.fill(0, 170 * rate, 171 * rate)
  })
  // Piece 0 cuts inside [170 s, 171 s] (~5.44–5.48 MB); pieces 1 & 2 are full 180 s (~5.76 MB); piece 3 is ~70 s (~2.24 MB).
  await queue([
    { fixture: 'asr-transcribe', bytes_gt: 4_000_000, bytes_lt: 5_600_000, delay_ms: 1_200 },
    { fixture: 'asr-transcribe', bytes_gt: 5_600_000, delay_ms: 200 },
    { fixture: 'asr-transcribe', bytes_gt: 5_600_000, delay_ms: 200 },
    { fixture: 'asr-transcribe', bytes_lt: 4_000_000, delay_ms: 200 },
  ])
  const form = new FormData()
  form.append('file', new Blob([tenMin], { type: 'audio/wav' }), `ten-min-${run}.wav`)
  const res = await fetch(`${app}/api/recordings`, { method: 'POST', headers: { cookie }, body: form })
  const data = await res.json()
  check('10-min recording: 200 imported', [res.status, data.results?.[0]?.status], [200, 'imported'])
  const { requests, queued, max_in_flight: maxInFlight } = await fetch(`${fake}/_requests`).then(r => r.json())
  check('10-min recording: 4 pieces, max 3 open at once, queue drained', [requests.length, maxInFlight, queued], [4, 3, []])
  const piece0Req = requests.find(r => r.bytes > 4_000_000 && r.bytes < 5_600_000)
  assert.ok(piece0Req?.audio_id, 'piece 0 captured')
  const piece0Buf = Buffer.from(await (await fetch(`${fake}/_audio/${piece0Req.audio_id}`)).arrayBuffer())
  const piece0Ms = Math.round((piece0Buf.length - 44) / 2 / RATE * 1000)
  assert.ok(piece0Ms >= 170_000 && piece0Ms <= 171_000, `piece 0 cut at ${piece0Ms} ms, expected inside 170000..171000 ms`)
  console.log(`ok  10-min piece 0 cut in silent gap at ${piece0Ms} ms`)
  const doc = (await api(`/api/documents/${data.results[0].document_id}`)).data
  const offsets = [0, piece0Ms, piece0Ms + 180_000, piece0Ms + 360_000]
  const expectedTimes = offsets.flatMap(off => baseTurns.map(t => [t.startMs + off, t.endMs + off]))
  check('10-min recording: turns stay in audio order even when piece 0 answers last', doc.passages.map(p => [p.start_ms, p.end_ms]), expectedTimes)
  const fixtureSec = fixtures['asr-transcribe'].body.audioDurationMs / 1000
  const tenCall = (await api('/api/model-calls')).data.find(c => c.purpose === 'transcribe' && c.status === 'ok')
  check('10-min recording: concurrent metering counted all 4 pieces once', Math.abs((tenCall?.units ?? 0) - 4 * fixtureSec) < 1e-6, true)
}

// 12. Long 24 kHz recording (~20 minutes, 57.6 MB): split into <= 3-min pieces that each stay well within our gateway's 25 MiB
// per-request cap (whole multipart body, form included); the pieces joined are byte-identical to the original PCM, and turn
// times of later pieces are shifted by their piece offsets. Within AUDIO_LIMIT_MIN (total recordings < 45 min/person).
{
  const RATE = 24_000
  const SECONDS = 20 * 60
  const VOICE_MAX_BYTES = 25 * 1024 * 1024
  const wav = makeWav(SECONDS, RATE, (samples) => {
    // Non-repeating deterministic samples (xorshift32) so every slice's offset is unique and any dropped/doubled sample fails.
    let x = 0x12345678
    for (let i = 0; i < samples.length; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; samples[i] = (x & 0x3fff) - 0x2000 }
  })
  const pcm = wav.subarray(44)
  // 20 min with quiet-cut 3-min pieces (each 165–180 s) gives 7 pieces.
  await queue(Array.from({ length: 7 }, () => 'asr-transcribe'))
  const form = new FormData()
  form.append('file', new Blob([wav], { type: 'audio/wav' }), `long-take-${run}.wav`)
  const recRes = await fetch(`${app}/api/recordings`, { method: 'POST', headers: { cookie }, body: form })
  const recData = await recRes.json()
  check('20-min 24 kHz recording upload returns 200', recRes.status, 200)

  const { requests, queued, max_in_flight: maxInFlight } = await fetch(`${fake}/_requests`).then(r => r.json())
  check('long recording: queue drained and max 3 concurrent', [queued, maxInFlight <= 3], [[], true])
  const voiceReqs = requests.filter(r => r.path === '/v1/asr/transcribe')
  check('long recording: 7 voice requests with Bearer auth', [voiceReqs.length, voiceReqs.every(r => r.bearer)], [7, true])
  for (const [i, r] of voiceReqs.entries()) {
    assert.ok(r.bytes <= VOICE_MAX_BYTES, `voice chunk ${i + 1} was ${r.bytes} bytes, over ${VOICE_MAX_BYTES}`)
  }
  console.log(`ok  every voice request stayed within 25 MiB (${voiceReqs.map(r => r.bytes).join(', ')} bytes)`)

  const pieces = []
  for (const [i, r] of voiceReqs.entries()) {
    assert.ok(r.audio_id, `voice chunk ${i + 1} captured audio`)
    const pieceRes = await fetch(`${fake}/_audio/${r.audio_id}`)
    assert.equal(pieceRes.status, 200, `fetch chunk ${i + 1} audio`)
    const buf = Buffer.from(await pieceRes.arrayBuffer())
    assert.equal(buf.toString('ascii', 0, 4), 'RIFF', `chunk ${i + 1} RIFF`)
    assert.equal(buf.toString('ascii', 8, 12), 'WAVE', `chunk ${i + 1} WAVE`)
    assert.equal(buf.readUInt16LE(22), 1, `chunk ${i + 1} mono`)
    assert.equal(buf.readUInt32LE(24), RATE, `chunk ${i + 1} 24 kHz`)
    assert.equal(buf.readUInt16LE(34), 16, `chunk ${i + 1} 16-bit`)
    assert.equal(buf.toString('ascii', 36, 40), 'data', `chunk ${i + 1} data`)
    assert.equal(buf.readUInt32LE(40), buf.length - 44, `chunk ${i + 1} data length`)
    pieces.push(buf.subarray(44))
  }
  // Concurrent pieces may arrive at meta-fake in any order; verify each piece is a contiguous slice covering the whole PCM.
  const ordered = pieces.map((p) => {
    const at = pcm.indexOf(p.subarray(0, Math.min(64, p.length)))
    assert.ok(at >= 0, 'piece matches a slice of original PCM')
    return { at, p }
  }).sort((a, b) => a.at - b.at)
  const joined = Buffer.concat(ordered.map(x => x.p))
  check('voice pieces joined are exactly the original PCM', [joined.length, joined.equals(pcm)], [pcm.length, true])

  const offsets = ordered.map(x => Math.round(x.at / 2 / RATE * 1000))
  for (let i = 0; i < ordered.length; i++) {
    const durMs = Math.round(ordered[i].p.length / 2 / RATE * 1000)
    assert.ok(durMs <= 3 * 60_000, `piece ${i + 1} duration ${durMs} ms <= 3 min`)
    if (i < ordered.length - 1) assert.ok(durMs >= 165_000, `piece ${i + 1} duration ${durMs} ms >= 2m45s`)
  }
  console.log(`ok  voice piece offsets (${offsets.join(', ')} ms) all within 2m45s–3m00s`)
  const docId = recData.results?.[0]?.document_id
  assert.ok(docId, 'recording created a document')
  const doc = (await api(`/api/documents/${docId}`)).data
  const expectedTimes = offsets.flatMap(off => baseTurns.map(t => [t.startMs + off, t.endMs + off]))
  check('turn times of later pieces are shifted by the right offsets', doc.passages.map(p => [p.start_ms, p.end_ms]), expectedTimes)
}
console.log('\nall meta contract checks passed')
