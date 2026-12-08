// Site settings probe (/admin/settings, server/utils/settings.ts) against a running server:
//   node scripts/admin-settings-probe.mjs <url> [<fake url>]
// NUXT_SITE_ADMINS lists user ids, never e-mails. The probe signs up (or logs in as) site-admin@admin-settings-probe.test
// (another via SITE_ADMIN_EMAIL); the server must list that account's id. Run it once on a fresh server: it fails and prints
// the id to list, then restart the server with it (scripts/check-all.mjs does exactly that). Checks:
// 1. Signed out and a signed-in non-admin get 404 on every /api/admin route and on the page; /api/me says site_admin false.
//    An account that takes the admin's e-mail (after the admin moved to another one) is still not an admin; the admin, on
//    a new e-mail, still is: admin is the account, not the address.
// 2. The admin sees every setting at its code default; saving a model, a prompt override, a price and plan values puts each
//    in the change log (newest first) with its old and new value; reset goes back to the default; restore puts back the value
//    a logged change replaced.
// 3. Invalid values (empty or spaced model id, negative price, margin over 500, fractional seats, empty prompt, unrecognised setting key,
//    a non-boolean) are 400 BAD_SETTING and change nothing, log included.
// 4. Model calls: on a mock server (no fake url) an Ask after a prompt override still records the plain prompt version
//    (recorded output never used the override). With <fake url> (the server in live mode against scripts/meta-fake.mjs), the
//    live call sends the saved model and the override as its system prompt and records prompt_version "answer-v5+o<hash8>";
//    after a reset it sends the code's prompt and records "answer-v5" again.
// Everything the probe changed is reset at the end, so the server is left at its defaults.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const fake = (process.argv[3] ?? '').replace(/\/$/, '')
if (!base) throw new Error('Usage: node scripts/admin-settings-probe.mjs <url> [<fake url>]')
const ADMIN = process.env.SITE_ADMIN_EMAIL ?? 'site-admin@admin-settings-probe.test'
const PASSWORD = 'correct horse battery staple'
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }

function client() {
  let cookie = ''
  return async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`); return r.data }

const health = await (await fetch(`${base}/api/health`)).json()
const live = health.model === 'live'
if (live && !fake) throw new Error('The server runs in live mode: pass the meta-fake url as the second argument.')

// ---------- 1. Not an admin: 404 everywhere ----------
const ROUTES = [
  ['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings', { key: 'model.answer', value: 'x' }], ['POST', '/api/admin/settings/reset', { key: 'model.answer' }],
  ['POST', '/api/admin/settings/restore', { log_id: 'set_0000000000000000' }], ['GET', '/api/admin/settings/log'], ['GET', '/api/admin'], ['GET', '/api/admin/anything'],
]
const anon = client()
check('signed out: 404 on every admin route', await Promise.all(ROUTES.map(async ([method, path, body]) => (await anon(path, { method, body })).status)), ROUTES.map(() => 404))
const user = client()
ok(await user('/api/auth/signup', { method: 'POST', body: { name: 'Not Admin', email: `not-admin-${run}@admin-settings-probe.test`, password: PASSWORD } }), 'non-admin signup')
const userStudio = ok(await user('/api/studios', { method: 'POST', body: { name: 'Plain Studio' } }), 'studio')
ok(await user('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Plain', studio_id: userStudio.id } }), 'project')
check('non-admin (studio owner): 404 on every admin route', await Promise.all(ROUTES.map(async ([method, path, body]) => (await user(path, { method, body })).status)), ROUTES.map(() => 404))
check('non-admin: /api/me site_admin false', (await user('/api/me')).data.user.site_admin, false)
check('non-admin: the page is 404', (await user('/admin/settings')).status, 404)

// ---------- 2. The admin ----------
const admin = client()
const signup = await admin('/api/auth/signup', { method: 'POST', body: { name: 'Site Admin', email: ADMIN, password: PASSWORD } })
if (signup.status !== 200) ok(await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } }), 'admin login')
const adminMe = (await admin('/api/me')).data.user
if (!adminMe.site_admin) {
  console.log(`The probe's admin account is ${adminMe.id}. Start the server with NUXT_SITE_ADMINS=${adminMe.id} and run the probe again.`)
  process.exit(1)
}
check('admin: /api/me site_admin true (listed by user id)', adminMe.site_admin, true)

