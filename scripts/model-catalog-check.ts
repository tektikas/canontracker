// Self-check for the model catalog (server/utils/model-catalog.ts) and the one price reader (effectivePrice, settings.ts):
// node scripts/model-catalog-check.ts (Node 24 strips the types). Parses the aiproxy-shaped and Meta's plain /models fixtures
// and odd shapes, matches bare vs provider-prefixed ids, prices an override field by field over the connection's price, and
// refreshes from a local stand-in (a failed refresh keeps the last good list). In-memory database, no network beyond localhost.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
db.exec(`
create table site_settings (key text primary key, value text not null, updated_by text, updated_at text);
create table site_settings_log (id text primary key, key text not null, action text not null, old_value text, new_value text, actor_id text, actor_email text, created_at text not null);
create table model_catalogs (id text primary key, connection text not null, base_url text not null, models text not null default '[]', fetched_at text, checked_at text, error text, error_at text);
`)
let base = 'http://check.invalid/v1'
let mode = 'live'
let extra: Record<string, string> = {}
Object.assign(globalThis, {
  useDb: () => db,
  useRuntimeConfig: () => ({ modelMode: mode, modelId: 'muse-spark-1.3', imageModelId: 'muse-image-1.0', transcribeModelId: 'muse-voice-transcribe-1.0', metaBaseUrl: base, metaApiKey: 'check-key', ...extra }),
  now: () => new Date().toISOString(),
  newId: (p: string) => `${p}_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
  createError: (o: { statusCode: number, statusMessage: string, message: string }) => Object.assign(new Error(o.message), o),
})
const cat = await import('../server/utils/model-catalog.ts')
const settings = await import('../server/utils/settings.ts')
const { costOf } = await import('../server/utils/usage.ts')
const refresh = await import('../server/utils/price-refresh.ts')
const { resetModelModeForChecks } = await import('../server/utils/model-mode.ts')
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../server/assets/meta-fixtures/${name}.json`, import.meta.url), 'utf8')).body
const near = (a: number | null | undefined, b: number, label: string) => assert.ok(a != null && Math.abs(a - b) < 1e-9, `${label}: ${a} ≠ ${b}`)

// 1. aiproxy's shape: OpenRouter-style pricing (USD per token, strings) → per 1M tokens / per image / per audio minute.
const proxy = cat.parseModelList(fixture('models-aiproxy'))!
assert.equal(proxy.length, 15, 'all 15 listed models')
const spark = proxy.find(m => m.id === 'muse-spark-1.3')!
assert.deepEqual(spark.price, { input_per_m: 0.4, cached_input_per_m: 0.1, output_per_m: 3.2, per_image: null, per_audio_min: null })
assert.deepEqual([spark.efforts, spark.context_length, spark.max_output_tokens], [['low', 'medium', 'high'], 262144, 32768])
assert.deepEqual(spark.claims, ['text', 'tools', 'reasoning'])
assert.equal(proxy.find(m => m.id === 'muse-spark-1.1')!.efforts, null, 'no reasoning_efforts: not stated')
assert.equal(proxy.find(m => m.id === 'muse-image-1.0')!.price!.per_image, 0.04)
assert.ok(proxy.find(m => m.id === 'muse-image-1.0')!.claims!.includes('image'))
near(proxy.find(m => m.id === 'muse-voice-transcribe-1.0')!.price!.per_audio_min, 0.006, 'audio_second × 60')
assert.equal(proxy.find(m => m.id === 'muse-wonder-1.0')!.price, null, '-1 (variable) is unknown, not free')
assert.deepEqual([proxy.find(m => m.id === 'sam-3.1')!.price, proxy.find(m => m.id === 'sam-3.1')!.claims], [null, null], 'no pricing: unpriced, claims unknown')
console.log('ok  aiproxy /models: prices, efforts, limits, claims')

// 2. Meta's own list: models, no prices, no efforts, nothing claimed.
const plain = cat.parseModelList(fixture('models-list'))!
assert.equal(plain.length, 9)
assert.ok(plain.every(m => m.price === null && m.efforts === null && m.claims === null && m.context_length === null))
console.log('ok  Meta /models: listed, unpriced')

