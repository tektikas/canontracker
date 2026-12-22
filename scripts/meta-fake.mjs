// QA ONLY. A local Meta Model API that replays real recorded responses (server/assets/meta-fixtures/*.json, recorded
// 2026-11-02 against api.meta.ai with ids, encrypted reasoning and signed URLs redacted). Nothing here is invented: each
// answer is the status and body Meta actually returned for the request stored next to it in the fixture.
//   node scripts/meta-fake.mjs 4281
//   NUXT_MODEL_MODE=live NUXT_META_API_KEY=fixture NUXT_META_BASE_URL=http://localhost:4281/v1 node .output/server/index.mjs
// The test decides what comes next: POST /_queue {"fixtures":["chat-json-schema", …]} appends to a queue, and each API
// request takes the next one. The fixture must be for the same endpoint (POST /chat/completions, GET /responses/{id}, …) or
// the fake answers 500, so a probe can't pass on the wrong code path. An empty queue is a 500 too. A queue entry may be
// {"fixture":"<name>","strip":["usage"]}: the same recorded body without those top-level keys (a reply that carries no usage,
// for the metering probe), optionally with "usage":{…} put in their place (a gateway that reports usage in another shape, e.g.
// only total_tokens). "delay_ms": n (≤ 120000) sends the same reply n ms later, like a slow live model. "content": "<text>"
// (chat completions only) puts the probe's own text in the recorded reply's message (choices[0].message.content), in Meta's
// recorded envelope: it tests what the app does with an answer of that shape and never stands for what the model said
// (scripts/project-language-probe.mjs). On a Responses fixture (POST /responses) "content" replaces the text of its last
// assistant message, and "call": {"name", "arguments"} the name and arguments of its function_call (the app's own function
// tool, e.g. research's search_reference: scripts/document-role-probe.mjs), same envelope. Other content stays recorded. "status": 4xx/5xx
// answers that request with that error status and a plain error body instead of the fixture's reply (a provider that fails on
// this call; the fixture still has to be for the same endpoint). aiproxy's POST /v1/search (fixture search-aiproxy, Brave) is queued
// like the others (scripts/research-search-probe.mjs). DELETE /_queue empties the queue (a probe starting after another left replies).
// A queue entry may also set "model": "<id>" to exercise a gateway reporting its answering model (metadata only;
// never a claim about which model produced the recorded content). Omit it to preserve the recorded envelope, or strip model.
// Pages (research's open_page and source check, c177d): the app's test seam CANONTRACKER_PROBE_PAGES=<fake>/_pages sends a fetch of
// https://<host><path> to GET /_pages/<host><path>. A probe puts the page it wants there first: POST /_pages {"url","body","type"?,
// "status"?} (the probe's own page, never a claim about the real site); an unknown page is a 404. GET /_pages says how often each
// address was fetched; DELETE /_pages forgets pages and counts. Page fetches are not in /_requests.
// GET /_requests returns
// (and clears) what the app sent: method, path, whether it sent a Bearer key (never the key), the raw body's byte length
// (`bytes`), the JSON body and the body's raw text exactly as received (`raw`: c204 compares request bytes with it).
// POST /v1/asr/transcribe (multipart voice upload): a request whose whole body exceeds 25 MiB (26,214,400 bytes, form
// included) is refused with HTTP 400 and a short JSON error without using up the queued reply. Within the limit, /_requests
// keeps the multipart text parts in `body` (so large binary WAVs are not UTF-8-corrupted or serialized into JSON), sets `raw`
// to null, and exposes the exact `audio` part bytes at GET /_audio/<id> via `audio_id` (one-shot; cleared on DELETE /_queue).
// GET /models (the model list, server/utils/model-catalog.ts) is answered outside the queue and is not in /_requests: the app
// asks for it at boot, when a site admin opens Site settings and before an unpriced call, so it must never take another probe's
// queued reply or change its request counts. It answers Meta's plain recorded list (models-list) until POST /_models
// {"fixture":"models-aiproxy"} picks another GET /models fixture, or {"status":500} makes it fail (a /models outage);
// "without": ["<id>", …] leaves those models out of the list (bare and meta/-prefixed: a model the key isn't allowed yet) and
// "strip_pricing": {"<id>": ["image", …]} leaves those pricing keys out of a model's entry (a price the connection doesn't send
// yet); each POST replaces both (omitted = none). GET /_models says what it answers and how many times it was asked (served).
import { createServer } from 'node:http'
import { readFileSync, readdirSync } from 'node:fs'

