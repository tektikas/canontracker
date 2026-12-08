// Metering probe (server/utils/usage.ts): every model call writes a model_calls row with its studio, its person, what it used
// and what it cost at the site settings' cost-basis prices.
//   node scripts/meta-fake.mjs 4791
//   HOST=localhost PORT=4790 NUXT_SESSION_PASSWORD=<32+ chars> NUXT_MODEL_MODE=live NUXT_META_API_KEY=fixture \
//     NUXT_META_BASE_URL=http://localhost:4791/v1 NUXT_SITE_ADMINS=<id> node .output/server/index.mjs
//   node scripts/metering-probe.mjs http://localhost:4790 http://localhost:4791 <server cwd>/.data/storybible.db
// The probe signs up (or logs in as) site-admin@metering-probe.test (another via SITE_ADMIN_EMAIL) to set prices; the server must
// list that account's id in NUXT_SITE_ADMINS (run once on a fresh server: it prints the id; scripts/check-all.mjs restarts the
// server with it). Checks, reading the rows straight from <db>:
// 1. A sample load replays its recording: rows with usage_source replay, cost 0, attributed to the loader and the studio.
// 2. Extraction, Ask, the critic, research, an image and a transcription, each against a real recorded provider envelope,
//    write a row with the studio, the person, input/output tokens (or images / audio seconds) from the provider's usage and
//    the cost the saved prices give.
// 3. The same replies without their usage block are recorded usage_missing = 1, usage_source estimate, a non-zero estimate,
//    and priced: never silently free.
// 4. A model with no price is cost_usd null + price_missing = 1, never 0.
// 5. A background extraction uploaded by an editor is attributed to that editor (the job keeps its request's access), while
//    the owner is the one polling it.
// 6. Cost is shown on Agent activity (in dollars, matching the rows) to the site admin, who joins the owner's studio as a viewer to
//    read it; Agent activity and /api/model-calls are refused (403) to owners and editors (site admins only, c142 and c155).
// 7. studioUsage() (imported, on the same database) sums the studio's rows: calls, tokens, images, audio seconds, cost, flags.
// 8. Loading another sample (a project reset) keeps the billed rows as ledger (detached, trace text cleared, not in
//    the site admin's Agent activity) and drops the replayed ones: a reset never erases spend. A call recorded before schema 17 as paid with a studio's
//    AI key (written straight into <db>) keeps cost 0 in model_calls, never billed, and kept by the reset too.
// Every price the probe set is reset at the end.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { RETIRED_USAGE_SOURCE } from '../server/utils/db.ts'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const fake = (process.argv[3] ?? '').replace(/\/$/, '')
const dbPath = process.argv[4]
if (!base || !fake || !dbPath) throw new Error('Usage: node scripts/metering-probe.mjs <url> <fake url> <db>')
const ADMIN = process.env.SITE_ADMIN_EMAIL ?? 'site-admin@metering-probe.test'
const PASSWORD = 'correct horse battery staple'
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }
const near = (a, b) => a != null && Math.abs(a - b) < 1e-9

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
const queue = fixtures => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures }) }).then(r => r.json())
const drained = async (label, n) => {
  const { requests, queued } = await fetch(`${fake}/_requests`).then(r => r.json())
  check(`${label}: ${n} provider request(s), queue drained`, [requests.length, queued], [n, []])
}
const fixture = name => JSON.parse(readFileSync(new URL(`../server/assets/meta-fixtures/${name}.json`, import.meta.url), 'utf8'))

const health = await (await fetch(`${base}/api/health`)).json()
if (health.model !== 'live') throw new Error('Run the server in live mode against scripts/meta-fake.mjs (see the header).')
await fetch(`${fake}/_requests`) // start clean
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
// Rows of the probe studio's projects only: the server builds the guest demo template in the background meanwhile.
let studioId = ''
const rowsSince = (rowid, purpose) => db.prepare(`select rowid, * from model_calls where rowid > ? and purpose = ?
  and project_id in (select id from projects where studio_id = ?) order by rowid`).all(rowid, purpose, studioId)
const lastRowid = () => db.prepare('select coalesce(max(rowid), 0) n from model_calls').get().n