// 3. Odd shapes are unknown, never a crash.
for (const body of [null, 'text', 42, {}, { data: 'x' }, { data: null }]) assert.equal(cat.parseModelList(body), null, `not a list: ${JSON.stringify(body)}`)
const odd = cat.parseModelList({ data: [null, 1, 'x', { id: 'has space' }, { id: '' }, { id: 7 }, { id: 'ok', pricing: { prompt: '', completion: 'abc', image: {} }, reasoning_efforts: 'high', context_length: -1, top_provider: 'x', supported_parameters: [1, 2] }, { id: 'ok' }] })!
assert.deepEqual(odd, [{ id: 'ok', name: null, price: null, efforts: null, context_length: null, max_output_tokens: null, claims: null }], 'odd fields: unknown; a repeated id kept once')
assert.equal(cat.parsePricing({ prompt: '0', completion: '0' })!.input_per_m, 0, '"0" is a real price (free), not unknown')
assert.equal(cat.parseModelList([{ id: 'bare-list' }])![0]!.id, 'bare-list', 'a bare array is a list too')
console.log('ok  odd shapes')

// 4. Bare vs provider-prefixed ids: the id as configured first, else the other form.
assert.equal(cat.findModel(proxy, 'meta/muse-spark-1.3')!.id, 'meta/muse-spark-1.3')
assert.equal(cat.findModel(plain, 'meta/muse-spark-1.3')!.id, 'muse-spark-1.3', 'prefixed id → the bare model')
const prefixedOnly = proxy.filter(m => m.id.startsWith('meta/'))
assert.equal(cat.findModel(prefixedOnly, 'muse-spark-1.2')!.id, 'meta/muse-spark-1.2', 'bare id → the prefixed model')
assert.equal(cat.findModel(proxy, 'muse-spark-9')?.id, undefined)
assert.equal(cat.findModel([{ ...spark, id: 'a/b/muse-x' }], 'muse-x'), null, 'only one prefix segment')
console.log('ok  bare vs prefixed ids')

// 5. The one price reader. The catalog row is written before anything reads the catalog (the server writes it only through
// refreshCatalogs, which updates the in-memory copy too).
const store = (conn: string, url: string, models: unknown) => db.prepare(`insert or replace into model_catalogs (id, connection, base_url, models, fetched_at, checked_at) values (?, ?, ?, ?, ?, ?)`)
  .run(`${conn} ${url}`, conn, url, JSON.stringify(models), new Date().toISOString(), new Date().toISOString())
store('main', base, proxy)
const tokens = { input_tokens: 2000, output_tokens: 500, units: 2500, unit_kind: 'tokens' as const, source: 'provider' as const, missing: false }
assert.deepEqual(settings.effectivePrice('muse-spark-1.3'), spark.price, 'no price.* row: the connection\'s price')
assert.deepEqual(Object.values(settings.priceView('muse-spark-1.3').source), ['connection', 'connection', 'connection', null, null])
near(costOf('muse-spark-1.3', tokens), 2000 * 0.4 / 1e6 + 500 * 3.2 / 1e6, 'cost = tokens × the connection\'s price')
assert.ok(settings.effectivePrice('meta/muse-spark-1.3'), 'the prefixed id is priced too')
assert.equal(settings.effectivePrice('muse-wonder-1.0'), null)
assert.equal(costOf('muse-wonder-1.0', tokens), null, 'unpriced: cost null, never 0')
const actor = { id: 'usr_0000000000000000', email: 'admin@check.test' }
settings.saveSetting('price.muse-spark-1.3', { input_per_m: 1 }, actor)
const v = settings.priceView('muse-spark-1.3')
assert.deepEqual([v.price!.input_per_m, v.price!.cached_input_per_m, v.price!.output_per_m], [1, 0.1, 3.2], 'override field by field')
assert.deepEqual([v.source.input_per_m, v.source.output_per_m], ['override', 'connection'])
near(costOf('muse-spark-1.3', tokens), 2000 * 1 / 1e6 + 500 * 3.2 / 1e6, 'cost: the override\'s input, the connection\'s output')
assert.equal(settings.validateSetting('wallet.enforced', true), true, 'the wallet-on guard accepts the connection\'s prices')
settings.saveSetting('model.answer', 'sam-3.1', actor)
assert.throws(() => settings.validateSetting('wallet.enforced', true), /sam-3\.1/, 'an unpriced text model still blocks turning the wallet on')
settings.resetSetting('model.answer', actor)
console.log('ok  effectivePrice: connection, override field by field, wallet guard')

