// Model catalog probe (server/utils/model-catalog.ts, effectivePrice in server/utils/settings.ts): a model's price comes from the
// AI connection's GET /models, a site admin's price.<id> is only an override, so a newly allowed model or a /models outage never
// pauses AI. Two phases on one database, with a restart between them while the fake's /models is down:
//   node scripts/meta-fake.mjs 4821
//   HOST=localhost PORT=4820 NUXT_SESSION_PASSWORD=<32+ chars> NUXT_MODEL_MODE=live NUXT_META_API_KEY=fixture \
//     NUXT_META_BASE_URL=http://localhost:4821/v1 NUXT_SITE_ADMINS=<id> node .output/server/index.mjs
//   node scripts/model-catalog-probe.mjs http://localhost:4820 http://localhost:4821 <server cwd>/.data/storybible.db
//   (stop the server, start it again the same way, same directory)
//   node scripts/model-catalog-probe.mjs http://localhost:4820 http://localhost:4821 <server cwd>/.data/storybible.db after-restart
// Its site admin (SITE_ADMIN_EMAIL, default site-admin@model-catalog-probe.test) is listed in NUXT_SITE_ADMINS (run once on a
// fresh server: it prints the id; scripts/check-all.mjs does both phases and the restart). Checks:
// Phase 1 (the fake's /models answers the aiproxy-shaped list, models-aiproxy.json):
//  1. No price.* setting exists; Refresh lists the connection's 15 models with their prices and efforts; the admin view shows the
//     price in force as "from the connection".
//  2. The wallet can be turned on with no price.* row: the guard accepts the connection's prices.
//  3. With the wallet on, a live extraction runs and model_calls.cost_usd = its tokens × the connection's price (not price_missing).
//  4. Test: one tiny call (max_completion_tokens 5) on the purpose's connection and model, recorded in model_calls with its cost;
//     a provider error is shown as such; images and voice have no test.
//  5. A model the connection allows after the last check (here: Refresh while the fake leaves it out, like a boot check): with
//     the wallet on and no admin action, its first extraction asks /models once and is priced from it (c163 review B1).
//  Then the fake's /models is set to fail (500).
// Phase 2 (after-restart: the server restarted while /models fails):
//  6. The refresh at start-up failed and says so, and the list from phase 1 is still there (persisted).
//  7. An extraction is still priced from the persisted list.
//  8. An override beats the connection field by field (output overridden, input still the connection's).
//  9. A price the connection starts sending later (an image model listed with token prices only, then with pricing.image): the
//     first image call, which the wallet couldn't cost, asks /models once and is costed per image (c163 review B2).
// 10. Meta's plain list (no pricing): the model is unpriced, so with the wallet on extraction is refused 503 MODEL_UNPRICED before
//     any provider request; with the wallet off it runs as cost_usd null + price_missing = 1; turning the wallet on is refused.
// Every setting the probe changed is reset and the fake's /models is back to Meta's list at the end.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const fake = (process.argv[3] ?? '').replace(/\/$/, '')
const dbPath = process.argv[4]
const phase = process.argv[5] === 'after-restart' ? 2 : 1
if (!base || !fake || !dbPath) throw new Error('Usage: node scripts/model-catalog-probe.mjs <url> <fake url> <db> [after-restart]')
const ADMIN = process.env.SITE_ADMIN_EMAIL ?? 'site-admin@model-catalog-probe.test'
const PASSWORD = 'correct horse battery staple'
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }
const near = (a, b, label) => { assert.ok(a != null && Math.abs(a - b) < 1e-9, `${label}: ${a} ≠ ${b}`); console.log(`ok  ${label}`) }