// E-mails never grant admin: the admin moves to another address, a throwaway takes the admin's old one.
const MOVED = `site-admin-moved-${run}@admin-settings-probe.test`
ok(await admin('/api/account/profile', { method: 'PATCH', body: { name: 'Site Admin', email: MOVED } }), 'admin moves e-mail')
ok(await user('/api/account/profile', { method: 'PATCH', body: { name: 'Not Admin', email: ADMIN } }), 'throwaway takes the admin e-mail')
check('an account with the admin\'s e-mail is still not an admin', [(await user('/api/me')).data.user.site_admin, ...await Promise.all(ROUTES.map(async ([method, path, body]) => (await user(path, { method, body })).status))], [false, ...ROUTES.map(() => 404)])
check('the admin on another e-mail is still an admin', [(await admin('/api/me')).data.user.site_admin, (await admin('/api/admin/settings')).status], [true, 200])
ok(await user('/api/account/profile', { method: 'PATCH', body: { name: 'Not Admin', email: `not-admin-${run}@admin-settings-probe.test` } }), 'throwaway gives it back')
ok(await admin('/api/account/profile', { method: 'PATCH', body: { name: 'Site Admin', email: ADMIN } }), 'admin moves back')
const page = await admin('/admin/settings')
check('admin: the page is 200 without a project, with ? → /help/site-settings', [page.status, /<a [^>]*aria-label="Help for this page"[^>]*href="\/help\/site-settings"|<a [^>]*href="\/help\/site-settings"[^>]*aria-label="Help for this page"/.test(page.data)], [200, true])

const view = async () => ok(await admin('/api/admin/settings'), 'GET settings')
const strip = ({ log, ...rest }) => rest
const v0 = await view()
const model = (v, p) => v.models.find(m => m.purpose === p)
const plan = (v, k) => v.plans.find(p => p.key === k)
const prompt = (v, p) => v.prompts.find(x => x.purpose === p)
// A reused server may hold settings from an earlier run that stopped half-way: put every key back first.
for (const k of [...v0.models.flatMap(m => [m.model, m.effort].filter(Boolean)), ...v0.plans].filter(r => r.overridden).map(r => r.key).concat(v0.prompts.filter(p => p.override).map(p => p.key), v0.prices.filter(p => p.value && p.model.startsWith('probe-')).map(p => p.key)))
  ok(await admin('/api/admin/settings/reset', { method: 'POST', body: { key: k } }), `pre-reset ${k}`)
const start = await view()
check('defaults: eight purposes, answer on the code model, nothing overridden', [start.models.length, model(start, 'answer').model.value === model(start, 'answer').model.default, start.models.some(m => m.model.overridden)], [8, true, false])
check('defaults: effort where it applies (not images or voice)', start.models.filter(m => m.effort).map(m => m.purpose), ['extract', 'answer', 'rule_check', 'critic', 'research', 'continuity'])
check('defaults: plans', start.plans.map(p => [p.key, p.value]), [
  ['plan.free.seats', 1], ['plan.free.included_usd', 1], ['plan.individual.seats', 1], ['plan.individual.monthly_usd', 14.99], ['plan.individual.included_usd', 5], ['plan.team.monthly_usd', 49.99], ['plan.team.included_usd', 20],
  ['plan.team.seats', 5], ['plan.team.addon_2x_usd', null], ['plan.team.addon_5x_usd', null], ['trial.allowance_usd', 1], ['credits.margin_pct', 0], ['stripe.tax_enabled', false], ['guest.ai_cap_usd', 0.25], ['wallet.enforced', false]])
check('defaults: six prompts, code text shown, no override', [start.prompts.length, prompt(start, 'answer').default.startsWith('Answer questions about a story'), start.prompts.every(p => p.override === null && p.default.length > 100)], [6, true, true])
const codeModel = model(start, 'answer').model.default
const topId = start.log.entries[0]?.id
const newSince = async () => { const l = (await view()).log.entries; const i = l.findIndex(e => e.id === topId); return i < 0 ? l : l.slice(0, i) }
const put = (key, value) => admin('/api/admin/settings', { method: 'PUT', body: { key, value } })