// 6. Refresh from a stand-in connection: persisted, a failure keeps the last good list, throttled, never in recorded mode.
// The stand-in answers any <prefix>/models, so each scenario below gets a connection of its own (the catalog and the on-demand
// clock are per connection: per base URL).
type Reply = { status: number, body: unknown } | { huge_mb: number, stated?: boolean }
let reply: Reply = { status: 200, body: fixture('models-aiproxy') }
let asked = 0, bearer = false
const server = createServer((req, res) => {
  if (!req.url?.endsWith('/models')) { res.writeHead(404); return res.end() }
  asked++
  bearer = req.headers.authorization === 'Bearer check-key'
  if ('huge_mb' in reply) {
    // A hostile list: huge_mb MB of JSON-looking bytes, optionally with its length stated up front.
    let left = reply.huge_mb
    res.writeHead(200, { 'content-type': 'application/json', ...(reply.stated ? { 'content-length': String(left * 1024 * 1024 + 11) } : {}) })
    const chunk = Buffer.alloc(1024 * 1024, 0x20)
    const pump = () => { while (left-- > 0) { if (!res.write(chunk)) return void res.once('drain', pump) } res.end('{"data":[]}') }
    res.on('error', () => {})
    return pump()
  }
  res.writeHead(reply.status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(reply.body))
})
await new Promise<void>(resolve => server.listen(0, 'localhost', resolve))
const origin = `http://localhost:${(server.address() as { port: number }).port}`
base = `${origin}/v1`
const main = () => cat.catalogOf(cat.aiConnections()[0]!)
await cat.refreshCatalogs()
assert.deepEqual([asked, bearer, main().models.length, main().error], [1, true, 15, null], 'fetched with the key, 15 models')
const row = () => db.prepare('select models, fetched_at, error from model_catalogs where id = ?').get(`main ${base}`) as { models: string, fetched_at: string, error: string | null }
assert.equal(JSON.parse(row().models).length, 15, 'persisted')
const fetchedAt = row().fetched_at
reply = { status: 500, body: { error: { message: 'upstream down' } } }
await cat.refreshCatalogs()
assert.deepEqual([main().models.length, main().fetched_at, row().fetched_at], [15, fetchedAt, fetchedAt], 'a failed refresh keeps the last good list')
assert.match(main().error!, /500: upstream down/)
assert.match(row().error!, /500/)
assert.ok(settings.effectivePrice('muse-image-1.0')?.per_image === 0.04, 'still priced from the kept list')
await cat.refreshCatalogs({ maxAgeMs: 60_000 })
assert.equal(asked, 2, 'page open within a minute of the last check: not asked again')
mode = 'mock'
resetModelModeForChecks()
await cat.refreshCatalogs()
await refresh.refreshIfUnpriced('muse-wonder-1.0', 'std_check', { input_chars: 4 })
assert.equal(asked, 2, 'recorded mode: never asked')
mode = 'live'
resetModelModeForChecks()
reply = { status: 200, body: fixture('models-list') }
await cat.refreshCatalogs()
assert.deepEqual([main().models.length, main().error, settings.effectivePrice('muse-image-1.0')], [9, null, null], 'Meta\'s plain list: listed, unpriced')
assert.deepEqual(settings.effectivePrice('muse-spark-1.3'), { input_per_m: 1, cached_input_per_m: null, output_per_m: null, per_image: null, per_audio_min: null }, 'only the override is left')
settings.resetSetting('price.muse-spark-1.3', actor)
console.log('ok  refresh: persisted, outage keeps the list, throttled, recorded mode makes no call')

