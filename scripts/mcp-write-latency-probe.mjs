// Regression probe for the 4 Dec 2026 report: an agent's MCP write of a ~1.7 KB chapter note (ct_document import of
// "06-wormhole-kurallari.md", ct_document write of a second version of "Dallanma noktası") took more than 30 s and timed out
// in the agent client (Divan), while reads answered in under a second. Cause: extraction (and the AI critic) ran inside the
// tool call, so the answer waited on the model. Now the version is stored, the call answers, and extraction runs in the
// background; ct_document status reports it.
//   node scripts/meta-fake.mjs 4281
//   HOST=localhost PORT=4280 NUXT_SESSION_PASSWORD=<32+ chars> NUXT_MODEL_MODE=live NUXT_META_API_KEY=fixture \
//     NUXT_META_BASE_URL=http://localhost:4281/v1 node .output/server/index.mjs
//   node scripts/mcp-write-latency-probe.mjs http://localhost:4280 http://localhost:4281
// The fake answers every model call 31 s late (just past the agent client's 30 s limit). Each write must answer in < 2 s,
// and the queued extraction must then finish on its own. Card c180: an agent's new document is Notes (never extracted), so a
// person sets each one to Works on the web (POST /api/library/type, which reads it in the background) and the agent's writes
// are new versions of Works documents, which keep their type and are extracted.
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = process.argv[2] ?? 'http://localhost:4280'
const fake = process.argv[3] ?? 'http://localhost:4281'
const run = Date.now().toString(36)
const LIMIT_MS = 2000
const MODEL_DELAY_MS = 31_000
const ok = (label, extra = '') => console.log(`ok  ${label}${extra ? ` (${extra})` : ''}`)

let cookie = ''
async function api(path, body) {
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
  if (set.length) cookie = set.join('; ')
  const text = await res.text()
  let data; try { data = JSON.parse(text) } catch { data = text }
  return { status: res.status, data }
}
const queue = n => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ fixtures: Array.from({ length: n }, () => ({ fixture: 'chat-json-schema', delay_ms: MODEL_DELAY_MS })) }) }).then(r => r.json())

// A chapter note of the reported size (~1.7 KB), Turkish like the book's. Synthetic text, not the author's.
const note = (heading, extra) => `# ${heading}\n\n${[
  'Solucan deliği yalnızca iki ay aynı hizaya geldiğinde açılır; Mira bunu gözlemevinin eski kayıtlarından öğrenir.',
  'Geçen herkes bir anısını geride bırakır. Kimse hangi anıyı kaybettiğini seçemez, ama kayıp her zaman en yeni anıdır.',
  'Delikten aynı anda en fazla üç kişi geçebilir. Dördüncü kişi geçmeye çalışırsa geçit kapanır ve bir sonraki hizalanmaya kadar açılmaz.',
  'Karşı tarafta zaman daha yavaş akar: orada geçen bir gün, burada bir haftaya denk gelir.',
  'Geçitten metal bir şey taşımak yasaktır; Kaptan Oren pusulasını kıyıda bırakır.',
  'Geri dönüş yalnızca geliş noktasından yapılabilir. Başka bir yerden açılan geçit insanı kendi dünyasına değil, onun bir yankısına götürür.',
  'Dallanma noktası, Mira’nın geri dönmek yerine yankıya adım attığı andır; hikâye buradan ikiye ayrılır.',
  extra,
].join('\n\n')}\n`
const padTo = (text, bytes) => { while (Buffer.byteLength(text) < bytes) text += '\nNot: Bu kural ikinci bölümde yeniden ele alınacak.\n'; return text }

await fetch(`${fake}/_requests`)
await fetch(`${fake}/_queue`, { method: 'DELETE' })
assert.equal((await api('/api/auth/signup', { name: 'Latency', email: `latency-${run}@mcp-write-latency.test`, password: 'correct horse battery staple' })).status, 200)
const studio = (await api('/api/studios', { name: 'Latency Studio' })).data
const made = await api('/api/projects', { auto_extract: true, name: 'Before They Come (probe)', studio_id: studio.id, medium: 'prose' })
assert.equal(made.status, 200)
// Only to keep this probe's request counts stable: a person keeps story days before the first import, so the AI's calendar
// suggestion (c145, tested in calendar-suggest-probe) makes no model call here.
assert.equal((await fetch(`${base}/api/projects/${made.data.id}/calendar`, { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ calendar: { kind: 'days' } }) })).status, 200)
const token = (await api('/api/agent-tokens', { name: 'Divan', level: 'full' })).data
assert.ok(token.secret, JSON.stringify(token))

const client = new Client({ name: 'mcp-write-latency-probe', version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
async function timed(name, args) {
  const t = performance.now()
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 })
  const ms = Math.round(performance.now() - t)
  const data = JSON.parse(r.content[0].text)
  assert.ok(!r.isError, `${name} ${args.action}: ${r.content[0].text}`)
  return { ms, data }
}