const MODEL = `probe-model-${run}`
const OVERRIDE = `Answer only from the facts given (${run}). Return JSON {"answer": string or null, "fact_ids": [ids used]}.`
const MARK = `+o${createHash('sha256').update(OVERRIDE).digest('hex').slice(0, 8)}`
const PRICE = { input_per_m: 1.25, cached_input_per_m: 0.31, output_per_m: 5, per_image: null, per_audio_min: null }
ok(await put('model.answer', MODEL), 'save model')
ok(await put('prompt.answer', OVERRIDE), 'save prompt')
ok(await put(`price.${MODEL}`, PRICE), 'save price')
ok(await put('plan.team.seats', 7), 'save seats')
ok(await put('credits.margin_pct', 25), 'save margin')
ok(await put('stripe.tax_enabled', true), 'save tax')
const v1 = await view()
check('saved values are in force', [model(v1, 'answer').model.value, model(v1, 'answer').model.overridden, prompt(v1, 'answer').override, prompt(v1, 'answer').override_version, v1.prices.find(p => p.model === MODEL)?.value, plan(v1, 'plan.team.seats').value, plan(v1, 'credits.margin_pct').value, plan(v1, 'stripe.tax_enabled').value],
  [MODEL, true, OVERRIDE, `answer-v5${MARK}`, PRICE, 7, 25, true])
check('a new model gets a price row marked as used', v1.prices.find(p => p.model === MODEL)?.used_by, ['Ask (canon answers)'])
const log1 = await newSince()
check('change log: each save, newest first, with old → new and who', log1.map(e => [e.key, e.action, e.old_value, e.new_value, e.actor_email]), [
  ['stripe.tax_enabled', 'set', null, true, ADMIN], ['credits.margin_pct', 'set', null, 25, ADMIN], ['plan.team.seats', 'set', null, 7, ADMIN],
  [`price.${MODEL}`, 'set', null, PRICE, ADMIN], ['prompt.answer', 'set', null, OVERRIDE, ADMIN], ['model.answer', 'set', null, MODEL, ADMIN]])
ok(await put('plan.team.seats', 9), 'save seats again')
const second = (await newSince())[0]
check('change log: a second save keeps the old explicit value', [second.key, second.old_value, second.new_value], ['plan.team.seats', 7, 9])
const same = ok(await put('plan.team.seats', 9), 'save the same value')
check('saving the same value changes nothing and logs nothing', [same.changed, (await newSince()).length], [false, log1.length + 1])

// ---------- 3. Invalid values ----------
const before = strip(await view())
const beforeLog = (await newSince()).length
const BAD = [
  ['model.answer', ''], ['model.answer', '   '], ['model.answer', 'has space'], ['model.answer', 42], ['effort.answer', 'extreme'], ['effort.image', 'low'],
  [`price.${MODEL}`, { input_per_m: -1 }], [`price.${MODEL}`, { cached_input_per_m: -1, input_per_m: 1 }], [`price.${MODEL}`, { cached_input_per_m: 'cheap' }], [`price.${MODEL}`, { input_per_m: 'cheap' }], [`price.${MODEL}`, { input_per_m: null, output_per_m: null }], [`price.${MODEL}`, { per_token: 1 }], [`price.${MODEL}`, 3],
  ['credits.margin_pct', 501], ['credits.margin_pct', -1], ['plan.team.seats', 2.5], ['plan.team.seats', 0], ['plan.individual.monthly_usd', -0.01], ['trial.allowance_usd', '1'], ['plan.team.addon_2x_usd', 0.2], ['plan.team.addon_5x_usd', 'cheap'], ['credits.min_topup_usd', 10],
  ['prompt.answer', ''], ['prompt.answer', '  \n '], ['prompt.image', 'draw'], ['stripe.tax_enabled', 'yes'], ['no.such.key', 1], ['price.bad id', { input_per_m: 1 }],
  // The AI wallet can't be turned on while a text model has no price (the code models here have none).
  ['wallet.enforced', true],
]
const statuses = []
for (const [key, value] of BAD) statuses.push(await put(key, value).then(r => [key, r.status, r.data.statusMessage]))
check('invalid values are 400 BAD_SETTING', statuses, BAD.map(([key]) => [key, 400, 'BAD_SETTING']))
check('…and nothing changed, log included', [strip(await view()), (await newSince()).length], [before, beforeLog])
check('reset of an unrecognised setting key is 400', (await admin('/api/admin/settings/reset', { method: 'POST', body: { key: 'nope' } })).status, 400)
check('restore of an unknown log entry is 404', (await admin('/api/admin/settings/restore', { method: 'POST', body: { log_id: 'set_0000000000000000' } })).status, 404)