// A combo is priced as aiproxy lists its backing model: zero is free, and an override still wins field by field.
const combo = 'canontracker-extract-staging'
const imageUsage = { ...tokens, input_tokens: 0, output_tokens: 0, unit_kind: 'images' as const, units: 1 }
const audioUsage = { ...tokens, unit_kind: 'audio_seconds' as const, units: 60 }
reply = { status: 200, body: fixture('models-combos') }
await cat.refreshCatalogs()
const combos = cat.parseModelList(fixture('models-combos'))!
assert.equal(combos.length, 12, 'live capture: eight combos and four backing models')
for (const [job, backing] of [['extract', 'sol-6.1'], ['critic', 'luna-6'], ['image', 'muse-image-1.0'], ['voice', 'muse-voice-transcribe-1.0']]) {
  for (const suffix of ['', '-staging']) {
    const id = `canontracker-${job}${suffix}`
    const card = combos.find(m => m.id === id)!
    const model = combos.find(m => m.id === backing)!
    assert.deepEqual(settings.effectivePrice(id), settings.effectivePrice(backing), `${id}: every effective price field matches ${backing}`)
    assert.deepEqual({ ...card, id: backing }, model, `${id}: backing model's catalog fields, including efforts`)
  }
}
assert.equal(settings.effectivePrice('canontracker-image-staging')!.per_image, 0.01)
near(settings.effectivePrice('canontracker-voice-staging')!.per_audio_min, 0.003, 'voice combo: per audio minute')
assert.equal(costOf('canontracker-image-staging', imageUsage), 0.01, 'image combo: $0.01 per returned image')
near(costOf('canontracker-voice-staging', { ...audioUsage, units: 36.76 }), 36.76 * 0.00005, 'voice combo: $0.00005 per audio second')
console.log('ok  eight combo cards match backing models: image $0.01 each, voice $0.00005 per second')
assert.deepEqual([settings.priceView(combo).price!.input_per_m, settings.priceView(combo).source.input_per_m], [0, 'connection'])
assert.equal(costOf(combo, tokens), 0, 'text combo: catalog zero is free')
assert.equal(costOf('canontracker-critic-staging', tokens), 0, 'critic combo: catalog zero is free')
for (const u of [imageUsage, audioUsage]) assert.equal(costOf(combo, u), null, 'text combo has no image or audio price')
for (const purpose of settings.WALLET_TEXT_PURPOSES) settings.saveSetting(`model.${purpose}`, combo, actor)
assert.equal(settings.validateSetting('wallet.enforced', true), true, 'zero-priced combos allow enabling the wallet')
settings.saveSetting(`price.${combo}`, { input_per_m: 1 }, actor)
assert.deepEqual([settings.priceView(combo).price!.output_per_m, settings.priceView(combo).source.output_per_m], [0, 'connection'], 'input override keeps the catalog output rate')
near(costOf(combo, tokens), 0.002, 'input override over free output')
settings.saveSetting(`price.${combo}`, { input_per_m: 1, output_per_m: 4 }, actor)
near(costOf(combo, tokens), 0.004, 'full paid override')
for (const [id, u, expected] of [['canontracker-image-staging', imageUsage, 0.01], ['canontracker-voice-staging', audioUsage, 0.003]] as const) {
  settings.saveSetting(`price.${id}`, { input_per_m: 1, output_per_m: 4 }, actor)
  near(costOf(id, u), expected, 'text overrides leave image and audio catalog prices')
  settings.resetSetting(`price.${id}`, actor)
}
settings.saveSetting(`price.${combo}`, { input_per_m: 0, output_per_m: 0, per_image: 0, per_audio_min: 0 }, actor)
for (const u of [tokens, imageUsage, audioUsage]) assert.equal(costOf(combo, u), 0, 'explicit zero overrides are also free')
settings.resetSetting(`price.${combo}`, actor)
const paidCombo = fixture('models-combos')
paidCombo.data.find((m: { id: string }) => m.id === combo).pricing = { prompt: '0.000001', completion: '0.000004' }
reply = { status: 200, body: paidCombo }
await cat.refreshCatalogs()
near(costOf(combo, tokens), 0.004, 'non-zero catalog combo price is unchanged')
assert.equal(costOf(combo, imageUsage), null, 'token-only catalog price cannot price an image')
settings.saveSetting(`price.${combo}`, { input_per_m: 0, output_per_m: 0 }, actor)
assert.equal(costOf(combo, tokens), 0, 'explicit free override wins over paid catalog rates')
settings.resetSetting(`price.${combo}`, actor)
for (const purpose of settings.WALLET_TEXT_PURPOSES) settings.resetSetting(`model.${purpose}`, actor)
console.log('ok  combo pricing: catalog zero is free, wallet allowed, overrides win, paid catalog unchanged')