const port = Number(process.argv[2] ?? 4281)
const dir = new URL('../server/assets/meta-fixtures/', import.meta.url)
const fixtures = Object.fromEntries(readdirSync(dir).filter(f => f.endsWith('.json'))
  .map(f => [f.slice(0, -5), JSON.parse(readFileSync(new URL(f, dir), 'utf8'))]))
const VOICE_MAX_BYTES = 25 * 1024 * 1024 // 26,214,400 bytes: gateway limit on the whole voice request (form included)
const queue = []
let received = []
const voiceAudio = new Map() // id → Buffer (exact audio part from a multipart voice upload)
let audioSeq = 0
let inFlight = 0, maxInFlight = 0
let models = { fixture: 'models-list', status: null, without: [], strip_pricing: {} }
let modelsServed = 0
let pages = new Map() // url → { body, type, status }
let pageHits = {}

// "/v1/responses/resp_x/cancel" and "/responses/resp_y/cancel" are the same endpoint.
const endpoint = (method, path) => `${method} ${path.replace(/^\/v1/, '').replace(/\/(resp_|file-)[^/]+/, '/{id}')}`
const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
const fail = (res, message) => send(res, 500, { error: { message: `meta-fake: ${message}`, type: 'server_error', code: 'fake_misuse', param: null } })

createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const buf = Buffer.concat(chunks)
  const path = new URL(req.url, 'http://x').pathname
  const isVoice = endpoint(req.method, path) === 'POST /asr/transcribe'
  let raw = null, body = null
  if (!isVoice) {
    raw = buf.toString('utf8')
    try { body = raw ? JSON.parse(raw) : null } catch { body = raw }
  }

  if (path === '/_queue' && req.method === 'DELETE') {
    queue.length = 0
    voiceAudio.clear()
    maxInFlight = inFlight
    return send(res, 200, { queued: 0 })
  }
  if (path === '/_queue' && req.method === 'POST') {
    const entries = (body?.fixtures ?? []).map(n => (typeof n === 'string' ? { fixture: n, strip: [], delay_ms: 0 } : { fixture: n?.fixture, strip: Array.isArray(n?.strip) ? n.strip : [], usage: n?.usage && typeof n.usage === 'object' ? n.usage : undefined,
      delay_ms: Math.min(Math.max(Number(n?.delay_ms) || 0, 0), 120_000), content: typeof n?.content === 'string' ? n.content : undefined, model: typeof n?.model === 'string' ? n.model : undefined,
      call: n?.call && typeof n.call.name === 'string' && typeof n.call.arguments === 'string' ? { name: n.call.name, arguments: n.call.arguments } : undefined,
      status: Number.isInteger(n?.status) && n.status >= 400 && n.status <= 599 ? n.status : undefined,
      bytes_lt: Number.isFinite(n?.bytes_lt) ? Number(n.bytes_lt) : undefined,
      bytes_gt: Number.isFinite(n?.bytes_gt) ? Number(n.bytes_gt) : undefined }))
    const unknown = entries.filter(e => !fixtures[e.fixture]).map(e => e.fixture)
    if (unknown.length) return fail(res, `unknown fixtures ${unknown.join(', ')}`)
    queue.push(...entries)
    return send(res, 200, { queued: queue.length })
  }
  if (path === '/_requests') {
    const out = received
    const peak = maxInFlight
    received = []
    maxInFlight = inFlight
    return send(res, 200, { requests: out, queued: queue.map(e => e.fixture), max_in_flight: peak })
  }
  if (path.startsWith('/_audio/') && req.method === 'GET') {
    const id = path.slice('/_audio/'.length)
    const audio = voiceAudio.get(id)
    if (!audio) return send(res, 404, { error: 'meta-fake: audio not found' })
    voiceAudio.delete(id)
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    return res.end(audio)
  }
  if (path === '/_pages' && req.method === 'POST') {
    if (typeof body?.url !== 'string' || !body.url.startsWith('https://') || typeof body.body !== 'string') return fail(res, 'a page needs an https url and a string body')
    pages.set(body.url, { body: body.body, type: typeof body.type === 'string' ? body.type : 'text/html; charset=utf-8', status: Number.isInteger(body.status) ? body.status : 200 })
    return send(res, 200, { pages: pages.size })
  }
  if (path === '/_pages' && req.method === 'DELETE') {
    pages = new Map()
    pageHits = {}
    return send(res, 200, { pages: 0 })
  }
  if (path === '/_pages') return send(res, 200, { hits: pageHits })
  if (path.startsWith('/_pages/')) {
    const url = `https://${req.url.slice('/_pages/'.length)}`
    pageHits[url] = (pageHits[url] ?? 0) + 1
    const page = pages.get(url)
    if (!page) return send(res, 404, { error: 'meta-fake: no page put at this address' })
    res.writeHead(page.status, { 'content-type': page.type })
    return res.end(page.body)
  }
  if (path === '/_fixtures') return send(res, 200, Object.keys(fixtures))
  if (path === '/_models' && req.method === 'POST') {
    const fixture = body?.fixture ?? models.fixture
    const status = body?.status == null ? null : Number(body.status)
    if (!fixtures[fixture] || endpoint(fixtures[fixture].request.method, fixtures[fixture].request.path) !== 'GET /models') return fail(res, `${fixture} is not a GET /models fixture`)
    if (status != null && !(Number.isInteger(status) && status >= 400 && status <= 599)) return fail(res, 'status is an error status (400–599)')
    const without = Array.isArray(body?.without) ? body.without.filter(x => typeof x === 'string') : []
    const strip = body?.strip_pricing && typeof body.strip_pricing === 'object' ? body.strip_pricing : {}
    models = { fixture, status, without, strip_pricing: strip }
    return send(res, 200, { ...models, served: modelsServed })
  }
  if (path === '/_models') return send(res, 200, { ...models, served: modelsServed })
  if (req.method === 'GET' && endpoint('GET', path) === 'GET /models') {
    modelsServed++
    if (models.status) return send(res, models.status, { error: { message: 'meta-fake: /models is set to fail', type: 'server_error', code: 'fake_models_down', param: null } })
    return send(res, fixtures[models.fixture].status, modelList(fixtures[models.fixture].body))
  }

  let audioId = null
  if (isVoice) {
    const parsed = parseVoiceMultipart(buf, req.headers['content-type'])
    body = parsed.text
    if (buf.length > VOICE_MAX_BYTES) {
      received.push({ method: req.method, path, bearer: /^Bearer \S+$/.test(req.headers.authorization ?? ''), bytes: buf.length, body, raw: null })
      return send(res, 400, { error: { message: `meta-fake: voice request exceeds ${VOICE_MAX_BYTES} bytes (${buf.length})`, type: 'invalid_request_error', code: 'request_too_large', param: null } })
    }
    if (parsed.audio) {
      audioId = String(++audioSeq)
      voiceAudio.set(audioId, parsed.audio)
      if (voiceAudio.size > 16) voiceAudio.delete(voiceAudio.keys().next().value)
    }
  }

  received.push({ method: req.method, path, bearer: /^Bearer \S+$/.test(req.headers.authorization ?? ''), bytes: buf.length, body, raw, ...(audioId && { audio_id: audioId }) })
  return replay(res, req.method, path, buf.length)
}).listen(port, 'localhost', () => console.log(`meta-fake on http://localhost:${port} with ${Object.keys(fixtures).length} fixtures`))

// Splits a multipart voice upload into its text parts (for probes reading the request JSON) and the raw `audio` Buffer.
function parseVoiceMultipart(buf, contentType) {
  const m = String(contentType ?? '').match(/boundary=(?:"([^"]+)"|([^\s;]+))/i)
  const bnd = m?.[1] ?? m?.[2]
  if (!bnd) return { text: buf.subarray(0, 4096).toString('utf8'), audio: null }
  const delim = Buffer.from(`--${bnd}`)
  const sep = Buffer.from('\r\n\r\n')
  const nextDelim = Buffer.from(`\r\n--${bnd}`)
  const parts = []
  let audio = null
  let at = buf.indexOf(delim)
  while (at !== -1) {
    at += delim.length
    if (buf[at] === 0x2d && buf[at + 1] === 0x2d) break
    if (buf[at] === 0x0d && buf[at + 1] === 0x0a) at += 2
    const hdrEnd = buf.indexOf(sep, at)
    if (hdrEnd === -1) break
    const headers = buf.subarray(at, hdrEnd).toString('utf8')
    const bodyStart = hdrEnd + 4
    const bodyEnd = buf.indexOf(nextDelim, bodyStart)
    if (bodyEnd === -1) break
    const data = buf.subarray(bodyStart, bodyEnd)
    if (/\bname="audio"/i.test(headers)) {
      audio = data
      parts.push(`--${bnd}\r\n${headers}\r\n\r\n<${data.length} bytes>\r\n`)
    } else {
      parts.push(`--${bnd}\r\n${headers}\r\n\r\n${data.toString('utf8')}\r\n`)
    }
    at = bodyEnd + 2
  }
  return { text: parts.join(''), audio }
}