// ---------- Prices (site admin) ----------
const admin = client()
const signup = await admin('/api/auth/signup', { method: 'POST', body: { name: 'Site Admin', email: ADMIN, password: PASSWORD } })
if (signup.status !== 200) ok(await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } }), 'admin login')
const adminMe = (await admin('/api/me')).data.user
if (!adminMe.site_admin) {
  console.log(`The probe's admin account is ${adminMe.id}. Start the server with NUXT_SITE_ADMINS=${adminMe.id} and run the probe again.`)
  process.exit(1)
}
const view = ok(await admin('/api/admin/settings'), 'GET settings')
const modelOf = purpose => view.models.find(m => m.purpose === purpose).model.value
const TEXT = modelOf('extract'), IMAGE = modelOf('image'), VOICE = modelOf('transcribe')
check('extraction, Ask, the critic and research use one text model here', [modelOf('answer'), modelOf('critic'), modelOf('research')], [TEXT, TEXT, TEXT])
const PRICES = { [TEXT]: { input_per_m: 1.25, cached_input_per_m: 0.125, output_per_m: 5, per_image: null, per_audio_min: null }, [IMAGE]: { input_per_m: null, cached_input_per_m: null, output_per_m: null, per_image: 0.04, per_audio_min: null }, [VOICE]: { input_per_m: null, cached_input_per_m: null, output_per_m: null, per_image: null, per_audio_min: 0.006 } }
const touched = []
for (const [model, price] of Object.entries(PRICES)) {
  ok(await admin('/api/admin/settings', { method: 'PUT', body: { key: `price.${model}`, value: price } }), `price ${model}`)
  touched.push(`price.${model}`)
}
// cached: the part of i read from the provider's cache, at cached_input_per_m (0.125 here).
const tokenCost = (i, o, cached = 0) => (i - cached) * 1.25 / 1e6 + cached * 0.125 / 1e6 + o * 5 / 1e6