// 7. When the wallet can't cost a call, the lists are asked again first (price-refresh.ts), on a clock of their own. Scenarios
// from the c163 review (each on its own connection; "checked" = the boot or page-open check before it).
const proxyList = fixture('models-aiproxy') as { data: { id: string, pricing?: Record<string, string> }[] }
const listOf = (o: { without?: string[], noImagePrice?: boolean } = {}) => ({
  data: proxyList.data.filter(m => !(o.without ?? []).includes(m.id.replace(/^meta\//, '')))
    .map(m => (o.noImagePrice && m.pricing?.image ? { ...m, pricing: Object.fromEntries(Object.entries(m.pricing).filter(([k]) => k !== 'image')) } : m)),
})
const scenario = async (name: string, first: Reply) => {
  base = `${origin}/${name}/v1`
  reply = first
  await cat.refreshCatalogs() // the check at boot (or a page open) just before
  asked = 0
}
const text = { input_chars: 4 }, image = { images: 1 }
const oneImage = { input_tokens: null, output_tokens: null, units: 1, unit_kind: 'images' as const, source: 'estimate' as const, missing: true }

// A. An image model listed with token prices only; the connection now sends pricing.image. effectivePrice is not null (the
// token prices), but the wallet's own test (an image's cost) is: that is what triggers the refresh.
await scenario('a', { status: 200, body: listOf({ noImagePrice: true }) })
assert.ok(settings.effectivePrice('muse-image-1.0') && costOf('muse-image-1.0', oneImage) == null, 'A: token prices only, an image can\'t be costed')
reply = { status: 200, body: listOf() }
await refresh.refreshIfUnpriced('muse-image-1.0', 'std_check', image)
assert.deepEqual([asked, costOf('muse-image-1.0', oneImage)], [1, 0.04], 'A: asked once, the image price is used')
await refresh.refreshIfUnpriced('muse-image-1.0', 'std_check', image)
assert.equal(asked, 1, 'A: priced now: not asked again')
console.log('ok  A: a price the connection newly sends (per image) is used on the first call')

// B. Checked seconds ago; the connection then allows muse-spark-1.2. Its first call asks again and is priced.
await scenario('b', { status: 200, body: listOf({ without: ['muse-spark-1.2'] }) })
assert.equal(costOf('muse-spark-1.2', tokens), null, 'B: not in the list yet')
reply = { status: 200, body: listOf() }
await refresh.refreshIfUnpriced('muse-spark-1.2', 'std_check', text)
assert.deepEqual([asked, costOf('muse-spark-1.2', tokens)], [1, 2000 * 0.3 / 1e6 + 500 * 2.4 / 1e6], 'B: a model allowed after the last check is priced on its first call')
await refresh.refreshIfUnpriced('muse-wonder-1.0', 'std_check', text)
assert.equal(asked, 1, 'B: within a minute of that attempt another unpriced call doesn\'t ask again')
await refresh.refreshIfUnpriced('muse-wonder-1.0', null, text)
assert.equal(asked, 1, 'B: a call no studio pays for never asks')
console.log('ok  B: a model allowed after boot is priced on its first call; the on-demand clock holds the next ask')

// C. The boot check fails (502); the list is healthy later: the first unpriced call asks (the failure armed nothing).
await scenario('c', { status: 200, body: listOf({ without: ['muse-spark-1.2'] }) })
reply = { status: 502, body: { error: { message: 'bad gateway' } } }
await cat.refreshCatalogs()
assert.match(main().error!, /502/)
asked = 0
reply = { status: 200, body: listOf() }
await refresh.refreshIfUnpriced('muse-spark-1.2', 'std_check', text)
assert.deepEqual([asked, costOf('muse-spark-1.2', tokens) != null, main().error], [1, true, null], 'C: a failed boot check doesn\'t hold back the next one')
// …and a failed on-demand attempt holds the next one back for 10 s only (not a minute).
await scenario('c2', { status: 200, body: listOf({ without: ['muse-spark-1.2'] }) })
reply = { status: 503, body: {} }
await refresh.refreshIfUnpriced('muse-spark-1.2', 'std_check', text)
assert.equal(asked, 1, 'C: the on-demand attempt fails')
reply = { status: 200, body: listOf() }
await refresh.refreshIfUnpriced('muse-spark-1.2', 'std_check', text)
assert.equal(asked, 1, 'C: right after a failed attempt: not asked again')
assert.equal(cat.ON_DEMAND_RETRY_MS, 10_000)
console.log('ok  C: a failed check never arms the minute-long clock')

// D. A 200 with no usable models is a failed fetch: the last good list stays, the error is recorded.
for (const [label, body] of [['empty', { data: [] }], ['nothing usable', { data: [{ id: 'has space' }, { name: 'no id' }, null] }]] as const) {
  await scenario(`d-${label.replace(' ', '-')}`, { status: 200, body: listOf() })
  reply = { status: 200, body }
  await cat.refreshCatalogs()
  assert.deepEqual([main().models.length, /no models/.test(main().error ?? ''), costOf('muse-spark-1.3', tokens) != null], [15, true, true], `D: ${label}: kept the last good list`)
}
console.log('ok  D: a 200 with no usable models never replaces the last good list')

// E. A huge body: given up once past MAX_BODY while it streams (and at once when its stated length is over it).
for (const stated of [false, true]) {
  await scenario(`e-${stated}`, { status: 200, body: listOf() })
  reply = { huge_mb: 200, stated }
  const rss = process.memoryUsage().rss
  await cat.refreshCatalogs()
  const grew = (process.memoryUsage().rss - rss) / 1048576
  assert.deepEqual([main().models.length, /larger than 4 MB/.test(main().error ?? '')], [15, true], `E: 200 MB${stated ? ' (stated)' : ''}: refused, the last good list kept`)
  assert.ok(grew < 64, `E: memory grew ${Math.round(grew)} MB`)
}
assert.equal(cat.MAX_BODY, 4 * 1024 * 1024)
console.log('ok  E: a /models body over 4 MB is a failed fetch, read no further')

// F. "0" is a real price (a free model): costed at 0, accepted by the wallet-on guard.
await scenario('f', { status: 200, body: { data: [{ id: 'muse-free', pricing: { prompt: '0', completion: '0' } }] } })
assert.equal(costOf('muse-free', tokens), 0)
for (const p of ['extract', 'answer', 'rule_check', 'critic', 'research', 'continuity']) settings.saveSetting(`model.${p}`, 'muse-free', actor)
assert.equal(settings.validateSetting('wallet.enforced', true), true, 'F: a free model passes the wallet-on guard')
console.log('ok  F: a "0" price is a price')

// G. A site admin saves a model the wallet can't price: the lists are asked once, right away (no clock).
await scenario('g', { status: 200, body: listOf({ without: ['muse-spark-1.2'] }) })
reply = { status: 200, body: listOf() }
settings.saveSetting('model.extract', 'muse-spark-1.2', actor)
await refresh.refreshForModelSetting('model.extract')
assert.deepEqual([asked, costOf('muse-spark-1.2', tokens) != null], [1, true], 'G: saving an unpriced model refreshes the list')
await refresh.refreshForModelSetting('model.extract')
await refresh.refreshForModelSetting('price.muse-spark-1.2')
assert.equal(asked, 1, 'G: a priced model or another setting: not asked')
for (const p of ['extract', 'answer', 'rule_check', 'critic', 'research', 'continuity']) settings.resetSetting(`model.${p}`, actor)
console.log('ok  G: saving an unpriced model asks the connection once')
// H (c177b). A search connection is a connection of its own, unless research's web search runs through aiproxy's /search on the
// main one (NUXT_SEARCH_API=aiproxy): then it is not listed and research's catalog is the main connection's.
extra = { searchBaseUrl: 'https://search.invalid/v1', searchApiKey: 'search-key' }
assert.deepEqual([cat.aiConnections().map(c => c.name), cat.purposeConnection('research').name], [['main', 'search'], 'search'], 'H: a search connection is its own')
extra = { ...extra, searchApi: 'aiproxy' }
assert.deepEqual([cat.aiConnections().map(c => c.name), cat.purposeConnection('research').name], [['main'], 'main'], 'H: searchApi=aiproxy: research uses the main connection')
extra = {}
console.log('ok  H: NUXT_SEARCH_API=aiproxy leaves the search connection out')
server.close()