function client() {
  let cookie = ''
  return async function api(path, { method = 'GET', body, form } = {}) {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { ...(form ? {} : { 'content-type': 'application/json' }), cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`); return r.data }
const post = (path, body) => fetch(fake + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json())
const queue = fixtures => post('/_queue', { fixtures })
const requests = async () => (await fetch(`${fake}/_requests`).then(r => r.json())).requests
const models = body => post('/_models', body)
const served = async () => (await fetch(`${fake}/_models`).then(r => r.json())).served
// An extraction reply whose usage the probe chooses (the recorded reply's body, usage replaced).
const reply = (input, output) => ({ fixture: 'chat-json-schema', usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } })

// The connection's prices, read from the fixture the fake serves (USD per token, strings) the way the app converts them.
const proxyBody = JSON.parse(readFileSync(new URL('../server/assets/meta-fixtures/models-aiproxy.json', import.meta.url), 'utf8')).body
const listed = id => proxyBody.data.find(m => m.id === id)
const perM = s => Math.round(Number(s) * 1e6 * 1e6) / 1e6

const health = await (await fetch(`${base}/api/health`)).json()
if (health.model !== 'live') throw new Error('Run the server in live mode against scripts/meta-fake.mjs (see the header).')
await fetch(`${fake}/_queue`, { method: 'DELETE' })
await requests()
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
const sql = (q, ...a) => db.prepare(q).all(...a)

const admin = client()
if ((await admin('/api/auth/signup', { method: 'POST', body: { name: 'Site Admin', email: ADMIN, password: PASSWORD } })).status !== 200)
  ok(await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } }), 'admin login')
const adminMe = (await admin('/api/me')).data.user
if (!adminMe.site_admin) {
  console.log(`The probe's admin account is ${adminMe.id}. Start the server with NUXT_SITE_ADMINS=${adminMe.id} and run the probe again.`)
  process.exit(1)
}
const put = (key, value) => admin('/api/admin/settings', { method: 'PUT', body: { key, value } })
const reset = key => admin('/api/admin/settings/reset', { method: 'POST', body: { key } })
const settingsView = async () => ok(await admin('/api/admin/settings'), 'settings')
const main = v => v.catalogs.find(c => c.connection === 'main')

// An owner with $5 of credits (a site admin's adjustment), keeping story days so no calendar suggestion call is made.
async function owner(label) {
  const c = client()
  ok(await c('/api/auth/signup', { method: 'POST', body: { name: `Catalog ${label}`, email: `${label}-${run}@model-catalog-probe.test`, password: PASSWORD } }), `${label} signup`)
  const studio = ok(await c('/api/studios', { method: 'POST', body: { name: `Catalog ${label}` } }), `${label} studio`)
  const project = ok(await c('/api/projects', { method: 'POST', body: { auto_extract: true, name: `Catalog ${label}`, studio_id: studio.id } }), `${label} project`)
  ok(await c(`/api/projects/${project.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } }), `${label} keeps story days`)
  ok(await admin('/api/admin/wallets/adjust', { method: 'POST', body: { studio_id: studio.id, amount_usd: 5, note: 'model-catalog probe credits' } }), `${label} credits`)
  return { c, studio, project }
}
let n = 0
const form = (text) => {
  const f = new FormData()
  f.append('files', new Blob([text], { type: 'text/markdown' }), `scene-${++n}-${run}.md`)
  return f
}
const upload = async (o) => ok(await o.c('/api/documents', { method: 'POST', form: form(`# Scene ${n}\n\nMara walks to the harbour at dawn ${n}.\n\nThe bell rings twice for ${run}.\n`) }), 'upload').results[0]
const lastExtract = o => sql(`select * from model_calls where purpose = 'extract' and project_id = ? order by rowid desc limit 1`, o.project.id)[0]

const view0 = await settingsView()
const TEXT = view0.models.find(m => m.purpose === 'extract').model.value
const sparkPrice = listed(TEXT).pricing
const IN = perM(sparkPrice.prompt), OUT = perM(sparkPrice.completion)

if (phase === 1) {
  // ---------- 1. Refresh: the connection's list and prices ----------
  for (const k of sql(`select key from site_settings where key like 'price.%'`).map(r => r.key)) ok(await reset(k), `reset ${k}`)
  check('no price.* setting at all', sql(`select count(*) n from site_settings where key like 'price.%'`)[0].n, 0)
  await models({ fixture: 'models-aiproxy', status: null })
  const refreshed = ok(await admin('/api/admin/models/refresh', { method: 'POST' }), 'refresh')
  const cat = main(refreshed)
  check('Refresh: the connection’s 15 models, no error', [cat.models.length, cat.error, !!cat.fetched_at], [15, null, true])
  const spark = cat.models.find(m => m.id === TEXT)
  check(`${TEXT}: price per 1M tokens and efforts from the list`, [spark.price.input_per_m, spark.price.output_per_m, spark.efforts], [IN, OUT, listed(TEXT).reasoning_efforts])
  const view = await settingsView()
  const pv = view.price_views[TEXT]
  check('the price in force is the connection’s, no override', [pv.override, pv.price.input_per_m, pv.source.input_per_m, pv.source.output_per_m], [null, IN, 'connection', 'connection'])
  check('the Prices row shows the connection’s price beside an empty override', [view.prices.find(p => p.model === TEXT).catalog.output_per_m, view.prices.find(p => p.model === TEXT).override], [OUT, null])
  check('extraction calls the main connection; images and voice have no test', [view.models.find(m => m.purpose === 'extract').connection, view.models.filter(m => !m.testable).map(m => m.purpose)], ['main', ['image', 'transcribe']])

  // ---------- 2. The wallet-on guard accepts the connection's prices ----------
  check('the wallet turns on with no price.* row', (await put('wallet.enforced', true)).status, 200)

  // ---------- 3. A live extraction priced from the connection ----------
  const a = await owner('a')
  await queue([reply(200_000, 50_000)])
  const up = await upload(a)
  check('extraction ran with the wallet on', [up.status, up.extraction_error ?? null], ['imported', null])
  const row = lastExtract(a)
  check('model_calls: provider usage, priced', [row.usage_source, row.input_tokens, row.output_tokens, row.price_missing], ['provider', 200_000, 50_000, 0])
  near(row.cost_usd, (200_000 * IN + 50_000 * OUT) / 1e6, 'cost_usd = tokens × the connection’s price')
  check('the wallet spent it', sql(`select count(*) n from wallet_entries where model_call_id = ?`, row.id)[0].n > 0, true)
  check('one provider request', (await requests()).length, 1)

  // ---------- 4. Test ----------
  await queue([{ fixture: 'chat-json-schema', usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } }])
  const t = ok(await admin('/api/admin/models/test', { method: 'POST', body: { purpose: 'extract' } }), 'test')
  check('Test: ok on the main connection with the saved model', [t.ok, t.model, t.connection, t.error, t.price_missing], [true, TEXT, 'main', null, false])
  near(t.cost_usd, (12 * IN + 5 * OUT) / 1e6, 'the test call is costed at the connection’s price')
  const [sent] = await requests()
  check('…one tiny chat completion: max_completion_tokens 5', [sent.method, sent.path, sent.body.model, sent.body.max_completion_tokens, sent.bearer], ['POST', '/v1/chat/completions', TEXT, 5, true])
  const testRow = sql(`select * from model_calls where target_type = 'model_test' order by rowid desc limit 1`)[0]
  check('…recorded in model_calls, no project or studio', [testRow.purpose, testRow.status, testRow.project_id, testRow.studio_id, testRow.prompt_version], ['extract', 'ok', '', null, 'model-test-v1'])
  near(testRow.cost_usd, t.cost_usd, '…with its cost')
  await queue(['error-bad-model'])
  const bad = ok(await admin('/api/admin/models/test', { method: 'POST', body: { purpose: 'critic' } }), 'failed test')
  check('a provider error is shown as the provider said it', [bad.ok, bad.error], [false, 'The connection answered 404 model_not_found: The requested model was not found.'])
  check('…and recorded as a failed call', sql(`select status from model_calls where target_type = 'model_test' order by rowid desc limit 1`)[0].status, 'failed')
  const img = await admin('/api/admin/models/test', { method: 'POST', body: { purpose: 'image' } })
  check('images have no test (400 NO_TEST): only the failed test reached the provider', [img.status, img.data.statusMessage, (await requests()).length], [400, 'NO_TEST', 1])
  const anon = await client()('/api/admin/models/test', { method: 'POST', body: { purpose: 'extract' } })
  check('anyone else: 404', anon.status, 404)

  // ---------- 5. A model allowed after the last check: priced on its first call, no admin action ----------
  const LATER = 'muse-spark-1.2'
  ok(await put('model.extract', LATER), `extraction on ${LATER} (priced: no refresh)`)
  await models({ fixture: 'models-aiproxy', status: null, without: [LATER] })
  const before = main(ok(await admin('/api/admin/models/refresh', { method: 'POST' }), 'refresh without it'))
  check(`the check before the call: ${LATER} not in the list, so not priced`, [before.models.length, before.models.some(m => m.id.endsWith(LATER))], [proxyBody.data.filter(m => !m.id.endsWith(LATER)).length, false])
  await models({ fixture: 'models-aiproxy', status: null })
  const servedBefore = await served()
  await queue([reply(100_000, 20_000)])
  const later = await upload(a)
  check(`the connection now allows it: extraction on ${LATER} runs with the wallet on`, [later.status, later.extraction_error ?? null], ['imported', null])
  const laterRow = lastExtract(a)
  check('…recorded on that model, priced', [laterRow.model_id, laterRow.price_missing, laterRow.status], [LATER, 0, 'ok'])
  near(laterRow.cost_usd, (100_000 * perM(listed(LATER).pricing.prompt) + 20_000 * perM(listed(LATER).pricing.completion)) / 1e6, '…cost_usd = tokens × the price the connection now lists')
  check('…after asking /models once, on its own', await served() - servedBefore, 1)
  ok(await reset('model.extract'), 'extraction back to its default')

  // For the restart: the connection's /models is down.
  await models({ status: 500 })
  console.log('phase 1 passed: restart the server now (same directory), then run again with after-restart')
} else {
  // ---------- 6. Restarted while /models fails: the persisted list stays ----------
  let view
  for (let i = 0; i < 50; i++) {
    view = await settingsView()
    if (main(view).error) break
    await new Promise(res => setTimeout(res, 200))
  }
  const cat = main(view)
  check('the refresh at start-up failed and says why', [/answered 500/.test(cat.error ?? ''), !!cat.error_at], [true, true])
  check('…the list from before the restart is still there', [cat.models.length, cat.fetched_at < cat.error_at], [15, true])
  check('…and still prices the model', [view.price_views[TEXT].price.input_per_m, view.price_views[TEXT].source.input_per_m], [IN, 'connection'])

  // ---------- 7. Still priced after the restart ----------
  const b = await owner('b')
  await queue([reply(100_000, 10_000)])
  const up = await upload(b)
  check('extraction ran with the wallet on', [up.status, up.extraction_error ?? null], ['imported', null])
  near(lastExtract(b).cost_usd, (100_000 * IN + 10_000 * OUT) / 1e6, 'cost_usd from the persisted list')

  // ---------- 8. An override beats the connection field by field ----------
  ok(await put(`price.${TEXT}`, { output_per_m: 10 }), 'override output')
  view = await settingsView()
  const pv = view.price_views[TEXT]
  check('override: output overridden, input still the connection’s', [pv.price.input_per_m, pv.price.output_per_m, pv.source.input_per_m, pv.source.output_per_m], [IN, 10, 'connection', 'override'])
  await queue([reply(100_000, 10_000)])
  await upload(b)
  near(lastExtract(b).cost_usd, (100_000 * IN + 10_000 * 10) / 1e6, 'cost_usd: the connection’s input, the override’s output')
  ok(await reset(`price.${TEXT}`), 'clear override')

  // ---------- 9. A price the connection starts sending later: per image ----------
  const IMAGE = view.models.find(m => m.purpose === 'image').model.value
  await models({ fixture: 'models-aiproxy', status: null, strip_pricing: { [IMAGE]: ['image'] } })
  const tokenOnly = main(ok(await admin('/api/admin/models/refresh', { method: 'POST' }), 'refresh: image listed without its image price')).models.find(m => m.id === IMAGE)
  check(`${IMAGE} listed with token prices only: priced, but not per image`, [tokenOnly.price != null, tokenOnly.price.per_image], [true, null])
  await models({ fixture: 'models-aiproxy', status: null })
  const servedImage = await served()
  await queue(['images-b64'])
  ok(await b.c('/api/images', { method: 'POST', body: { target_type: 'document', target_id: up.document_id, prompt: 'The harbour at dawn', n: 1 } }), 'image (wallet on)')
  const imgRow = sql(`select * from model_calls where purpose = 'image' and project_id = ? order by rowid desc limit 1`, b.project.id)[0]
  check('the connection now sends pricing.image: the image call ran, costed per image', [imgRow.status, imgRow.model_id, imgRow.units, imgRow.price_missing], ['ok', IMAGE, 1, 0])
  near(imgRow.cost_usd, Number(listed(IMAGE).pricing.image), '…cost_usd = 1 × the connection’s per-image price')
  check('…after asking /models once, on its own', await served() - servedImage, 1)

  // ---------- 10. Meta's plain list: unpriced ----------
  await models({ fixture: 'models-list', status: null })
  const plain = main(ok(await admin('/api/admin/models/refresh', { method: 'POST' }), 'refresh'))
  check('Meta’s list: 9 models, none priced', [plain.models.length, plain.error, plain.models.every(m => m.price === null)], [9, null, true])
  view = await settingsView()
  check('the model is unpriced now', view.price_views[TEXT].price, null)
  await requests()
  const refused = await b.c(`/api/documents/${up.document_id}/extract`, { method: 'POST', body: {} })
  check('wallet on: 503 MODEL_UNPRICED', [refused.status, refused.data.statusMessage], [503, 'MODEL_UNPRICED'])
  check('…before any provider request', (await requests()).length, 0)
  check('turning the wallet off works', (await put('wallet.enforced', false)).status, 200)
  await queue([reply(1_000, 100)])
  await upload(b)
  const row = lastExtract(b)
  check('wallet off: it runs, cost_usd null + price_missing 1', [row.cost_usd, row.price_missing, row.usage_source], [null, 1, 'provider'])
  const early = await put('wallet.enforced', true)
  check('turning the wallet on is refused while the model is unpriced (400 BAD_SETTING naming it)', [early.status, early.data.statusMessage, early.data.message.includes(TEXT)], [400, 'BAD_SETTING', true])

  await reset('wallet.enforced')
  await models({ fixture: 'models-list', status: null })
  console.log('phase 2 passed')
}