// The fixture's list with the models POST /_models left out and the pricing keys it stripped (same entries otherwise).
function modelList(body) {
  const bare = id => id.replace(/^meta\//, '')
  if (!Array.isArray(body?.data) || (!models.without.length && !Object.keys(models.strip_pricing).length)) return body
  const data = body.data.filter(m => !models.without.includes(bare(m.id))).map((m) => {
    const drop = models.strip_pricing[bare(m.id)]
    if (!Array.isArray(drop) || !m.pricing) return m
    return { ...m, pricing: Object.fromEntries(Object.entries(m.pricing).filter(([k]) => !drop.includes(k))) }
  })
  return { ...body, data }
}

function replay(res, method, path, bytes = 0) {
  const idx = queue.findIndex(e => (!e.bytes_lt || bytes < e.bytes_lt) && (!e.bytes_gt || bytes > e.bytes_gt))
  const next = idx === -1 ? null : queue.splice(idx, 1)[0]
  if (!next) return fail(res, `no fixture queued for ${endpoint(method, path)}`)
  const { fixture: name, strip, usage, content, call, status, model } = next
  const f = fixtures[name]
  const want = endpoint(f.request.method, f.request.path), got = endpoint(method, path)
  if (want !== got) return fail(res, `fixture ${name} is for ${want}, got ${got}`)
  const finish = (code, payload) => {
    inFlight++
    if (inFlight > maxInFlight) maxInFlight = inFlight
    setTimeout(() => { inFlight--; send(res, code, payload) }, next.delay_ms)
  }
  if (status) return finish(status, { error: { message: `meta-fake: queued to answer ${status}`, type: 'server_error', code: 'fake_status', param: null } })
  const responses = got === 'POST /responses' && Array.isArray(f.body?.output)
  const voice = got === 'POST /asr/transcribe' && Array.isArray(f.body?.turns)
  if (content !== undefined && !responses && !voice && (got !== 'POST /chat/completions' || !Array.isArray(f.body?.choices))) return fail(res, `content is for a chat completion, Responses or voice fixture, not ${name}`)
  if (call !== undefined && !(responses && f.body.output.some(o => o.type === 'function_call'))) return fail(res, `call is for a Responses fixture with a function_call, not ${name}`)
  let out = strip.length && f.body && typeof f.body === 'object' ? Object.fromEntries(Object.entries(f.body).filter(([k]) => !strip.includes(k))) : f.body
  if (model !== undefined) out = { ...out, model }
  if (content !== undefined && voice) out = { ...out, transcript: content, turns: out.turns.map((t, i) => (i ? t : { ...t, transcript: content })) }
  if (content !== undefined && !responses && !voice) out = { ...out, choices: out.choices.map((c, i) => (i ? c : { ...c, message: { ...c.message, content } })) }
  if (content !== undefined && responses) {
    const last = out.output.map(o => o.type).lastIndexOf('message')
    if (last === -1) return fail(res, `${name} has no assistant message for content`)
    out = { ...out, output: out.output.map((o, i) => (i === last ? { ...o, content: [{ type: 'output_text', text: content, annotations: [], logprobs: [] }] } : o)) }
  }
  if (call !== undefined) out = { ...out, output: out.output.map(o => (o.type === 'function_call' ? { ...o, ...call } : o)) }
  // delay_ms: the same recorded reply, sent that much later (a slow live model; scripts/mcp-write-latency-probe.mjs).
  finish(f.status, usage ? { ...out, usage } : out)
}