try {
  // ---------- Owner, studio, project ----------
  const owner = client()
  ok(await owner('/api/auth/signup', { method: 'POST', body: { name: 'Meter Owner', email: `owner-${run}@metering-probe.test`, password: PASSWORD } }), 'owner signup')
  const studio = ok(await owner('/api/studios', { method: 'POST', body: { name: 'Meter Studio' } }), 'studio')
  studioId = studio.id
  ok(await owner('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Meter', studio_id: studio.id } }), 'project')
  // Agent activity is site-admin only (c155): the site admin reads it as a viewer of the owner's studio (the owner can't).
  const adminLink = ok(await owner('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), 'invite the site admin')
  ok(await admin(`/api/invites/${adminLink.token}/accept`, { method: 'POST' }), 'site admin joins as viewer')
  const me = (await owner('/api/me')).data.user
  const who = r => [r.studio_id, r.user_id]

  // 1. Replay: a sample load costs nothing and says so.
  let mark = lastRowid()
  ok(await owner('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } }), 'load broken-tide')
  const replay = rowsSince(mark, 'extract')
  assert.ok(replay.length >= 10, `replayed extraction rows (${replay.length})`)
  check('sample load: every extraction row is replay, cost 0, owner and studio', [...new Set(replay.map(r => JSON.stringify([r.usage_source, r.cost_usd, r.price_missing, r.usage_missing, ...who(r)])))],
    [JSON.stringify(['replay', 0, 0, 0, studio.id, me.id])])
  await drained('sample load', 0)
  const replayRun = ok(await admin('/api/agents/runs?purpose=extract'), 'runs').find(r => r.id === replay[0].id)
  check('site admin: a replayed run is recorded, replay, $0', [replayRun.cost.usd, replayRun.cost.replay, replayRun.cost.unpriced], [0, true, 0])

  // 2a. The critic on one verified pending candidate (real critic envelope: 341 in / 871 out).
  const projectId = db.prepare('select project_id from model_calls where rowid = ?').get(replay[0].rowid).project_id
  const cand = db.prepare(`select f.id from facts f where f.project_id = ? and f.status = 'pending' and exists (select 1 from evidence e where e.fact_id = f.id and e.verified = 1) order by f.rowid limit 1`).get(projectId)
  mark = lastRowid()
  await queue(['chat-critic-schema'])
  ok(await owner('/api/facts/critic', { method: 'POST', body: { ids: [cand.id] } }), 'critic')
  await drained('critic', 1)
  const usage = n => fixture(n).body.usage
  const critic = rowsSince(mark, 'critic')
  const cu = usage('chat-critic-schema')
  check('critic: provider tokens, priced, attributed', critic.map(r => [r.usage_source, r.input_tokens, r.output_tokens, r.units, r.unit_kind, near(r.cost_usd, tokenCost(cu.prompt_tokens, cu.completion_tokens)), r.model_id, ...who(r)]),
    [['provider', cu.prompt_tokens, cu.completion_tokens, cu.prompt_tokens + cu.completion_tokens, 'tokens', true, TEXT, studio.id, me.id]])

  // 2b. Research (Responses API): one model step with the real envelope's usage. Its prose answer isn't the JSON research
  // answer, so the run fails after the step, which was still made and paid for.
  mark = lastRowid()
  await queue(['responses-stateless-turn2'])
  check('research: the step ran (answer not JSON: 502)', (await owner('/api/research', { method: 'POST', body: { question: `How long does a fall of 45 metres take? (${run})` } })).status, 502)
  await drained('research', 1)
  const ru = usage('responses-stateless-turn2')
  const research = rowsSince(mark, 'research')
  check('research: the model step has provider tokens and cost; the failure note is no request, cost 0', research.map(r => [r.step, r.tool, r.usage_source, r.input_tokens, r.output_tokens, r.cost_usd == null ? null : near(r.cost_usd, tokenCost(ru.input_tokens, ru.output_tokens, ru.input_tokens_details?.cached_tokens ?? 0)) || r.cost_usd, ...who(r)]),
    [[0, null, 'provider', ru.input_tokens, ru.output_tokens, true, studio.id, me.id], [1, null, 'none', null, null, 0, studio.id, me.id]])

  // 3a. Research reply without usage: estimated, flagged, priced.
  mark = lastRowid()
  await queue([{ fixture: 'responses-stateless-turn2', strip: ['usage'] }])
  await owner('/api/research', { method: 'POST', body: { question: `How long does a fall of 50 metres take? (${run})` } })
  await drained('research without usage', 1)
  const [rEst] = rowsSince(mark, 'research')
  check('research without usage: estimate, usage_missing 1, cost from the estimate', [rEst.usage_source, rEst.usage_missing, rEst.input_tokens > 0, rEst.output_tokens > 0, near(rEst.cost_usd, tokenCost(rEst.input_tokens, rEst.output_tokens)), rEst.price_missing],
    ['estimate', 1, true, true, true, 0])

  // 3b'. A gateway that reports only total_tokens: provider usage, all of it priced as input, not flagged missing.
  mark = lastRowid()
  await queue([{ fixture: 'responses-stateless-turn2', strip: ['usage'], usage: { total_tokens: 700 } }])
  await owner('/api/research', { method: 'POST', body: { question: `How long does a fall of 55 metres take? (${run})` } })
  await drained('research with total_tokens only', 1)
  const [rTot] = rowsSince(mark, 'research')
  check('research with total_tokens only: provider, 700 input / 0 output, not missing, priced at the input rate', [rTot.usage_source, rTot.usage_missing, rTot.input_tokens, rTot.output_tokens, near(rTot.cost_usd, tokenCost(700, 0))],
    ['provider', 0, 700, 0, true])

  // 3b''. Cached input tokens (input_tokens_details.cached_tokens, part of input_tokens): priced at cached_input_per_m, the rest at the input rate.
  mark = lastRowid()
  await queue([{ fixture: 'responses-stateless-turn2', strip: ['usage'], usage: { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 400 } } }])
  await owner('/api/research', { method: 'POST', body: { question: `How long does a fall of 45 metres take? (${run})` } })
  await drained('research with cached tokens', 1)
  const [rCached] = rowsSince(mark, 'research')
  check('research with cached tokens: input counted whole, cached part at cached_input_per_m', [rCached.usage_source, rCached.input_tokens, rCached.output_tokens, near(rCached.cost_usd, 600 * 1.25 / 1e6 + 400 * 0.125 / 1e6 + 100 * 5 / 1e6)],
    ['provider', 1000, 100, true])

  // 3c. A call recorded before schema 17 as paid with a studio's AI key (staging holds such rows) keeps its retired usage_source
  // as history: Agent activity lists it as an ordinary past run at $0, it is never billed (7), and a
  // reset keeps it as ledger like billed rows (8). Written the way that build wrote it: cost 0, priced, real tokens.
  const retiredId = `mc_retired_${run}`
  {
    const w = new DatabaseSync(dbPath, { timeout: 5000 })
    try {
      w.prepare(`insert into model_calls (id, purpose, model_id, prompt_version, target_type, target_id, input_refs, input, status, latency_ms, output_summary, created_at, project_id,
        studio_id, user_id, input_tokens, output_tokens, units, unit_kind, cost_usd, usage_source, usage_missing, price_missing)
        values (?, 'answer', 'gpt-6.2-astra', 'answer-v5', 'question', ?, '[]', 'Where is Ines?', 'ok', 40, 'Ines is at the docks.', ?, ?, ?, ?, 500, 50, 550, 'tokens', 0, ?, 0, 0)`)
        .run(retiredId, `q_retired_${run}`, new Date().toISOString(), projectId, studio.id, me.id, RETIRED_USAGE_SOURCE)
    } finally { w.close() }
  }
  const retiredRun = ok(await admin('/api/agents/runs?purpose=answer'), 'runs').find(r => r.id === retiredId)
  check('retired call: listed on Agent activity as an ordinary run, $0, not replay', [!!retiredRun, retiredRun?.cost.usd, retiredRun?.cost.replay], [true, 0, false])

  // Lantern Row: canon to answer from, three documents to re-extract. Loading it resets the project.
  const billed = [...critic, ...research.filter(r => r.usage_source !== 'none'), rEst, rTot, rCached].map(r => r.id)
  ok(await owner('/api/demo/load', { method: 'POST', body: { set: 'lantern-row' } }), 'load lantern-row')
  check('reset: the retired call is kept as detached ledger, trace text cleared, its usage_source kept', { ...db.prepare('select detached_at is not null detached, input, output_summary, usage_source, cost_usd from model_calls where id = ?').get(retiredId) },
    { detached: 1, input: null, output_summary: null, usage_source: RETIRED_USAGE_SOURCE, cost_usd: 0 })
  const kept = db.prepare(`select id, detached_at is not null detached, input, output_summary, cost_usd from model_calls where id in (select value from json_each(?)) order by rowid`).all(JSON.stringify(billed))
  check('reset: billed rows kept as detached ledger, trace text cleared, cost kept', kept.map(r => [r.id, r.detached, r.input, r.output_summary, r.cost_usd > 0]), billed.map(id => [id, 1, null, null, true]))
  check('reset: replayed and no-request rows are gone', db.prepare(`select count(*) n from model_calls where id in (select value from json_each(?))`).get(JSON.stringify([...replay, ...research.filter(r => r.usage_source === 'none')].map(r => r.id))).n, 0)
  check('reset: Agent activity no longer lists them', ok(await admin('/api/agents/runs'), 'runs').filter(r => r.purpose === 'critic' || r.purpose === 'research').length, 0)
  const question = 'Where is Ines at 20:30 on Day 1?'

  // 2c. Ask.
  mark = lastRowid()
  await queue(['chat-json-schema'])
  ok(await owner('/api/qa', { method: 'POST', body: { question } }), 'ask')
  await drained('ask', 1)
  const au = usage('chat-json-schema')
  const [ans] = rowsSince(mark, 'answer')
  check('answer: provider tokens, priced, attributed', [ans.usage_source, ans.input_tokens, ans.output_tokens, ans.tokens, near(ans.cost_usd, tokenCost(au.prompt_tokens, au.completion_tokens)), ...who(ans)],
    ['provider', au.prompt_tokens, au.completion_tokens, au.prompt_tokens + au.completion_tokens, true, studio.id, me.id])

  // 3b. Ask without usage.
  mark = lastRowid()
  await queue([{ fixture: 'chat-json-schema', strip: ['usage'] }])
  ok(await owner('/api/qa', { method: 'POST', body: { question } }), 'ask without usage')
  await drained('ask without usage', 1)
  const [ansEst] = rowsSince(mark, 'answer')
  check('answer without usage: estimate (chars/4 of the prompt > 0), usage_missing 1, priced', [ansEst.usage_source, ansEst.usage_missing, ansEst.input_tokens > 50, ansEst.output_tokens > 0, near(ansEst.cost_usd, tokenCost(ansEst.input_tokens, ansEst.output_tokens))],
    ['estimate', 1, true, true, true])

  // 2d. Extraction (synchronous re-extract of one document).
  const docs = ok(await owner('/api/documents'), 'documents')
  mark = lastRowid()
  await queue(['chat-json-schema'])
  ok(await owner(`/api/documents/${docs[0].id}/extract`, { method: 'POST', body: {} }), 're-extract')
  await drained('extract', 1)
  const ex = rowsSince(mark, 'extract')
  check('extraction: provider tokens, priced, attributed', ex.map(r => [r.target_id, r.usage_source, r.input_tokens, r.output_tokens, near(r.cost_usd, tokenCost(au.prompt_tokens, au.completion_tokens)), ...who(r)]),
    [[docs[0].id, 'provider', au.prompt_tokens, au.completion_tokens, true, studio.id, me.id]])

  // 2e. Image: billed per image returned.
  const entity = ok(await owner('/api/entities'), 'entities').find(e => e.name === 'Ines')
  mark = lastRowid()
  await queue(['images-b64'])
  ok(await owner('/api/images', { method: 'POST', body: { target_type: 'entity', target_id: entity.id, prompt: 'Ines at the furnace', n: 1 } }), 'image')
  await drained('image', 1)
  const iu = usage('images-b64')
  const [img] = rowsSince(mark, 'image')
  check('image: 1 image at per_image, its tokens recorded, attributed', [img.usage_source, img.units, img.unit_kind, img.input_tokens, img.output_tokens, near(img.cost_usd, 0.04), img.model_id, ...who(img)],
    ['provider', 1, 'images', iu.input_tokens, iu.output_tokens, true, IMAGE, studio.id, me.id])

  // 4. A model with no price: cost unknown, flagged, never 0.
  ok(await admin('/api/admin/settings/reset', { method: 'POST', body: { key: `price.${IMAGE}` } }), 'reset image price')
  mark = lastRowid()
  await queue(['images-b64'])
  ok(await owner('/api/images', { method: 'POST', body: { target_type: 'entity', target_id: entity.id, prompt: 'Ines at dawn', n: 1 } }), 'image (unpriced)')
  await drained('image unpriced', 1)
  const [imgNo] = rowsSince(mark, 'image')
  check('unpriced model: cost_usd null, price_missing 1, units still recorded', [imgNo.cost_usd, imgNo.price_missing, imgNo.units, imgNo.usage_source], [null, 1, 1, 'provider'])

  // 2f. Transcription: billed by the provider's audio length.
  const wav = readFileSync(new URL('../public/samples/harl-crier-take.wav', import.meta.url))
  const voice = async (label) => {
    const f = new FormData()
    f.append('audio', new Blob([wav]), 'clip.wav')
    return ok(await owner('/api/voice/transcribe', { method: 'POST', form: f }), label)
  }
  mark = lastRowid()
  await queue(['asr-transcribe'])
  await voice('dictation')
  await drained('transcribe', 1)
  const secs = fixture('asr-transcribe').body.audioDurationMs / 1000
  const [tr] = rowsSince(mark, 'transcribe')
  check('transcribe: provider audio seconds at per_audio_min, attributed', [tr.usage_source, tr.units, tr.unit_kind, tr.input_tokens, near(tr.cost_usd, secs / 60 * 0.006), tr.model_id, ...who(tr)],
    ['provider', secs, 'audio_seconds', null, true, VOICE, studio.id, me.id])

  // 3c. Transcription without the provider's duration: the seconds sent, flagged.
  mark = lastRowid()
  await queue([{ fixture: 'asr-transcribe', strip: ['audioDurationMs'] }])
  await voice('dictation without duration')
  await drained('transcribe without duration', 1)
  const [trEst] = rowsSince(mark, 'transcribe')
  check('transcribe without duration: the WAV length sent (≈ the take), usage_missing 1, priced', [trEst.usage_source, trEst.usage_missing, Math.abs(trEst.units - secs) < 1, near(trEst.cost_usd, trEst.units / 60 * 0.006)],
    ['estimate', 1, true, true])

  // 5. Background extraction by an editor, polled by the owner.
  const link = ok(await owner('/api/team/invites', { method: 'POST', body: { role: 'editor', days: 1 } }), 'invite')
  const editor = client()
  ok(await editor('/api/auth/signup', { method: 'POST', body: { name: 'Meter Editor', email: `editor-${run}@metering-probe.test`, password: PASSWORD } }), 'editor signup')
  ok(await editor(`/api/invites/${link.token}/accept`, { method: 'POST' }), 'editor joins')
  const editorMe = (await editor('/api/me')).data.user
  mark = lastRowid()
  await queue(['chat-json-schema'])
  const form = new FormData()
  form.append('files', new Blob([`# Ledger\n\nInes counts the lamps at the furnace on Day 2 (${run}).`], { type: 'text/markdown' }), `ledger-${run}.md`)
  form.append('background', '1')
  const up = ok(await editor('/api/documents', { method: 'POST', form }), 'background upload')
  const docId = up.results[0].document_id ?? up.results[0].id
  let state
  for (let i = 0; i < 100; i++) {
    state = ok(await owner('/api/extractions'), 'poll').find(x => x.document_id === docId)?.status
    if (state === 'done' || state === 'failed') break
    await new Promise(r => setTimeout(r, 200))
  }
  check('background extraction finished', state, 'done')
  await drained('background extraction', 1)
  const bg = rowsSince(mark, 'extract')
  check('background extraction: attributed to the uploading editor, not the owner polling', bg.map(r => [r.target_id, r.usage_source, ...who(r)]), [[docId, 'provider', studio.id, editorMe.id]])

  // 6. Who sees cost.
  const runs = ok(await admin('/api/agents/runs'), 'site admin runs')
  const one = runs.find(r => r.id === ans.id)
  check('site admin: Agent activity shows the run\'s cost in dollars, as in the row', [near(one.cost.usd, ans.cost_usd), one.cost.estimated, one.cost.replay, one.steps.every(s => s.cost)], [true, 0, false, true])
  const unpricedRun = runs.find(r => r.id === imgNo.id)
  check('site admin: the unpriced image run names its model', [unpricedRun.cost.unpriced, unpricedRun.cost.unpriced_models], [1, [imgNo.model_id]])
  // Agent activity carries cost and the model id: no studio member gets it (owner included), so no cost reaches them.
  const eRuns = await editor('/api/agents/runs')
  const oRuns = await owner('/api/agents/runs')
  check('editor and owner: Agent activity is refused (site admins only), nothing about cost in the answer', [eRuns.status, oRuns.status, JSON.stringify([eRuns.data, oRuns.data]).includes('cost')], [403, 403, false])
  // /api/model-calls is site-admin only (c142; the site admin's own read, with cost, is in metrics-access-probe): no member, owner included, gets a row.
  const eCalls = await editor('/api/model-calls')
  check('editor: /api/model-calls is refused, so no cost or billing attribution reaches them', [eCalls.status, JSON.stringify(eCalls.data).includes('cost_usd')], [403, false])
  const oCalls = await owner('/api/model-calls')
  check('owner: /api/model-calls is refused too (site admins only)', [oCalls.status, JSON.stringify(oCalls.data).includes('cost_usd')], [403, false])

  // 7. studioUsage() on this database sums exactly the studio's rows.
  Object.assign(globalThis, { useDb: () => db })
  const { studioUsage } = await import('../server/utils/usage.ts')
  const from = '2000-01-01T00:00:00.000Z', to = '2100-01-01T00:00:00.000Z'
  const mine = db.prepare('select * from model_calls where studio_id = ?').all(studio.id)
  const sum = f => mine.reduce((n, r) => n + f(r), 0)
  const u = studioUsage(studio.id, from, to)
  check('studioUsage: billed_calls counts provider and estimate rows only (calls counts every row)', [u.billed_calls, u.calls > u.billed_calls],
    [mine.filter(r => r.usage_source === 'provider' || r.usage_source === 'estimate').length, true])
  check('studioUsage: the retired call counts in calls, never in billed_calls', [mine.some(r => r.id === retiredId && r.usage_source === RETIRED_USAGE_SOURCE), u.billed_calls], [true, mine.filter(r => r.usage_source === 'provider' || r.usage_source === 'estimate').length])
  check('studioUsage: calls, tokens, images, audio seconds, flags', [u.calls, u.input_tokens, u.output_tokens, u.images, u.audio_seconds, u.unpriced_calls, u.estimated_calls],
    [mine.length, sum(r => r.input_tokens ?? 0), sum(r => r.output_tokens ?? 0), 2, sum(r => (r.unit_kind === 'audio_seconds' ? r.units : 0)), 1, 3])
  check('studioUsage: cost is the sum of the priced rows', near(u.cost_usd, sum(r => r.cost_usd ?? 0)), true)
  check('studioUsage: by purpose adds up', u.by_purpose.reduce((n, p) => n + p.calls, 0), u.calls)
  check('studioUsage: an empty period is zero', studioUsage(studio.id, to, '2200-01-01T00:00:00.000Z').calls, 0)
  check('studioUsage: the admin\'s rows are not this studio\'s', db.prepare('select count(*) n from model_calls where studio_id = ? and user_id = ?').get(studio.id, adminMe.id).n, 0)
} finally {
  for (const key of touched) await admin('/api/admin/settings/reset', { method: 'POST', body: { key } })
  db.close()
}
console.log('\nall metering checks passed')