// ---------- 4. A model call after the override ----------
const studio = ok(await admin('/api/studios', { method: 'POST', body: { name: `Admin Probe ${run}` } }), 'admin studio')
ok(await admin('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Admin probe', studio_id: studio.id } }), 'admin project')
ok(await admin('/api/demo/load', { method: 'POST', body: { set: 'lantern-row' } }), 'load lantern-row')
const question = 'Where is Ines at 20:30 on Day 1?'
const queue = names => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: names }) }).then(r => r.json())
const sent = () => fetch(`${fake}/_requests`).then(r => r.json())
const lastAnswer = async () => (await admin('/api/model-calls')).data.find(c => c.purpose === 'answer')
if (!live) {
  ok(await admin('/api/qa', { method: 'POST', body: { question } }), 'ask')
  const row = await lastAnswer()
  check('mock: the override is not used, the trace keeps the plain version', [row.model_id, row.prompt_version], ['mock:recorded-fixtures', 'answer-v5'])
} else {
  await sent() // start clean
  await queue(['chat-json-schema'])
  ok(await admin('/api/qa', { method: 'POST', body: { question } }), 'ask (live)')
  const req = (await sent()).requests
  // The project's language rule follows the override (server/utils/language.ts: it is not part of the prompt a site admin edits).
  check('live: one call with the saved model and the override as system prompt, then the language rule', [req.length, req[0]?.body.model, req[0]?.body.messages[0].role, req[0]?.body.messages[0].content.startsWith(`${OVERRIDE}\n\nLanguage: this project's language is `)], [1, MODEL, 'system', true])
  const row = await lastAnswer()
  check('live: model_calls records the model and prompt_version +o<hash8>', [row.model_id, row.prompt_version], [MODEL, `answer-v5${MARK}`])
}

// ---------- Reset and restore ----------
ok(await admin('/api/admin/settings/reset', { method: 'POST', body: { key: 'prompt.answer' } }), 'reset prompt')
ok(await admin('/api/admin/settings/reset', { method: 'POST', body: { key: 'model.answer' } }), 'reset model')
const v2 = await view()
check('reset: back to the code default', [model(v2, 'answer').model.value, model(v2, 'answer').model.overridden, prompt(v2, 'answer').override, prompt(v2, 'answer').override_version], [codeModel, false, null, null])
const resetEntry = (await newSince())[0]
check('change log: reset logged with the old value', [resetEntry.key, resetEntry.action, resetEntry.old_value, resetEntry.new_value], ['model.answer', 'reset', MODEL, null])
if (live) {
  await queue(['chat-json-schema'])
  ok(await admin('/api/qa', { method: 'POST', body: { question } }), 'ask after reset')
  const req = (await sent()).requests
  check('live after reset: the code model and prompt again', [req[0]?.body.model, req[0]?.body.messages[0].content.startsWith('Answer questions about a story')], [codeModel, true])
  check('live after reset: plain prompt version', (await lastAnswer()).prompt_version, 'answer-v5')
}
ok(await admin('/api/admin/settings/restore', { method: 'POST', body: { log_id: resetEntry.id } }), 'restore')
const v3 = await view()
check('restore: the value the reset replaced is back', [model(v3, 'answer').model.value, model(v3, 'answer').model.overridden], [MODEL, true])
const restoreEntry = (await newSince())[0]
check('change log: restore logged too', [restoreEntry.key, restoreEntry.action, restoreEntry.old_value, restoreEntry.new_value], ['model.answer', 'restore', null, MODEL])
const promptEntry = (await newSince()).find(e => e.key === 'prompt.answer' && e.action === 'set')
ok(await admin('/api/admin/settings/restore', { method: 'POST', body: { log_id: promptEntry.id } }), 'restore to the default')
check('restoring a first save goes back to the default', prompt(await view(), 'answer').override, null)
const page2 = await admin('/api/admin/settings/log')
check('log route: newest first, same entries', ok(page2, 'log').entries[0].id, (await newSince())[0].id)

// ---------- Leave the server at its defaults ----------
for (const k of ['model.answer', `price.${MODEL}`, 'plan.team.seats', 'credits.margin_pct', 'stripe.tax_enabled', 'wallet.enforced']) ok(await admin('/api/admin/settings/reset', { method: 'POST', body: { key: k } }), `reset ${k}`)
const end = await view()
check('end: every setting at its default', [end.models.some(m => m.model.overridden || m.effort?.overridden), end.plans.some(p => p.overridden), end.prompts.some(p => p.override)], [false, false, false])
console.log(`\nall site settings checks passed (${live ? 'live calls via the fake' : 'mock server'})`)
