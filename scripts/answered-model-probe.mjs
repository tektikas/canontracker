// c199: real HTTP adapters and stored rows against meta-fake, never live availability proof.
// node scripts/answered-model-probe.mjs <meta app url> <fake url> <isolated db>
// Pre-create SITE_ADMIN_EMAIL (default below), restart with its id in NUXT_SITE_ADMINS.
// The image/voice recordings lack model metadata: inject that field explicitly to test gateways that send it.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const [base, fake, dbPath] = process.argv.slice(2)
if (!base || !fake || !dbPath) throw new Error('Usage: node scripts/answered-model-probe.mjs <url> <fake url> <isolated db>')
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname), 'isolated localhost app only')
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(fake).hostname), 'localhost fake only')
const EMAIL = process.env.SITE_ADMIN_EMAIL ?? 'site-admin@answered-model-probe.test'
const PASSWORD = 'correct horse battery staple'
const fixture = name => JSON.parse(readFileSync(new URL(`../server/assets/meta-fixtures/${name}.json`, import.meta.url)))
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }
let cookie = ''
async function api(path, { method = 'GET', body, form, status = 200 } = {}) {
  const res = await fetch(base + path, { method, headers: { cookie, ...(form ? {} : { 'content-type': 'application/json' }) }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0])
  if (set.length) cookie = set.join('; ')
  const data = await res.json()
  assert.equal(res.status, status, `${path}: ${res.status} ${JSON.stringify(data).slice(0, 400)}`)
  return data
}
const queue = async fixtures => {
  await fetch(`${fake}/_queue`, { method: 'DELETE' })
  await fetch(`${fake}/_requests`)
  const res = await fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures }) })
  assert.ok(res.ok, 'queue accepted')
}
const sent = async (path, models) => {
  const { requests, queued } = await fetch(`${fake}/_requests`).then(r => r.json())
  check(`${path}: asked combos, authenticated, queue drained`, [requests.map(r => [r.path, r.bearer]), queued], [models.map(() => [`/v1${path}`, true]), []])
  // Native voice is multipart: its request JSON is a separate part, not an OpenAI file/model upload.
  const ids = requests.map(r => path === '/asr/transcribe'
    ? JSON.parse(r.body.match(/\r\n\r\n(\{[^\r\n]+\})\r\n/)[1]).model : r.body.model)
  check(`${path}: requested ids`, ids, models)
  if (path === '/asr/transcribe') {
    assert.match(requests[0].body, /name="request"/)
    assert.match(requests[0].body, /"audioEncoding":"WAV"/)
    assert.match(requests[0].body, /name="audio"/)
  }
}
assert.equal((await api('/api/health')).model, 'live')
await api('/api/auth/login', { method: 'POST', body: { email: EMAIL, password: PASSWORD } })
assert.equal((await api('/api/me')).user.site_admin, true)
const before = await api('/api/admin/settings')
const touched = []
const put = async (key, value) => { await api('/api/admin/settings', { method: 'PUT', body: { key, value } }); touched.push(key) }
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
const studio = await api('/api/studios', { method: 'POST', body: { name: 'Answering models contract' } })
const project = await api('/api/projects', { method: 'POST', body: { name: 'Combo provenance', studio_id: studio.id, auto_extract: true } })
const rows = () => db.prepare('select * from model_calls where project_id = ? order by rowid').all(project.id)
const last = purpose => rows().filter(r => r.purpose === purpose).at(-1)
const EXTRACT = 'canontracker-extract-staging', CRITIC = 'canontracker-critic-staging', IMAGE = 'canontracker-image-staging', VOICE = 'canontracker-voice-staging'
try {
  await fetch(`${fake}/_models`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixture: 'models-combos' }) })
  for (const m of before.models) await put(m.model.key, m.purpose === 'critic' ? CRITIC : m.purpose === 'image' ? IMAGE : m.purpose === 'transcribe' ? VOICE : EXTRACT)
  check('empty voice overrides use only the main catalog connection', (await api('/api/admin/settings')).catalogs.map(c => c.connection), ['main'])
  check('zero connection rates are real prices in the admin view', (await api('/api/admin/settings')).price_views[EXTRACT].price.input_per_m, 0)
  await queue([])
  await api('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } })
  assert.ok(rows().length > 10)
  check('replays have no answering model and cost zero', rows().every(r => r.answered_model === null && r.cost_usd === 0 && r.price_missing === 0), true)
  const docs = await api('/api/documents')
  await queue(['chat-json-schema'])
  await api(`/api/documents/${docs[0].id}/extract`, { method: 'POST', body: {} })
  await sent('/chat/completions', [EXTRACT])
  check('chat: requested combo and exact fixture model, zero catalog is free', [last('extract').model_id, last('extract').answered_model, last('extract').cost_usd, last('extract').price_missing], [EXTRACT, fixture('chat-json-schema').body.model, 0, 0])
  assert.notEqual(last('extract').answered_model, EXTRACT)

  // Confirm this Free studio's owner through the real local mail flow; no injected credits or ledger rows.
  await api('/api/account/verify-email-send', { method: 'POST', body: {} })
  const mailDir = join(dirname(dbPath), 'mail')
  const mails = readdirSync(mailDir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(mailDir, f), 'utf8'))).filter(m => m.to === EMAIL)
  assert.ok(mails.length, 'local confirmation mail exists')
  await api('/api/account/verify-email', { method: 'POST', body: { token: new URL(mails.at(-1).link).searchParams.get('token') } })
  const wallet = await api('/api/billing/wallet')
  check('Free studio has its monthly allowance and no spend', [wallet.plan, wallet.free.state, wallet.allowance_used_pct], ['free', 'on', 0])
  const spend = () => ({ ...db.prepare("select coalesce(-sum(amount_usd), 0) cost, count(*) n from wallet_entries where studio_id = ? and kind in ('allowance_spend', 'credit_spend')").get(studio.id) })
  const paid = { input_per_m: 1, output_per_m: 4 }
  await put('wallet.enforced', true)
  await queue(['chat-json-schema'])
  await api(`/api/documents/${docs[0].id}/extract`, { method: 'POST', body: {} })
  await sent('/chat/completions', [EXTRACT])
  check('zero catalog with wallet on records free usage without spending allowance', [last('extract').cost_usd, last('extract').price_missing, spend(), (await api('/api/billing/wallet')).allowance_used_pct], [0, 0, { cost: 0, n: 0 }, 0])

  await put(`price.${EXTRACT}`, paid)
  await queue(['chat-json-schema'])
  await api(`/api/documents/${docs[0].id}/extract`, { method: 'POST', body: {} })
  await sent('/chat/completions', [EXTRACT])
  const charged = last('extract')
  const expectedCost = charged.input_tokens / 1e6 + charged.output_tokens * 4 / 1e6
  check('admin rates price the requested combo', [charged.cost_usd, charged.price_missing], [expectedCost, 0])
  assert.ok(expectedCost > 0)
  assert.ok(Math.abs(spend().cost - expectedCost) < 1e-6, 'the Free allowance is debited at the override rates')
  check('paid combo consumes allowance, never credits', db.prepare('select kind from wallet_entries where model_call_id = ?').all(charged.id).map(r => r.kind), ['allowance_spend'])
  console.log('ok  Free allowance debited at the admin override rates')

  await put(`price.${EXTRACT}`, { input_per_m: 0, output_per_m: 0 })
  const spentBefore = spend()
  await queue(['chat-json-schema'])
  await api(`/api/documents/${docs[0].id}/extract`, { method: 'POST', body: {} })
  await sent('/chat/completions', [EXTRACT])
  check('explicit admin zero is free, with no additional spend', [last('extract').cost_usd, last('extract').price_missing, spend()], [0, 0, spentBefore])
  await queue(['chat-json-schema'])
  await api('/api/admin/models/test', { method: 'POST', body: { purpose: 'extract' } })
  await sent('/chat/completions', [EXTRACT])
  const modelTest = db.prepare("select * from model_calls where target_type = 'model_test' order by rowid desc limit 1").get()
  check('Site settings model test also records the provider model', [modelTest.model_id, modelTest.answered_model], [EXTRACT, fixture('chat-json-schema').body.model])
  const candidate = (await api('/api/facts?status=pending')).find(f => f.evidence.some(e => e.verified))
  await queue(['chat-critic-schema'])
  await api('/api/facts/critic', { method: 'POST', body: { ids: [candidate.id] } })
  await sent('/chat/completions', [CRITIC])
  check('critic: response model, combo kept for pricing', [last('critic').model_id, last('critic').answered_model], [CRITIC, fixture('chat-critic-schema').body.model])

  const draft = { kind: 'answer', verdict: 'speculative', answer: 'A fall takes about three seconds.', why: 'Idealised calculation.', claims: [{ text: 'A fall takes about three seconds.', basis: 'model', tool: null, sources: [] }] }
  // The recording's old fall_time tool is not offered by the app; use its real surface_gravity calculator.
  const call = { name: 'surface_gravity', arguments: JSON.stringify({ mass: 1, mass_unit: 'earth', radius: 1, radius_unit: 'earth' }) }
  await queue([{ fixture: 'responses-stateless-turn1', call }, { fixture: 'responses-stateless-turn2', content: JSON.stringify(draft) }])
  const result = await api('/api/research', { method: 'POST', body: { question: 'How long does a fall of 45 metres take?' } })
  const note = result.notes[0]
  assert.ok(note?.id, 'research stored a note')
  await sent('/responses', [EXTRACT, EXTRACT])
  const steps = rows().filter(r => r.target_id === note.id && r.usage_source === 'provider')
  check('research: each of two Responses steps stores its own model', steps.map(r => [r.step, r.model_id, r.answered_model, r.cost_usd]), [0, 1].map((step, i) => [step, EXTRACT, fixture(`responses-stateless-turn${i + 1}`).body.model, 0]))
  check('a real calculator succeeds and has no answering model', rows().filter(r => r.target_id === note.id && r.tool === call.name).map(r => [r.status, r.error, r.answered_model]), [['ok', null, null]])
  const activity = (await api(`/api/agents/runs?run=${note.id}`))[0]
  check('Agent activity: run and each model step expose answering ids', [activity.answered_model, activity.steps.filter(s => s.usage_source === 'provider').map(s => s.answered_model)], [[...new Set(steps.map(s => s.answered_model))].join(' + '), steps.map(s => s.answered_model)])
  check('/api/model-calls exposes the stored answering id', (await api('/api/model-calls')).find(r => r.id === steps[0].id).answered_model, steps[0].answered_model)

  await queue([{ fixture: 'responses-stateless-turn1', call, strip: ['model'] }, { fixture: 'responses-stateless-turn2', model: 'gpt-6.1-sol', content: JSON.stringify(draft) }])
  const fallback = await api('/api/research', { method: 'POST', body: { question: 'How long does a fall of 46 metres take?' } })
  await sent('/responses', [EXTRACT, EXTRACT])
  check('Responses: absent model and a changed answering model stay local to each step', rows().filter(r => r.target_id === fallback.notes[0].id && r.usage_source === 'provider').map(r => r.answered_model), [null, 'gpt-6.1-sol'])
  const freeText = rows().filter(r => r.usage_source === 'provider' && r.unit_kind === 'tokens' && r.cost_usd === 0)
  assert.ok(freeText.length > 0, 'free text combo calls were recorded')
  check('free text combos write no wallet spend', freeText.flatMap(r => db.prepare("select kind from wallet_entries where model_call_id = ? and kind in ('allowance_spend', 'credit_spend')").all(r.id)), [])

  const entity = await api('/api/entities', { method: 'POST', body: { name: 'Contract illustrator', kind: 'character' } })
  const debited = (row, expectedCost) => {
    const entries = db.prepare('select kind, amount_usd from wallet_entries where model_call_id = ?').all(row.id)
    check(`${row.purpose}: wallet debits the Free allowance`, entries.map(e => e.kind), ['allowance_spend'])
    assert.ok(Math.abs(entries[0].amount_usd + expectedCost) < 1e-8, `${row.purpose}: signed ledger debit equals -${expectedCost}, got ${entries[0].amount_usd}`)
    console.log(`ok  ${row.purpose}: allowance_spend amount_usd = ${entries[0].amount_usd}`)
  }
  for (const withModel of [true, false]) {
    const reported = fixture('images-b64').request.body.model
    await queue([{ fixture: 'images-b64', ...(withModel ? { model: reported } : {}) }])
    await api('/api/images', { method: 'POST', body: { target_type: 'entity', target_id: entity.id, prompt: 'An editorial portrait', n: 1 } })
    await sent('/images/generations', [IMAGE])
    const row = last('image')
    check(`image: ${withModel ? 'reported model' : 'absent model stays null'}, real combo price`, [row.model_id, row.answered_model, row.cost_usd, row.units, row.unit_kind, row.price_missing], [IMAGE, withModel ? reported : null, 0.01, 1, 'images', 0])
    debited(row, 0.01)
  }
  {
    const portraitDir = join(dirname(dbPath), 'portraits', project.id)
    const filesBefore = readdirSync(portraitDir).sort()
    const imgsBefore = db.prepare('select count(*) n from images where project_id = ?').get(project.id).n
    const spentBeforeDecline = spend()
    await queue(['error-image-declined'])
    const declined = await api('/api/images', { method: 'POST', body: { target_type: 'entity', target_id: entity.id, prompt: 'A dramatic scene', n: 1 }, status: 422 })
    await sent('/images/generations', [IMAGE])
    const row = last('image')
    check('image declined (wallet on): 422 IMAGE_DECLINED, no row/file, $0 model_calls, wallet hold released', {
      statusMessage: declined.statusMessage,
      code: declined.data?.code,
      filesUnchanged: JSON.stringify(readdirSync(portraitDir).sort()) === JSON.stringify(filesBefore),
      rowsUnchanged: db.prepare('select count(*) n from images where project_id = ?').get(project.id).n === imgsBefore,
      callStatus: row.status,
      callCost: row.cost_usd,
      callUsageSource: row.usage_source,
      callAnsweredModel: row.answered_model,
      callHasPolicyCode: row.error?.includes('content_policy_violation') ?? false,
      noWalletSpend: db.prepare('select kind from wallet_entries where model_call_id = ?').all(row.id).length === 0 && spend().cost === spentBeforeDecline.cost && spend().n === spentBeforeDecline.n,
      holdReleased: (await api(`/api/admin/wallets?studio=${studio.id}`)).studio.wallet.reserved_usd === 0,
    }, {
      statusMessage: 'IMAGE_DECLINED',
      code: 'IMAGE_DECLINED',
      filesUnchanged: true,
      rowsUnchanged: true,
      callStatus: 'failed',
      callCost: 0,
      callUsageSource: 'none',
      callAnsweredModel: null,
      callHasPolicyCode: true,
      noWalletSpend: true,
      holdReleased: true,
    })
  }
  const wav = readFileSync(new URL('../public/samples/harl-crier-take.wav', import.meta.url))
  for (const withModel of [true, false]) {
    const reported = fixture('asr-transcribe').request.body.model
    await queue([{ fixture: 'asr-transcribe', ...(withModel ? { model: reported } : {}) }])
    const form = new FormData()
    form.append('audio', new Blob([wav]), 'harl-crier-take.wav')
    await api('/api/voice/transcribe', { method: 'POST', form })
    await sent('/asr/transcribe', [VOICE])
    const row = last('transcribe')
    const seconds = fixture('asr-transcribe').body.audioDurationMs / 1000
    const expectedCost = seconds / 60 * 0.003
    check(`voice: ${withModel ? 'reported model' : 'absent model stays null'}, real combo price`, [row.model_id, row.answered_model, row.units, row.unit_kind, row.price_missing], [VOICE, withModel ? reported : null, seconds, 'audio_seconds', 0])
    assert.ok(Math.abs(row.cost_usd - expectedCost) < 1e-10, 'voice cost is $0.00005 per provider audio second')
    debited(row, expectedCost)
  }
  for (const strip of [[], ['model']]) {
    await queue([{ fixture: 'chat-json-schema', content: 'invalid JSON', strip }])
    await api(`/api/documents/${docs[0].id}/extract`, { method: 'POST', body: {} }).catch(() => {})
    await sent('/chat/completions', [EXTRACT])
    check('bad JSON still records the provider model, absence is never guessed', [last('extract').status, last('extract').answered_model], ['failed', strip.length ? null : fixture('chat-json-schema').body.model])
  }
} finally {
  // Fresh isolated server required; retain any pre-existing model overrides if present.
  for (const key of [...new Set(touched)].toReversed()) {
    const original = before.models.map(m => m.model).concat(before.plans, before.prices.map(p => ({ key: p.key, overridden: !!p.override, value: p.override }))).find(s => s.key === key)
    if (original?.overridden) await api('/api/admin/settings', { method: 'PUT', body: { key, value: original.value } })
    else await api('/api/admin/settings/reset', { method: 'POST', body: { key } })
  }
  await fetch(`${fake}/_models`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixture: 'models-list' }) })
  db.close()
}
console.log('\nall answered-model checks passed (meta-fake only)')