// 1. Import a new 1.7 KB document (the "06-wormhole-kurallari.md" case).
const wormholeText = padTo(note('Wormhole kuralları', 'Bu kurallar ilk kitabın tamamı için geçerlidir.'), 1700)
assert.ok(Buffer.byteLength(wormholeText) >= 1700 && Buffer.byteLength(wormholeText) < 1900)
const imp = await timed('ct_document', { action: 'import', filename: '06-wormhole-kurallari.md', text: wormholeText })
assert.equal(imp.data.status, 'imported', JSON.stringify(imp.data))
assert.ok(imp.ms < LIMIT_MS, `import answered in ${imp.ms} ms (limit ${LIMIT_MS} ms)`)
assert.deepEqual([imp.data.type, imp.data.extraction], ['notes', null], JSON.stringify(imp.data))
ok('ct_document import of a new 1.7 KB document answers at once, as Notes (no extraction)', `${imp.ms} ms, ${Buffer.byteLength(wormholeText)} bytes`)
// A person makes it a Works document on the web: it is read in the background (the model's reply 31 s late).
await queue(1)
const toWorks = async id => {
  const r = await api('/api/library/type', { document_ids: [id], type: 'works', work_state: 'draft' })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  assert.equal(r.data.changed[0]?.extraction?.status, 'queued', JSON.stringify(r.data))
}
await toWorks(imp.data.document_id)
// An agent that asks for extraction right after the import gets the run in progress, not a second paid run (counted below).
const again = await timed('ct_document', { action: 'extract', document: imp.data.document_id })
assert.equal(again.data.extraction?.already_running, true, JSON.stringify(again.data))
assert.ok(again.ms < LIMIT_MS)
ok('extract right after import returns the run in progress', again.data.extraction.status)

// 2. A second version through write (the "Dallanma noktası" v2 case): v1 first, then v2 as Save to story.
const v1 = await timed('ct_document', { action: 'import', filename: 'dallanma-noktasi.md', text: padTo(note('Dallanma noktası', 'İlk taslak.'), 1700) })
assert.ok(v1.ms < LIMIT_MS, `v1 import answered in ${v1.ms} ms`)
await queue(1)
await toWorks(v1.data.document_id)
await queue(1)
const v2Text = padTo(note('Dallanma noktası', 'İkinci taslak: Mira yankıda Oren’i genç hâliyle görür.'), 1700)
const wr = await timed('ct_document', { action: 'write', document: v1.data.document_id, content: v2Text })
assert.deepEqual([wr.data.version, wr.data.type], [2, 'works'], JSON.stringify(wr.data))
assert.ok(wr.ms < LIMIT_MS, `write answered in ${wr.ms} ms (limit ${LIMIT_MS} ms)`)
assert.equal(wr.data.extraction?.status, 'queued', JSON.stringify(wr.data))
ok('ct_document write of a 1.7 KB second version answers before the model does', `${wr.ms} ms, v${wr.data.version}`)

// 3. The heavy step is queued, visible, and finishes on its own after the answers.
const running = await timed('ct_document', { action: 'status', document: '06-wormhole-kurallari.md' })
assert.ok(['queued', 'reading'].includes(running.data.status), JSON.stringify(running.data))
assert.ok(running.ms < LIMIT_MS)
const all = await timed('ct_document', { action: 'status' })
assert.ok(all.data.extractions.some(x => x.document_id === wr.data.document_id), JSON.stringify(all.data))
ok('ct_document status shows the queued extraction', running.data.status)

const ids = [imp.data.document_id, v1.data.document_id, wr.data.document_id]
const deadline = Date.now() + MODEL_DELAY_MS * 3
let rows = []
while (Date.now() < deadline) {
  rows = (await timed('ct_document', { action: 'status' })).data.extractions.filter(x => ids.includes(x.document_id))
  if (rows.length === 3 && rows.every(x => x.status === 'done' || x.status === 'failed')) break
  await new Promise(r => setTimeout(r, 1000))
}
assert.deepEqual(rows.map(x => x.status).sort(), ['done', 'done', 'done'], JSON.stringify(rows))
const { requests, queued } = await fetch(`${fake}/_requests`).then(r => r.json())
assert.equal(requests.filter(r => r.path === '/v1/chat/completions').length, 3, JSON.stringify(requests.map(r => r.path)))
assert.deepEqual(queued, [])
ok('each queued extraction made its model call and finished in the background', rows.map(x => `${x.filename} v${x.version}: ${x.status}`).join(', '))

// 4. Reads stay fast while extraction runs (they always did; kept so a lock regression shows here too).
const hist = await timed('ct_document', { action: 'history', document: wr.data.document_id })
assert.deepEqual(hist.data.versions.map(v => v.version), [2, 1])
assert.ok(hist.ms < LIMIT_MS)
ok('history reads both versions', `${hist.ms} ms`)
await client.close()
