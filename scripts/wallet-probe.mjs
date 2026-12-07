// AI wallet probe (server/utils/wallet.ts): node scripts/wallet-probe.mjs <url> <fake url> <db>
//   node scripts/meta-fake.mjs 4811
//   HOST=localhost PORT=4810 NUXT_SESSION_PASSWORD=<32+ chars> NUXT_MODEL_MODE=meta NUXT_META_API_KEY=fixture \
//     NUXT_META_BASE_URL=http://localhost:4811/v1 NUXT_SITE_ADMINS=<id> NUXT_STRIPE_SECRET_KEY=sk_test_unused \
//     NUXT_STRIPE_WEBHOOK_SECRET=<secret> NUXT_STRIPE_NAMESPACE=wallet_probe node .output/server/index.mjs
//   STRIPE_WEBHOOK_SECRET=<same secret> node scripts/wallet-probe.mjs http://localhost:4810 http://localhost:4811 <server cwd>/.data/storybible.db
// The server runs in meta mode against scripts/meta-fake.mjs (live calls that cost something; usage set per reply), in mail log
// mode (the confirmation link is read from <server cwd>/.data/mail), with a webhook secret the probe also has, so it signs
// top-up events exactly as Stripe does. No Stripe API call is made: Checkout itself isn't opened (no keys here); a top-up is
// proven with its signed checkout.session.completed event. Its site admin (SITE_ADMIN_EMAIL, default
// site-admin@wallet-probe.test) is listed in NUXT_SITE_ADMINS: it sets prices, the margin and the Individual allowance, and
// adjusts credits. Checks:
// 1. An unverified Free studio can't use AI: AI_TRIAL_NEEDS_EMAIL, no provider request; the upload itself still imports.
// 2. Confirming the e-mail turns on the Free studio's monthly allowance (c164: plan.free.included_usd, $1 of cost; no credits);
//    live extractions spend it (37%, 85%, then past $1), model_calls, the ledger and the percentage /api/billing/wallet returns
//    agree; past it AI is refused (402 with the plain message and renews_on, no provider request; an editor is told to ask the
//    owner) and non-AI work goes on; no dollar amount or token count reaches a Free member (wallet, /api/me, /api/billing, Home,
//    Plan, the 402 body; Home, Plan and the sidebar also as rendered in a headless browser for the owner and an editor at
//    37/85/100%); the call that crosses $1 is booked to that period's allowance, never as negative credits; moving the studio's
//    anniversary (studios.created_at in the probe's db) gives the full allowance back, three periods in a row.
// 3. The same mailbox again (a +tag variant, and the old address after the first account moved away) funds no second studio;
//    one account that changes its e-mail and opens more studios funds one (3b).
// 4. Top-ups are retired (c166): POST /api/billing/topup is 410 TOPUP_RETIRED; a signed webhook for a top-up session opened
//    before still credits once: a repeat delivery and a second event for the same session are ignored, a tampered amount isn't.
// 5. Individual plan: the included allowance is spent first, then credits at the margin.
// 6. A model without a price is refused (MODEL_UNPRICED) before any call.
// 7. Three background extractions at once on a balance below one call: one provider request, two refused, and the month's
//    allowance overdrawn by at most that one call (no negative credits).
// 8. A guest's live AI is capped (GUEST_AI_LIMIT after the cap).
// 9. A site admin's adjustment is in the ledger and the audit; anyone else gets 404.
// c165: no customer reads a dollar balance or a token count for AI use. Extra usage reads as a percentage left (credits_left_pct:
// credits left ÷ the credits held after the latest entry that added any): 100% after a top-up, ~60% after spending, for an
// Individual owner and its editor and for a Free owner with credits, in the API and in a headless browser (Home, Plan, the
// sidebar: no "$" amount and no token count in the visible text; the plan cards and the receipt row of an earlier purchase show
// prices). A site admin's Site settings → Wallets still shows dollars. Wording: an unconfirmed owner reads "confirm your
// e-mail" even with a confirmed co-owner who funds another studio (3c); plan.free.included_usd 0 reads "AI isn't included in the
// Free plan right now", not "one studio per person" (10).
// c166: no credit purchase. Free and Individual owners at 100% see only Upgrade (no "Buy extra usage", no Raise limit), in the API
// (action upgrade) and in a headless browser (11). Team (11b): with both add-on prices set the Plan tab offers 2x and 5x limits,
// with one unset only the other, with none no add-on at all; the only "$" there besides the plan cards is the add-on's price; a
// Team owner at 100% is told to raise the limit only while an add-on is priced. A site admin's removal with nothing to measure
// it against reads "Removed" (direction out) in the API and on the Plan tab (11c). Desktop and phone.
// Every setting the probe changed is reset at the end.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const fake = (process.argv[3] ?? '').replace(/\/$/, '')
const dbPath = process.argv[4]
if (!base || !fake || !dbPath) throw new Error('Usage: node scripts/wallet-probe.mjs <url> <fake url> <db>')
const SECRET = process.env.STRIPE_WEBHOOK_SECRET
if (!SECRET) throw new Error('Set STRIPE_WEBHOOK_SECRET to the server\'s webhook secret (see the header).')
const NS = process.env.STRIPE_NAMESPACE ?? 'wallet_probe'
const ADMIN = process.env.SITE_ADMIN_EMAIL ?? 'site-admin@wallet-probe.test'
const PASSWORD = 'correct horse battery staple'
const run = Date.now().toString(36)
const mailDir = join(dirname(dbPath), 'mail')
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }
const near = (a, b, label) => { assert.ok(a != null && Math.abs(a - b) < 1e-6, `${label}: ${a} ≠ ${b}`); console.log(`ok  ${label}`) }

function client() {
  // Cookies by name: a page answer that sets another cookie (Home, Plan) keeps the session.
  const jar = new Map()
  return async function api(path, { method = 'GET', body, form } = {}) {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { ...(form ? {} : { 'content-type': 'application/json' }), cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
    for (const c of res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))) {
      const i = c.indexOf('=')
      jar.set(c.slice(0, i), c.slice(i + 1))
    }
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`); return r.data }
const queue = fixtures => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures }) }).then(r => r.json())
const requests = async () => (await fetch(`${fake}/_requests`).then(r => r.json()))
// One extraction reply whose usage the probe chooses (the recorded reply's body, usage replaced): cost = in × $1/M + out × $4/M.
const reply = (input, output) => ({ fixture: 'chat-json-schema', usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } })
const IN = 1, OUT = 4, MARGIN = 25
const costOf = (i, o) => (i * IN + o * OUT) / 1e6
const credits = c => c * (1 + MARGIN / 100)

const health = await (await fetch(`${base}/api/health`)).json()
if (health.model !== 'meta') throw new Error('Run the server in meta mode against scripts/meta-fake.mjs (see the header).')
await fetch(`${fake}/_queue`, { method: 'DELETE' }) // replies another run left behind would be spent here
await requests()
const db = new DatabaseSync(dbPath, { timeout: 5000 })
const sql = (q, ...a) => db.prepare(q).all(...a)

// ---------- Site admin: prices, margin ----------
const admin = client()
if ((await admin('/api/auth/signup', { method: 'POST', body: { name: 'Site Admin', email: ADMIN, password: PASSWORD } })).status !== 200)
  ok(await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } }), 'admin login')
const adminMe = (await admin('/api/me')).data.user
if (!adminMe.site_admin) {
  console.log(`The probe's admin account is ${adminMe.id}. Start the server with NUXT_SITE_ADMINS=${adminMe.id} and run the probe again.`)
  process.exit(1)
}
const view = ok(await admin('/api/admin/settings'), 'settings')
const TEXT = view.models.find(m => m.purpose === 'extract').model.value
const touched = new Set()
const put = async (key, value) => { touched.add(key); return ok(await admin('/api/admin/settings', { method: 'PUT', body: { key, value } }), key) }
for (const key of ['wallet.enforced', 'plan.free.included_usd', 'plan.free.seats', 'trial.allowance_usd', 'plan.team.addon_2x_usd', 'plan.team.addon_5x_usd', 'guest.ai_cap_usd'])
  if (view.plans.find(p => p.key === key)?.overridden) await admin('/api/admin/settings/reset', { method: 'POST', body: { key } })
// Off by default. Turning it on is refused while a text model has no price, then works once it has one.
await admin('/api/admin/settings/reset', { method: 'POST', body: { key: `price.${TEXT}` } })
check('the wallet is off by default', view.plans.find(p => p.key === 'wallet.enforced').default, false)
const early = await admin('/api/admin/settings', { method: 'PUT', body: { key: 'wallet.enforced', value: true } })
check('turning the wallet on with an unpriced text model: 400 BAD_SETTING naming it', [early.status, early.data.statusMessage, early.data.message.includes(TEXT)], [400, 'BAD_SETTING', true])
await put(`price.${TEXT}`, { input_per_m: IN, output_per_m: OUT, per_image: null, per_audio_min: null })
await put('credits.margin_pct', MARGIN)
await put('wallet.enforced', true)

// keepDays: a person keeps story days before the first import, so the AI's calendar suggestion (c145) makes no model call and the
// request counts and ledger sums below stay exact. Owner a doesn't: its first import is refused by the wallet, and the suggestion
// waits for the first extraction the AI runs (section 2).
async function owner(label, email = `${label}-${run}@wallet-probe.test`, keepDays = true) {
  const c = client()
  ok(await c('/api/auth/signup', { method: 'POST', body: { name: `Wallet ${label}`, email, password: PASSWORD } }), `${label} signup`)
  const studio = ok(await c('/api/studios', { method: 'POST', body: { name: `Wallet ${label}` } }), `${label} studio`)
  const project = ok(await c('/api/projects', { method: 'POST', body: { auto_extract: true, name: `Wallet ${label}`, studio_id: studio.id } }), `${label} project`)
  if (keepDays) ok(await c(`/api/projects/${project.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } }), `${label} keeps story days`)
  return { c, studio, project, email, me: (await c('/api/me')).data.user }
}
const calendarState = async (o) => {
  for (let i = 0; i < 100; i++) {
    const s = ok(await o.c(`/api/projects/${o.project.id}`), 'project').project.calendar_suggest
    if (s !== 'asking') return s
    await new Promise(res => setTimeout(res, 100))
  }
  throw new Error('the calendar suggestion never settled')
}
const CALENDAR_PROMPT = 'You read the opening of a story\'s source text'
const form = (files, background = false) => {
  const f = new FormData()
  for (const [name, text] of files) f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  if (background) f.append('background', '1')
  return f
}
const upload = async (c, files, background) => ok(await c('/api/documents', { method: 'POST', form: form(files, background) }), 'upload').results
const scene = n => [`scene-${n}-${run}.md`, `# Scene ${n}\n\nMara walks to the harbour at dawn ${n}.\n\nThe bell rings twice for ${run}.\n`]
// Credit dollars straight from the ledger: a Free studio's API answers carry no dollars.
const creditsDb = studioId => sql(`select coalesce(sum(amount_usd), 0) n from wallet_entries where studio_id = ? and kind in ('trial_grant', 'topup', 'credit_spend', 'refund', 'admin_adjust')`, studioId)[0].n
const wallet = async c => ok(await c('/api/billing/wallet'), 'wallet')
const verify = async (u) => {
  const mails = readdirSync(mailDir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(mailDir, f), 'utf8'))).filter(m => m.to === u.email)
  assert.ok(mails.length, `a confirmation mail for ${u.email}`)
  const token = new URL(mails.at(-1).link).searchParams.get('token')
  return ok(await client()('/api/account/verify-email', { method: 'POST', body: { token } }), 'verify')
}
const reextract = (c, id) => c(`/api/documents/${id}/extract`, { method: 'POST', body: {} })
const entries = studioId => sql('select kind, amount_usd, cost_usd, model_call_id from wallet_entries where studio_id = ? order by rowid', studioId)
const allowanceUsed = (studioId, periodStart) => sql(`select coalesce(-sum(amount_usd), 0) n from wallet_entries where studio_id = ? and kind = 'allowance_spend' and period_start = ?`, studioId, periodStart)[0].n
// No dollar amount or token count for a Free member: every *_usd field null (recursively), no "$<digits>", no "<n> tokens".
function usdFields(o, path = '') {
  if (!o || typeof o !== 'object') return []
  return Object.entries(o).flatMap(([k, v]) => [...(/_usd$/.test(k) && v != null ? [`${path}${k}=${v}`] : []), ...usdFields(v, `${path}${k}.`)])
}
const MONEY_OR_TOKENS = /\$\s?\d|\b\d[\d,]*\s*tokens?\b|input_tokens|output_tokens/i
const noMoney = (label, o) => check(label, [usdFields(o), MONEY_OR_TOKENS.test(JSON.stringify(o))], [[], false])

// The rendered pages (c164 review item 4): the wallet UI is client-only (useWallet, server: false), so the HTML says nothing.
// A headless Chromium signs in as the person and reads the visible text of Home, the Plan tab and the sidebar meter once the
// percentage is on screen, at desktop 1280×800 and phone 390×844. Needs playwright-core (PLAYWRIGHT_MODULE, CHROMIUM_PATH);
// without it one SKIP line (not a pass). WALLET_PROBE_SHOTS=<dir> keeps a screenshot of each page.
function findPlaywright() {
  const tries = [() => createRequire(import.meta.url)('playwright-core')]
  if (process.env.PLAYWRIGHT_MODULE) tries.push(() => createRequire(join(process.env.PLAYWRIGHT_MODULE, 'x.js'))('playwright-core'))
  tries.push(() => {
    const bin = execFileSync('which', ['playwright-cli'], { encoding: 'utf8' }).trim()
    return createRequire(join(dirname(bin), '..', 'lib', 'node_modules', '@playwright', 'cli', 'x.js'))('playwright-core')
  })
  for (const t of tries) { try { return t() } catch { /* next */ } }
}
let browser = null
{
  const pw = findPlaywright()
  if (!pw) console.log('SKIP rendered-page checks: playwright-core not found (set PLAYWRIGHT_MODULE)')
  else {
    try { browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined }) } catch (e) { console.log(`SKIP rendered-page checks: no Chromium (${String(e.message).split('\n')[0]})`) }
  }
}
const SHOTS = process.env.WALLET_PROBE_SHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const SCREENS = [{ name: 'desktop', viewport: { width: 1280, height: 800 } }, { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]
const VISIBLE_MONEY = /\$\s?\d|\btokens?\b/i
// What used to be sold beside a plan (extra usage) and Team's add-on: never offered to Free or Individual (c166).
const BUY_MORE = /Buy extra usage|Top up|Raise limit|Raise it|Add [25]x|Extra AI/i
async function rendered(who, email, pct) {
  if (!browser) return
  for (const screen of SCREENS) {
    const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
    try {
      const login = await context.request.post('/api/auth/login', { data: { email, password: PASSWORD } })
      assert.ok(login.ok(), `${who} browser login: ${login.status()}`)
      const page = await context.newPage()
      for (const [name, path] of [['home', '/'], ['plan', '/settings/plan']]) {
        await page.goto(path)
        await page.waitForSelector('.free-ai', { timeout: 20000 })
        await page.waitForLoadState('networkidle')
        if (SHOTS) await page.screenshot({ path: join(SHOTS, `free-${pct}-${who}-${name}-${screen.name}.png`), fullPage: true })
        // The plan cards' own prices ($0, $14.99 a month …) are product prices, not AI amounts: read apart, then left out.
        const seen = await page.evaluate(() => {
          const prices = [...document.querySelectorAll('.price')].map(e => e.textContent?.trim())
          for (const e of document.querySelectorAll('.price')) e.remove()
          const meter = document.querySelector('.ai-meter')
          const buttons = [...document.querySelectorAll('main .btn, main button')].filter(e => e.checkVisibility({ visibilityProperty: true })).map(e => e.textContent?.replace(/\s+/g, ' ').trim())
          return { text: document.body.innerText, panel: document.querySelector('.free-ai')?.innerText ?? '', meter: meter && meter.checkVisibility({ visibilityProperty: true }) ? meter.innerText : null, prices, buttons }
        })
        const where = `browser ${screen.name}, ${who}, ${name} at ${pct}%`
        check(`${where}: “This month’s AI use: ${pct}%” on screen, no dollar amount or token count in the visible text`,
          [seen.panel.includes(`This month’s AI use: ${pct}%`), seen.text.match(VISIBLE_MONEY)?.[0] ?? null], [true, null])
        if (seen.meter != null) check(`${where}: the sidebar meter reads the same percentage, no dollars`, [seen.meter.includes(`This month’s AI use: ${pct}%`), VISIBLE_MONEY.test(seen.meter)], [true, false])
        else assert.ok(screen.isMobile, `${where}: the sidebar meter is visible on desktop`) // phone: the sidebar is a closed drawer
        if (name === 'plan') assert.ok(seen.prices.every(x => /^\$\d+(\.\d\d)?( \/ month)?$/.test(x ?? '') || x === 'Provided by CanonTracker'), `${where}: only the plan cards' prices carry a $ (${seen.prices})`)
        // c166: nothing to buy but a plan. At 100% the owner's way on is Upgrade; nobody is offered extra usage or a raised limit.
        check(`${where}: no way to buy extra usage or raise the limit`, [seen.buttons.filter(b => BUY_MORE.test(b ?? '')), BUY_MORE.test(seen.text)], [[], false])
        if (pct === 100 && who === 'owner') check(`${where}: at 100% the way on is Upgrade`, [seen.buttons.includes('Upgrade')], [true])
      }
    } finally { await context.close() }
  }
}

// c165: Individual and Free-with-credits studios. The visible text of Home and Plan has no "$" amount for AI use and no token
// count; the Extra usage tile and the sidebar meter read the percentage. What may carry a "$": the plan cards (.price), the
// "$14.99 a month" line, Team's add-on prices (.addon-price, c166) and the receipt row of a purchase ("Extra usage bought ...").
const PLAN_MONTHLY = /\$\d+(\.\d\d)? a month/g
async function openPages(email, fn, screens = SCREENS) {
  if (!browser) return
  for (const screen of screens) {
    const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
    try {
      const login = await context.request.post('/api/auth/login', { data: { email, password: PASSWORD } })
      assert.ok(login.ok(), `browser login ${email}: ${login.status()}`)
      await fn(await context.newPage(), screen)
    } finally { await context.close() }
  }
}
async function readPage(page, path, selector) {
  const answered = page.waitForResponse(r => r.url().includes('/api/billing/wallet') && r.ok(), { timeout: 20000 })
  await page.goto(path)
  await answered
  if (selector) await page.waitForSelector(selector, { timeout: 20000 })
  await page.waitForLoadState('networkidle')
  await page.waitForSelector('.ai-meter', { state: 'attached', timeout: 5000 }).catch(() => {}) // the sidebar (a closed drawer on phones) renders with the wallet
  return page
}
const readText = page => page.evaluate(() => {
  const norm = t => (t ?? '').replace(/\s+/g, ' ').trim()
  const isReceipt = tr => /Extra usage bought/.test(tr.textContent ?? '')
  const receipt = [...document.querySelectorAll('.ledger tbody tr')].filter(isReceipt).map(tr => norm(tr.textContent))
  const tile = [...document.querySelectorAll('#credits .tile')].map(e => norm(e.innerText)).find(t => /Extra usage/.test(t)) ?? null
  const history = [...document.querySelectorAll('.ledger tbody tr')].filter(tr => !isReceipt(tr)).map(tr => norm(tr.textContent))
  const meterEl = document.querySelector('.ai-meter')
  const meter = meterEl && meterEl.checkVisibility({ visibilityProperty: true }) ? norm(meterEl.innerText) : null
  for (const e of document.querySelectorAll('.price, .addon-price')) e.remove()
  for (const tr of [...document.querySelectorAll('.ledger tbody tr')].filter(isReceipt)) tr.remove()
  return { text: norm(document.body.innerText), receipt, history, tile, meter }
})
async function renderedExtra(who, email, pct, { receipt = false } = {}) {
  await openPages(email, async (page, screen) => {
    for (const [name, path, selector] of [['home', '/', null], ['plan', '/settings/plan', '#credits .tile']]) {
      await readPage(page, path, selector)
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `extra-${pct}-${who.replaceAll(' ', '-')}-${name}-${screen.name}.png`), fullPage: true })
      const seen = await readText(page)
      const where = `browser ${screen.name}, ${who}, ${name}`
      check(`${where}: no dollar amount for AI use and no token count in the visible text`, [seen.text.replace(PLAN_MONTHLY, '').match(VISIBLE_MONEY)?.[0] ?? null], [null])
      if (name === 'plan') {
        check(`${where}: the Extra usage tile reads ${pct}% left`, [seen.tile?.includes(`${pct}% left`) ?? false], [true])
        check(`${where}: no history row carries a dollar amount`, seen.history.filter(r => VISIBLE_MONEY.test(r)), [])
        if (receipt) check(`${where}: the purchase's receipt row keeps its price`, [seen.receipt.length >= 1 && seen.receipt.every(r => /\$\d+\.\d\d/.test(r))], [true])
      }
      if (seen.meter != null) check(`${where}: the sidebar meter reads “Extra usage: ${pct}% left”`, [seen.meter.includes(`Extra usage: ${pct}% left`)], [true])
      else assert.ok(screen.isMobile, `${where}: the sidebar meter is visible on desktop`) // phone: the sidebar is a closed drawer
    }
  })
}
// Site settings → Wallets is for site admins and stays in dollars.
async function renderedAdminDollars(studioEmail) {
  await openPages(ADMIN, async (page) => {
    await page.goto('/admin/settings?tab=wallets')
    await page.fill('input[placeholder^="Name, std_"]', studioEmail)
    await page.click('button:has-text("Find")')
    await page.waitForSelector('.found-row', { timeout: 20000 })
    check('browser, site admin: Site settings → Wallets lists the studio with its credits in dollars', [/\$\d+\.\d\d credits/.test(await page.innerText('.found-row'))], [true])
    await page.click('.found-row button:has-text("Open")')
    await page.waitForSelector('.figures', { timeout: 20000 })
    check('…and the opened wallet shows Credits in dollars', [/Credits: \$\d+\.\d\d/.test(await page.innerText('.figures'))], [true])
  }, SCREENS.slice(0, 1))
}

try {
  // ---------- 1. Unverified Free studio: no AI ----------
  const a = await owner('a', undefined, false)
  let w = await wallet(a.c)
  check('unverified Free studio: enforced, no dollars, blocked until the e-mail is confirmed', [w.enforced, w.plan, w.credits_usd, w.blocked, w.free.state, w.has_allowance], [true, 'free', null, 'trial_needs_email', 'needs_email', false])
  const [first] = await upload(a.c, [scene(1)])
  check('the upload still imports; extraction is refused with the e-mail message', [first.status, /Confirm your e-mail to turn on your free monthly AI/.test(first.extraction_error ?? '')], ['imported', true])
  let r = await reextract(a.c, first.document_id)
  check('re-extract: 402 AI_TRIAL_NEEDS_EMAIL', [r.status, r.data.statusMessage], [402, 'AI_TRIAL_NEEDS_EMAIL'])
  check('…and no provider request was made', (await requests()).requests.length, 0)
  check('the calendar suggestion was refused too, and waits (not used up)', [await calendarState(a), sql(`select count(*) n from model_calls where project_id = ?`, a.project.id)[0].n], ['waiting', 0])

  // A background extraction refused for the e-mail: the Library row is rendered from the studio's state now. Waiting for the e-mail
  // → "Waiting for e-mail confirmation." + a Confirm e-mail action; once the e-mail is confirmed (or the studio has paid) the stale
  // "Confirm your e-mail…" is gone: "AI didn't run. Press Try again." A row stored before error_code existed is derived from its message.
  const [bg] = await upload(a.c, [scene(91)], true)
  let bgRow
  for (let i = 0; i < 100; i++) {
    bgRow = ok(await a.c('/api/extractions'), 'extractions').find(x => x.document_id === bg.document_id)
    if (bgRow?.status === 'failed') break
    await new Promise(res => setTimeout(res, 200))
  }
  check('background refusal, e-mail not confirmed: waiting, with the Confirm e-mail action', [bgRow.status, bgRow.error_code, bgRow.error, bgRow.error_action], ['failed', 'AI_TRIAL_NEEDS_EMAIL', 'Waiting for e-mail confirmation.', 'verify'])
  check('…the stored text is still the wallet’s message', sql('select error_code, error from extractions where document_id = ?', bg.document_id).map(x => [x.error_code, /^Confirm your e-mail to turn on/.test(x.error)])[0], ['AI_TRIAL_NEEDS_EMAIL', true])
  db.prepare('update extractions set error_code = null where document_id = ?').run(bg.document_id)
  bgRow = ok(await a.c('/api/extractions'), 'extractions').find(x => x.document_id === bg.document_id)
  check('a row without a stored code is derived from its message', [bgRow.error_code, bgRow.error, bgRow.error_action], ['AI_TRIAL_NEEDS_EMAIL', 'Waiting for e-mail confirmation.', 'verify'])

  // ---------- 2. Verify → the monthly allowance → 37%, 85%, past $1 → refused; the anniversary moves → back ----------
  const verified = await verify(a)
  check('confirming says the free monthly AI is on', verified.free_ai, 'started')
  bgRow = ok(await a.c('/api/extractions'), 'extractions').find(x => x.document_id === bg.document_id)
  check('e-mail confirmed: the same row no longer says to confirm it', [bgRow.error, bgRow.error_action], ['AI didn’t run. Press Try again.', null])
  w = await wallet(a.c)
  const today = new Date().toISOString().slice(0, 10)
  check('confirmed: the allowance is on, 0% used, renews in a month, nothing on the ledger (no trial)', [w.free.state, w.has_allowance, w.allowance_used_pct, w.blocked, w.period.start.slice(0, 10), typeof w.renews_on, entries(a.studio.id).length], ['on', true, 0, null, today, 'string', 0])
  check('…audited wallet.free_allowance_on by the owner; no trial_grant', [sql(`select actor from audit_events where event_type = 'wallet.free_allowance_on' and target_id = ?`, a.studio.id).map(x => x.actor), sql(`select count(*) n from audit_events where event_type = 'wallet.trial_granted' and target_id = ?`, a.studio.id)[0].n], [[a.me.id], 0])
  noMoney('a Free owner’s wallet: no dollars, no tokens', w)
  // An editor in the same Free studio (its seat limit raised for the probe).
  await put('plan.free.seats', 2)
  const inv = ok(await a.c('/api/team/invites', { method: 'POST', body: { role: 'editor', days: 7 } }), 'invite an editor')
  const ed = client()
  const EDITOR_EMAIL = `editor-${run}@wallet-probe.test`
  ok(await ed('/api/auth/signup', { method: 'POST', body: { name: 'Wallet editor', email: EDITOR_EMAIL, password: PASSWORD } }), 'editor signup')
  ok(await ed(`/api/invites/${inv.token}/accept`, { method: 'POST' }), 'editor joins')
  // The calendar suggestion the wallet refused is asked once, after this first extraction the AI runs. Its reply uses no tokens,
  // so the ledger below is the extraction's alone. $0.37 of cost = 37% of the month.
  await queue([reply(170_000, 50_000), { fixture: 'chat-json-schema', content: JSON.stringify({ kind: 'days', quotes: [], start: null, months: [], start_day: null, start_month: null, start_year: null, era: null }), usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }])
  r = await reextract(a.c, first.document_id)
  check('a live extraction runs; then the waiting calendar suggestion is asked once', [r.status, await calendarState(a), (await requests()).requests.map(q => q.body.messages[0].content.startsWith(CALENDAR_PROMPT) ? 'calendar' : 'extract')], [200, 'none', ['extract', 'calendar']])
  const call = sql(`select id, cost_usd from model_calls where purpose = 'extract' and target_type = 'document' and studio_id = ? and usage_source = 'provider' order by rowid desc limit 1`, a.studio.id)[0]
  near(call.cost_usd, costOf(170_000, 50_000), 'model_calls: cost at the saved price ($0.37)')
  const spent = entries(a.studio.id).at(-1)
  check('ledger: one allowance_spend for that call, at cost (no margin on the allowance)', [spent.kind, spent.model_call_id, Math.round(spent.amount_usd * 1e6) / 1e6, Math.round(spent.cost_usd * 1e6) / 1e6], ['allowance_spend', call.id, -0.37, 0.37])
  w = await wallet(a.c)
  check('the wallet shows 37% used, matching the ledger', [w.allowance_used_pct, Math.round(allowanceUsed(a.studio.id, w.period.start) * 1000) / 10, w.blocked], [37, 37, null])
  const hist = w.history.find(h => h.kind === 'allowance_spend')
  check('history: a share of the month, no dollars', [hist.share_of, hist.share_pct, hist.amount_usd, hist.cost_usd], ['plan', 37, null, null])
  await rendered('owner', a.email, 37)
  await rendered('editor', EDITOR_EMAIL, 37)
  await queue([reply(200_000, 70_000)])
  ok(await reextract(a.c, first.document_id), 'second extraction')
  w = await wallet(a.c)
  check('$0.48 more: 85% used (the heads-up range), matching the ledger', [w.allowance_used_pct, Math.round(allowanceUsed(a.studio.id, w.period.start) * 1000) / 10, w.blocked], [85, 85, null])

  // The editor (joined above): the same percentage, no dollars, no history.
  const ew = await wallet(ed)
  check('the editor sees the same 85%, renewal day, no history', [ew.role, ew.plan, ew.allowance_used_pct, ew.renews_on, ew.history], ['editor', 'free', 85, w.renews_on, null])
  noMoney('a Free editor’s wallet: no dollars, no tokens', ew)
  await rendered('owner', a.email, 85)
  await rendered('editor', EDITOR_EMAIL, 85)

  // Past $1: the allowance pays the $0.15 left; the other $0.25, the one call's overdraw, is booked to the same period's allowance
  // (c164 review B1: never as negative credits, so no debt follows the studio into the next month or a paid plan).
  await queue([reply(200_000, 50_000)])
  ok(await reextract(a.c, first.document_id), 'third extraction')
  w = await wallet(a.c)
  check('past $1: 100% shown (the ledger’s 125%, capped), blocked', [w.allowance_used_pct, Math.min(100, Math.round(allowanceUsed(a.studio.id, w.period.start) * 1000) / 10), w.blocked], [100, 100, 'out_of_credit'])
  check('…the crossing call is one allowance_spend row ($1.25 used of $1), credits untouched at 0', [Math.round(allowanceUsed(a.studio.id, w.period.start) * 1e6) / 1e6, entries(a.studio.id).at(-1).kind, creditsDb(a.studio.id)], [1.25, 'allowance_spend', 0])
  await requests()
  r = await reextract(a.c, first.document_id)
  const renewsWords = new Date(`${w.renews_on}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })
  check('used up: 402 with the plain message, renews_on and an upgrade action; no provider request',
    [r.status, r.data.message, r.data.data?.renews_on, r.data.data?.action, (await requests()).requests.length],
    [402, `You’ve used this month’s AI. It renews on ${renewsWords}. Upgrade to keep using AI now. Everything else keeps working.`, w.renews_on, 'upgrade', 0])
  noMoney('…the 402 body carries no dollars or tokens', r.data)
  const er = await reextract(ed, first.document_id)
  check('…an editor is told to ask the owner', [er.status, er.data.message], [402, `You’ve used this month’s AI. It renews on ${renewsWords}. Ask your studio owner to upgrade. Everything else keeps working.`])
  noMoney('…the editor’s 402 body carries no dollars or tokens', er.data)
  await rendered('owner', a.email, 100)
  await rendered('editor', EDITOR_EMAIL, 100)
  for (const [who, c] of [['owner', a.c], ['editor', ed]]) {
    const me = ok(await c('/api/me'), 'me')
    noMoney(`/api/me (${who}): no dollars, no tokens`, me)
    const bill = ok(await c('/api/billing'), 'billing')
    check(`/api/billing (${who}): plan prices only, no AI amounts`, [usdFields({ ...bill, plans: bill.plans.map(({ monthly_usd: _m, ...p }) => p) }), JSON.stringify(bill).match(/included|trial_usd/)], [[], null])
    const pages = {}
    for (const path of ['/', '/settings/plan']) {
      const res = await c(path)
      pages[path] = typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
    }
    check(`Home (${who}): no dollar amount in the page`, pages['/'].match(/\$\s?\d[\d.,]*/g), null)
    check(`Plan (${who}): the only dollar amounts are the plans’ prices`, [...new Set(pages['/settings/plan'].match(/\$\s?\d[\d.,]*/g) ?? [])].filter(x => !['$0', '$14.99', '$49.99'].includes(x)), [])
  }
  const [second] = await upload(a.c, [scene(2)])
  const stats = await a.c('/api/stats')
  check('non-AI work goes on: an upload imports, the stats answer', [second.status, /You’ve used this month’s AI/.test(second.extraction_error ?? ''), stats.status], ['imported', true, 200])
  const ask = ok(await a.c('/api/qa', { method: 'POST', body: { question: `Where does Mara walk ${run}?` } }), 'ask')
  check('Ask still answers from sources (no canon here: unknown) without a model call', [ask.status, (await requests()).requests.length], ['unknown', 0])

  // Move the studio's anniversary to tomorrow's day of month (created_at in January, which has every day): the current period
  // now started on an earlier anniversary, so this month's ledger rows no longer count and the allowance is back.
  const tomorrow = new Date(Date.now() + 86_400_000)
  const day = String(tomorrow.getUTCDate()).padStart(2, '0')
  db.prepare('update studios set created_at = ? where id = ?').run(`2026-01-${day}T10:00:00.000Z`, a.studio.id)
  w = await wallet(a.c)
  check('anniversary moved: a new period, 0% used, renews tomorrow', [w.period.start.slice(0, 10) !== today, w.allowance_used_pct, w.renews_on, allowanceUsed(a.studio.id, w.period.start)], [true, 0, tomorrow.toISOString().slice(0, 10), 0])
  check('…no debt carried: credits 0, not blocked', [w.blocked, w.has_allowance, creditsDb(a.studio.id)], [null, true, 0])
  await queue([reply(100_000, 25_000)])
  r = await reextract(a.c, first.document_id)
  w = await wallet(a.c)
  check('AI runs again: $0.20 = 20%, matching the ledger', [r.status, w.allowance_used_pct, Math.round(allowanceUsed(a.studio.id, w.period.start) * 1000) / 10], [200, 20, 20])

  // The review's sequence (B1), three periods in a row: a $0.96 call (96%, still running), a $0.44 call that crosses the line
  // (100%, $1.40 booked to the period, credits 0), then refused. If any overdraw were carried, the next period's $0.96 call
  // would leave it blocked; each reads 96% and runs on.
  for (const ahead of [2, 3, 4]) {
    const d = new Date(Date.now() + ahead * 86_400_000)
    db.prepare('update studios set created_at = ? where id = ?').run(`2026-01-${String(d.getUTCDate()).padStart(2, '0')}T10:00:00.000Z`, a.studio.id)
    w = await wallet(a.c)
    const start = w.period.start
    check(`period ${start.slice(0, 10)}: starts at 0%, nothing owed`, [w.allowance_used_pct, w.blocked, allowanceUsed(a.studio.id, start), creditsDb(a.studio.id)], [0, null, 0, 0])
    await queue([reply(500_000, 115_000)])
    ok(await reextract(a.c, first.document_id), 'a $0.96 call')
    w = await wallet(a.c)
    check(`period ${start.slice(0, 10)}: $0.96 = 96%, not blocked`, [w.allowance_used_pct, w.blocked], [96, null])
    await queue([reply(100_000, 85_000)])
    ok(await reextract(a.c, first.document_id), 'a $0.44 call')
    w = await wallet(a.c)
    check(`period ${start.slice(0, 10)}: crossed: 100% shown, $1.40 on the ledger for this period, credits 0, blocked`,
      [w.allowance_used_pct, Math.round(allowanceUsed(a.studio.id, start) * 1e6) / 1e6, creditsDb(a.studio.id), w.blocked], [100, 1.4, 0, 'out_of_credit'])
    await requests()
    r = await reextract(a.c, first.document_id)
    check(`period ${start.slice(0, 10)}: then 402 with renews_on, no provider request`, [r.status, r.data.data?.renews_on, (await requests()).requests.length], [402, w.renews_on, 0])
  }

  // ---------- 3. The same mailbox: no second studio ----------
  const tagged = a.email.replace('@', '+again@')
  const b = await owner('b', tagged)
  check('a +tag variant of a used address: not turned on', (await verify(b)).free_ai, 'used_elsewhere')
  w = await wallet(b.c)
  check('…no allowance, refused', [w.credits_usd, w.free.state, w.has_allowance, w.blocked], [null, 'used_elsewhere', false, 'out_of_credit'])
  ok(await a.c('/api/account/profile', { method: 'PATCH', body: { name: 'Wallet a', email: `a-moved-${run}@wallet-probe.test` } }), 'a moves to another address')
  const c2 = await owner('c', a.email)
  await verify(c2)
  check('a new account on the first address (now free): its mailbox already funds studio a', [(await wallet(c2.c)).free.state, (await wallet(c2.c)).has_allowance], ['used_elsewhere', false])

  // ---------- 3b. One account funds one studio (c164 review B2) ----------
  // The same person changes the e-mail in Profile, confirms it and opens another studio, twice: no second allowance. (Separate
  // accounts with separate mailboxes each fund a studio: the known gap.)
  const loop = await owner('loop')
  check('loop: the first studio’s allowance starts', (await verify(loop)).free_ai, 'started')
  for (const i of [2, 3]) {
    const email = `loop-${run}-alias${i}@wallet-probe.test`
    check(`loop: e-mail changed in Profile (${i}), a confirmation mail sent`, ok(await loop.c('/api/account/profile', { method: 'PATCH', body: { name: 'Wallet loop', email } }), 'change e-mail').mail, 'sent')
    const st = ok(await loop.c('/api/studios', { method: 'POST', body: { name: `Wallet loop ${i}` } }), 'loop studio')
    ok(await loop.c('/api/projects', { method: 'POST', body: { auto_extract: true, name: `Wallet loop ${i}`, studio_id: st.id } }), 'loop project')
    const v = await verify({ email })
    const lw = await wallet(loop.c)
    check(`loop: studio ${i} under the new address gets no second allowance`, [v.free_ai, lw.free.state, lw.has_allowance, lw.blocked], ['already', 'used_elsewhere', false, 'out_of_credit'])
  }
  check('loop: one claim for the account, the first studio’s', sql('select studio_id from trial_claims where user_id = ?', loop.me.id).map(x => x.studio_id), [loop.studio.id])

  // ---------- 3c. An unconfirmed owner reads "confirm your e-mail", also beside a co-owner who funds another studio (c165) ----------
  // Studio X is owned by `co` (e-mail not confirmed) and by `loop`, who is confirmed and already funds its own first studio:
  // before c165 X read "one studio per person" (used_elsewhere); an owner who hasn't confirmed turns it on or finds it spoken for.
  const co = await owner('co')
  const coInvite = ok(await co.c('/api/team/invites', { method: 'POST', body: { role: 'owner', days: 7 } }), 'invite a co-owner')
  ok(await loop.c(`/api/invites/${coInvite.token}/accept`, { method: 'POST' }), 'the confirmed co-owner joins')
  w = await wallet(co.c)
  check('co-owned studio: the unconfirmed owner’s wallet is needs_email, not used_elsewhere', [w.free.state, w.blocked, w.email_verified], ['needs_email', 'trial_needs_email', false])
  const loopView = await wallet(loop.c)
  check('…the confirmed co-owner sees the same state', [loopView.free.state, loopView.blocked, loopView.email_verified, loopView.role], ['needs_email', 'trial_needs_email', true, 'owner'])
  const [coUp] = await upload(co.c, [scene(70)])
  check('the unconfirmed owner’s AI is refused with “Confirm your e-mail”, never “one studio per person”', [/^Confirm your e-mail to turn on your free monthly AI/.test(coUp.extraction_error ?? ''), /one studio per person/.test(coUp.extraction_error ?? '')], [true, false])
  const [loopUp] = await upload(loop.c, [scene(71)])
  check('the confirmed co-owner is told the other owner needs to, never “one studio per person”', [/^Your studio owner needs to confirm their e-mail/.test(loopUp.extraction_error ?? ''), /one studio per person|Upgrade/.test(loopUp.extraction_error ?? '')], [true, false])
  await openPages(co.email, async (page, screen) => {
    await readPage(page, '/', null)
    await page.waitForSelector('.email-banner', { timeout: 20000 })
    const seen = await readText(page)
    check(`browser ${screen.name}, unconfirmed owner: Home asks to confirm the e-mail, never “one studio per person”`, [seen.text.includes('Confirm your e-mail to turn on your free monthly AI'), /one studio per person/.test(seen.text), seen.meter == null || seen.meter.includes('AI: confirm your e-mail')], [true, false, true])
  })

  // ---------- 4. Top-up webhook ----------
  const d = await owner('d')
  const unix = () => Math.floor(Date.now() / 1000)
  const sign = (payload) => {
    const body = JSON.stringify(payload), t = unix()
    return { body, header: `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}` }
  }
  const deliver = async (payload) => {
    const { body, header } = sign(payload)
    const res = await fetch(`${base}/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body })
    return { status: res.status, data: await res.json().catch(() => null) }
  }
  const sessionId = `cs_test_${randomBytes(8).toString('hex')}`
  const session = (cents, meta = cents) => ({ id: sessionId, object: 'checkout.session', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_subtotal: cents, amount_total: cents,
    customer: `cus_${randomBytes(6).toString('hex')}`, client_reference_id: d.studio.id, metadata: { app: 'canontracker', ns: NS, studio_id: d.studio.id, kind: 'topup', credit_cents: String(meta), user_id: d.me.id } })
  const evt = (type, object, id = `evt_${randomBytes(8).toString('hex')}`) => ({ id, object: 'event', type, created: unix(), livemode: false, data: { object } })
  const mismatch = await deliver(evt('checkout.session.completed', { ...session(100_000, 1000), id: `${sessionId}y` }))
  check('a top-up whose amount doesn’t match its metadata isn’t credited', [mismatch.status, mismatch.data.result], [200, 'top-up amount does not match its metadata: not credited'])
  const paid = evt('checkout.session.completed', session(1000))
  const got = await deliver(paid)
  const again = await deliver(paid)
  const async2 = await deliver(evt('checkout.session.async_payment_succeeded', session(1000)))
  check('signed top-up: credited once; repeat delivery and a second event for the session ignored',
    [got.data.result, again.data.duplicate, async2.data.result], ['top-up $10.00 credited', true, 'top-up already credited'])
  near(creditsDb(d.studio.id), 10, 'balance: $10 of credits (D is unverified: no allowance)')
  check('…a Free studio’s wallet shows no dollars, even for bought credits: 100% of extra usage', [(await wallet(d.c)).credits_usd, (await wallet(d.c)).has_credits, 'min_topup_usd' in (await wallet(d.c)), (await wallet(d.c)).credits_left_pct], [null, true, false, 100])
  check('audited billing.topup_credited (actor stripe)', sql(`select actor from audit_events where event_type = 'billing.topup_credited' and target_id = ?`, d.studio.id).map(r => r.actor), ['stripe'])
  for (const body of [{ amount_usd: 5 }, { amount_usd: 50 }]) {
    const retired = await d.c('/api/billing/topup', { method: 'POST', body })
    check(`buying extra usage ($${body.amount_usd}) is retired: 410 TOPUP_RETIRED, the way on named without an amount`, [retired.status, retired.data.statusMessage, /Plan tab/.test(retired.data.message), /\$\s?\d/.test(retired.data.message)], [410, 'TOPUP_RETIRED', true, false])
  }
  check('…a retired top-up opens nothing and credits nothing', [creditsDb(d.studio.id), sql(`select count(*) n from audit_events where event_type = 'billing.checkout_started' and target_id = ?`, d.studio.id)[0].n], [10, 0])

  // ---------- 5. Individual plan: allowance first, then credits ----------
  await put('plan.individual.included_usd', 0.5)
  const start = new Date(Date.now() - 86_400_000).toISOString(), end = new Date(Date.now() + 29 * 86_400_000).toISOString()
  db.prepare(`insert into subscriptions (id, studio_id, customer_id, plan, status, price_id, current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at)
    values (?, ?, ?, 'individual', 'active', null, ?, ?, 0, ?, ?)`).run(`sub_probe_${run}`, d.studio.id, `cus_probe_${run}`, start, end, start, start)
  w = await wallet(d.c)
  check('Individual: allowance on, nothing used, no included dollars shown', [w.plan, w.has_allowance, w.allowance_used_pct, w.included_usd, w.allowance_used_usd, w.period.start], ['individual', true, 0, null, null, start])
  const as = ok(await admin('/api/studios', { method: 'POST', body: { name: 'Admin studio' } }), 'admin studio')
  ok(await admin('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Admin story', studio_id: as.id } }), 'admin project')
  const aw = ok(await admin('/api/billing/wallet'), 'site admin wallet')
  check('a site admin’s own wallet still carries dollar fields', [typeof aw.margin_pct, aw.trial.amount_usd], ['number', 1])
  const [dd] = await upload(d.c, [scene(3)])
  await requests()
  await queue([reply(200_000, 50_000)])
  ok(await reextract(d.c, dd.document_id), 'individual: first call')
  w = await wallet(d.c)
  near(w.allowance_used_pct, 80, 'first $0.40 = 80% of the $0.50 limit')
  check('credits untouched: extra usage still 100%, and the Individual owner reads no dollar balance', [w.credits_left_pct, w.credits_usd], [100, null])
  await queue([reply(200_000, 50_000)])
  ok(await reextract(d.c, dd.document_id), 'individual: second call')
  w = await wallet(d.c)
  near(w.allowance_used_pct, 100, 'the allowance is used up ($0.10 more)')
  near(creditsDb(d.studio.id), 10 - credits(0.3), 'the other $0.30 from credits at × 1.25 (the ledger)')
  check('…extra usage reads 96% (9.625 of 10, rounded down), the same as the ledger', [w.credits_left_pct, Math.floor(creditsDb(d.studio.id) * 10 + 1e-9), w.credits_usd], [96, 96, null])
  check('ledger kinds', entries(d.studio.id).filter(e => e.kind.endsWith('_spend')).map(e => e.kind), ['allowance_spend', 'allowance_spend', 'credit_spend'])

  // ---------- 5b. Extra usage at ~60%: an Individual owner, its editor, a site admin (c165) ----------
  // One more call: $2.90 of cost = $3.625 of credits, so $4 of the $10 is spent (the plan's allowance is used up).
  await queue([reply(700_000, 550_000)])
  ok(await reextract(d.c, dd.document_id), 'individual: a $2.90 call from extra usage')
  w = await wallet(d.c)
  near(creditsDb(d.studio.id), 6, 'the ledger: $6 of the $10 credits left')
  check('the Individual owner reads 60% of extra usage left, no dollar balance', [w.credits_left_pct, w.credits_usd, w.blocked], [60, null, null])
  const strayUsd = x => usdFields(x).filter(f => !/^history\.\d+\.amount_usd=/.test(f))
  check('…the only dollar fields are the purchases’ receipts', [strayUsd(w), w.history.filter(h => h.amount_usd != null).map(h => h.kind), MONEY_OR_TOKENS.test(JSON.stringify(w))], [[], ['topup'], false])
  check('…history: spends from extra usage are a share, the purchase keeps its price', [w.history.filter(h => h.kind === 'credit_spend').map(h => [h.share_of, h.amount_usd, h.cost_usd]).every(([of, a, c]) => of === 'extra' && a == null && c == null), w.history.find(h => h.kind === 'credit_spend').share_pct, w.history.find(h => h.kind === 'topup').amount_usd], [true, 40, 10])
  await put('plan.individual.seats', 2)
  const dInvite = ok(await d.c('/api/team/invites', { method: 'POST', body: { role: 'editor', days: 7 } }), 'invite an editor to d')
  const dEd = client()
  const D_EDITOR = `editor-d-${run}@wallet-probe.test`
  ok(await dEd('/api/auth/signup', { method: 'POST', body: { name: 'Wallet d editor', email: D_EDITOR, password: PASSWORD } }), 'd editor signup')
  ok(await dEd(`/api/invites/${dInvite.token}/accept`, { method: 'POST' }), 'd editor joins')
  const dew = await wallet(dEd)
  check('an editor of that studio reads the same 60%, no dollars, no history', [dew.role, dew.credits_left_pct, dew.credits_usd, dew.history, strayUsd(dew)], ['editor', 60, null, null, []])
  const adminSees = ok(await admin('/api/admin/wallets?studio=' + d.studio.id), 'admin view of d')
  near(adminSees.studio.wallet.credits_usd, 6, 'a site admin still reads the dollars ($6.00)')
  await renderedExtra('individual owner', d.email, 60, { receipt: true })
  await renderedExtra('individual editor', D_EDITOR, 60)
  await renderedAdminDollars(d.email)

  // ---------- 6. Unpriced model ----------
  ok(await admin('/api/admin/settings/reset', { method: 'POST', body: { key: `price.${TEXT}` } }), 'clear the price')
  await requests()
  r = await reextract(d.c, dd.document_id)
  // A member (not a site admin) reads one plain line: no model id, no Site settings, no setting names. The code and the status stay.
  // (The site admin's detail is checked offline in wallet-check.ts: this studio's owner is not a site admin.)
  check('no price: 503 MODEL_UNPRICED, one plain line for a member (no model, no Site settings), no provider request',
    [r.status, r.data.statusMessage, r.data.data?.code, r.data.message, JSON.stringify(r.data).includes(TEXT), /Site settings|NUXT_|\bprice\b/i.test(JSON.stringify(r.data)), (await requests()).requests.length],
    [503, 'MODEL_UNPRICED', 'MODEL_UNPRICED', 'AI isn’t available right now. It should be back shortly.', false, false, 0])
  await put(`price.${TEXT}`, { input_per_m: IN, output_per_m: OUT, per_image: null, per_audio_min: null })

  // ---------- 7. Three background extractions on a balance below one call ----------
  const e = await owner('e')
  await verify(e)
  w = await wallet(e.c)
  check('e: the monthly allowance is on', [w.free.state, w.allowance_used_pct], ['on', 0])
  // 99 cents of this month's allowance already used (a ledger row for its period): one cent left, below any call's reservation.
  db.prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, cost_usd, period_start, note, created_at) values (?, ?, 'allowance_spend', -0.99, 0.99, ?, 'probe: 99% used', ?)`)
    .run(`wal_probe_${run}`, e.studio.id, w.period.start, new Date().toISOString())
  check('…99% used', (await wallet(e.c)).allowance_used_pct, 99)
  await requests()
  // One reply only: a second provider request would get the fake's 500 and fail for another reason than the balance.
  await queue([reply(3_000, 2_000)])
  const queued = await upload(e.c, [scene(4), scene(5), scene(6)], true)
  check('three uploads queued for background extraction', queued.map(q => q.extraction?.status), ['queued', 'queued', 'queued'])
  const ids = queued.map(q => q.document_id)
  let runs
  for (let i = 0; i < 100; i++) {
    runs = ok(await e.c('/api/extractions'), 'extractions').filter(x => ids.includes(x.document_id))
    if (runs.length === 3 && runs.every(x => ['done', 'failed'].includes(x.status))) break
    await new Promise(res => setTimeout(res, 200))
  }
  const sent = (await requests()).requests.length
  check('one provider request; the other two refused for the balance', [sent, runs.filter(x => x.status === 'done').length, // While the first runs, its reservation is what blocks the others ("busy"); once it has settled, the month is used up.
    runs.filter(x => x.status === 'failed' && /You’ve used this month’s AI|AI is busy with another job/.test(x.error ?? '')).length], [1, 1, 2])
  w = await wallet(e.c)
  const one = costOf(3_000, 2_000)
  near(sql(`select coalesce(sum(cost_usd), 0) n from wallet_entries where studio_id = ? and kind in ('allowance_spend', 'credit_spend')`, e.studio.id)[0].n, 0.99 + one, 'spent = 99 cents + that one call')
  check('…booked to the month’s allowance, overdrawn by at most that one call, credits untouched', [allowanceUsed(e.studio.id, w.period.start) <= 1 + one + 1e-9, creditsDb(e.studio.id)], [true, 0])
  check('nothing still reserved: blocked for the month, not “busy”', [w.blocked, w.allowance_used_pct], ['out_of_credit', 100])

  // ---------- 8. Guest cap ----------
  const g = client()
  ok(await g('/api/auth/guest', { method: 'POST' }), 'guest')
  const gw = await wallet(g)
  check('guest: no wallet, the demo cap as a share', [gw.guest, gw.used_pct, gw.cap_usd, gw.blocked], [true, 0, undefined, null])
  const gid = ok(await g('/api/documents'), 'guest documents')[0].id
  await requests()
  await queue([reply(200_000, 50_000)])
  r = await reextract(g, gid)
  check('a guest’s first live call runs', [r.status, (await requests()).requests.length], [200, 1])
  r = await reextract(g, gid)
  check('past the cap: 402 GUEST_AI_LIMIT, sign up', [r.status, r.data.statusMessage, r.data.data?.action, (await requests()).requests.length], [402, 'GUEST_AI_LIMIT', 'sign_up', 0])
  check('guests have no ledger', sql(`select count(*) n from wallet_entries e join memberships m on m.studio_id = e.studio_id join users u on u.id = m.user_id where u.guest = 1`)[0].n, 0)

  // ---------- 9. Admin adjustments ----------
  ok(await admin('/api/admin/wallets/adjust', { method: 'POST', body: { studio_id: e.studio.id, amount_usd: 0.25, note: 'probe: goodwill' } }), 'adjust')
  const adj = sql(`select kind, amount_usd, note, actor_email from wallet_entries where studio_id = ? and kind = 'admin_adjust'`, e.studio.id)
  check('the adjustment is in the ledger with who and why', adj.map(x => [x.amount_usd, x.note, x.actor_email]), [[0.25, 'probe: goodwill', ADMIN]])
  check('…and audited in the studio', sql(`select count(*) n from audit_events where event_type = 'wallet.adjusted' and target_id = ?`, e.studio.id)[0].n, 1)
  const view2 = ok(await admin(`/api/admin/wallets?studio=${e.studio.id}`), 'admin wallet view')
  check('admin view: the studio’s ledger and the recent adjustment', [view2.studio.id, view2.adjustments.some(x => x.studio_id === e.studio.id)], [e.studio.id, true])
  check('owners can’t adjust (404)', [(await e.c('/api/admin/wallets/adjust', { method: 'POST', body: { studio_id: e.studio.id, amount_usd: 100, note: 'free money' } })).status, (await e.c('/api/admin/wallets')).status], [404, 404])
  const eh = (await wallet(e.c)).history
  check('the owner’s ledger shows the adjustment and the month’s use, without dollars', [[...new Set(eh.map(h => h.kind))].sort().filter(k => k !== 'credit_spend'), eh.every(h => h.amount_usd == null && h.cost_usd == null)], [['admin_adjust', 'allowance_spend'], true])
  check('credits from the adjustment pay after the month’s allowance: not blocked', (await wallet(e.c)).blocked, null)
  // c165: a Free owner with credits, after the month's allowance. $0.25 of admin credit, then a $0.08 call (allowance used up,
  // so $0.10 of credits): 60% left.
  await queue([reply(20_000, 15_000)])
  ok(await reextract(e.c, ids[0]), 'free with credits: a $0.08 call')
  w = await wallet(e.c)
  near(creditsDb(e.studio.id), 0.15, 'the ledger: $0.15 of the $0.25 left')
  check('a Free owner with credits: 60% of extra usage left, no dollar field, month at 100%', [w.credits_left_pct, w.allowance_used_pct, usdFields(w), MONEY_OR_TOKENS.test(JSON.stringify(w))], [60, 100, [], false])
  await renderedExtra('free owner with credits', e.email, 60)
  await renderedAdminDollars(e.email)

  // ---------- 9b. A site admin's own studio: the Plan history keeps signed dollars on every row (c165 review) ----------
  // A customer reads shares there; a site admin is not a customer. A real call spends credits, then a removal: neither may read
  // "Added" or come out blank, and the sign is the ledger's.
  const adminStudio = ok(await admin('/api/studios', { method: 'POST', body: { name: 'Wallet site admin' } }), 'site admin studio')
  const adminProject = ok(await admin('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Wallet site admin', studio_id: adminStudio.id } }), 'site admin project')
  ok(await admin(`/api/projects/${adminProject.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } }), 'site admin keeps story days')
  ok(await admin('/api/admin/wallets/adjust', { method: 'POST', body: { studio_id: adminStudio.id, amount_usd: 5, note: 'probe: admin credit' } }), 'admin credit')
  await queue([reply(80_000, 100_000)]) // $0.48 of cost = $0.60 of credits
  const [adminUp] = await upload(admin, [scene(90)])
  check('the site admin’s studio spent credits on a real call', [adminUp.status, adminUp.extraction_error ?? null, entries(adminStudio.id).filter(x => x.kind === 'credit_spend').length], ['imported', null, 1])
  ok(await admin('/api/admin/wallets/adjust', { method: 'POST', body: { studio_id: adminStudio.id, amount_usd: -1, note: 'probe: removal' } }), 'admin removal')
  const adminHist = (await wallet(admin)).history
  check('the site admin’s history over the API: signed dollars on every row, no shares', [adminHist.every(h => h.amount_usd != null && h.share_pct == null), adminHist.filter(h => h.kind === 'admin_adjust').map(h => h.amount_usd).sort((a, b) => a - b)], [true, [-1, 5]])
  await openPages(ADMIN, async (page, screen) => {
    await readPage(page, '/settings/plan', '.ledger')
    const rows = await page.evaluate(() => [...document.querySelectorAll('.ledger tbody tr')].map(tr => [...tr.children].map(td => td.textContent?.replace(/\s+/g, ' ').trim())))
    const by = (re) => rows.find(r => re.test(r[1]))?.[2]
    const where = `browser ${screen.name}, site admin, Plan history`
    check(`${where}: the credit, the spend and the removal each show their signed dollars`, [by(/Adjustment by CanonTracker: probe: admin credit/), by(/from extra usage/), by(/Adjustment by CanonTracker: probe: removal/)], ['+$5.00', '-$0.60', '-$1.00'])
    check(`${where}: no row reads “Added” for a removal or comes out blank`, [rows.some(r => /probe: removal/.test(r[1]) && r[2] === 'Added'), rows.filter(r => !r[2]).length], [false, 0])
  }, SCREENS)

  // ---------- 10. Wording B: plan.free.included_usd 0 (c165) ----------
  await put('plan.free.included_usd', 0)
  const off = await owner('off')
  await verify(off)
  w = await wallet(off.c)
  check('Free allowance 0: the wallet says off', [w.free.state, w.has_allowance, w.blocked], ['off', false, 'out_of_credit'])
  const [offUp] = await upload(off.c, [scene(80)])
  check('…AI is refused with “AI isn’t included in the Free plan right now”, never “one studio per person”', [/^AI isn’t included in the Free plan right now\./.test(offUp.extraction_error ?? ''), /one studio per person/.test(offUp.extraction_error ?? '')], [true, false])
  await openPages(off.email, async (page, screen) => {
    for (const path of ['/', '/settings/plan']) {
      await readPage(page, path, '.free-ai')
      const seen = await readText(page)
      check(`browser ${screen.name}, Free allowance 0, ${path}: “AI isn’t included in the Free plan right now”, never “one studio per person”`, [seen.text.includes('AI isn’t included in the Free plan right now'), /one studio per person/.test(seen.text), seen.meter == null || seen.meter.includes('AI isn’t included in the Free plan right now')], [true, false, true])
    }
  })
  await admin('/api/admin/settings/reset', { method: 'POST', body: { key: 'plan.free.included_usd' } })

  // ---------- 11. Individual at 100%: the only way on is Upgrade (c166: no credit purchase) ----------
  // The Individual allowance is $0.50 here (section 5); the studio has no credits, so 100% of it blocks AI.
  const ind = await owner('ind')
  await verify(ind)
  const indStart = new Date(Date.now() - 86_400_000).toISOString(), indEnd = new Date(Date.now() + 29 * 86_400_000).toISOString()
  db.prepare(`insert into subscriptions (id, studio_id, customer_id, plan, status, price_id, current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at)
    values (?, ?, ?, 'individual', 'active', null, ?, ?, 0, ?, ?)`).run(`sub_ind_${run}`, ind.studio.id, `cus_ind_${run}`, indStart, indEnd, indStart, indStart)
  const usedUp = (studioId, periodStart, usd) => db.prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, cost_usd, period_start, note, created_at) values (?, ?, 'allowance_spend', ?, ?, ?, 'probe: used up', ?)`)
    .run(`wal_up_${randomBytes(6).toString('hex')}`, studioId, -usd, usd, periodStart, new Date().toISOString())
  usedUp(ind.studio.id, indStart, 0.5)
  w = await wallet(ind.c)
  check('Individual at 100%, no credits: blocked, no credit purchase offered in the wallet', [w.plan, w.allowance_used_pct, w.blocked, w.has_credits, 'min_topup_usd' in w, w.addon_offered, w.multiplier], ['individual', 100, 'out_of_credit', false, false, false, 1])
  const [indUp] = await upload(ind.c, [scene(60)])
  check('…the upload imports, extraction refused with Upgrade', [indUp.status, /Upgrade to Team for more AI\./.test(indUp.extraction_error ?? ''), BUY_MORE.test(indUp.extraction_error ?? '')], ['imported', true, false])
  r = await reextract(ind.c, indUp.document_id)
  check('…re-extract: 402 OUT_OF_CREDIT, action upgrade, no amount', [r.status, r.data.statusMessage, r.data.data?.action, /Buy extra usage|top.?up|\$\s?\d/i.test(r.data.message)], [402, 'OUT_OF_CREDIT', 'upgrade', false])
  await openPages(ind.email, async (page, screen) => {
    for (const [name, path, selector] of [['plan', '/settings/plan', '#credits'], ['library', '/library', '.ai-blocked']]) {
      await readPage(page, path, selector)
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `individual-100-${name}-${screen.name}.png`), fullPage: true })
      const seen = await page.evaluate(() => ({
        buttons: [...document.querySelectorAll('main .btn')].filter(e => e.checkVisibility({ visibilityProperty: true })).map(e => e.textContent?.replace(/\s+/g, ' ').trim()),
        text: document.querySelector('main')?.innerText.replace(/\s+/g, ' ') ?? '',
        meter: (() => { const m = document.querySelector('.ai-meter'); return m && m.checkVisibility({ visibilityProperty: true }) ? m.innerText.replace(/\s+/g, ' ') : null })(),
      }))
      const where = `browser ${screen.name}, Individual owner at 100%, ${name}`
      check(`${where}: Upgrade is offered, nothing to buy beside the plan`, [seen.buttons.includes('Upgrade'), seen.buttons.filter(b => BUY_MORE.test(b ?? '')), BUY_MORE.test(seen.text)], [true, [], false])
      if (name === 'plan') check(`${where}: “Upgrade to Team for more AI.”`, [seen.text.includes('Upgrade to Team for more AI.')], [true])
      if (seen.meter != null) check(`${where}: the sidebar meter says to upgrade`, [seen.meter.includes('Upgrade to keep using AI')], [true])
      else assert.ok(screen.isMobile, `${where}: the sidebar meter is visible on desktop`)
    }
  })

  // ---------- 11b. Team: the 2x / 5x add-on is offered only where a site admin priced it ----------
  const tm = await owner('team')
  const tmStart = new Date(Date.now() - 86_400_000).toISOString(), tmEnd = new Date(Date.now() + 29 * 86_400_000).toISOString()
  db.prepare(`insert into subscriptions (id, studio_id, customer_id, plan, status, price_id, current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at)
    values (?, ?, ?, 'team', 'active', null, ?, ?, 0, ?, ?)`).run(`sub_team_${run}`, tm.studio.id, `cus_team_${run}`, tmStart, tmEnd, tmStart, tmStart)
  const offer = async () => {
    const bill = ok(await tm.c('/api/billing'), 'team billing')
    const pub = ok(await client()('/api/public/plans'), 'public plans')
    return { prices: bill.addon_prices.map(x => [x.level, x.monthly_usd]), available: bill.addon_available, addon: bill.addon, public: pub.team_addons.map(x => x.level), offered: (await wallet(tm.c)).addon_offered }
  }
  check('Team, no add-on priced: none offered (billing, public plans, wallet)', await offer(), { prices: [], available: false, addon: { current: null, limit: 1, period_end: tmEnd }, public: [], offered: false })
  const teamPlan = async (label, expected) => openPages(tm.email, async (page, screen) => {
    await readPage(page, '/settings/plan', '#credits')
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `team-${label.replaceAll(' ', '-')}-plan-${screen.name}.png`), fullPage: true })
    const seen = await page.evaluate((monthly) => {
      const norm = t => (t ?? '').replace(/\s+/g, ' ').trim()
      const panel = document.querySelector('#extra-ai')
      const out = {
        panel: !!panel && panel.checkVisibility({ visibilityProperty: true }),
        names: [...document.querySelectorAll('#extra-ai .addon-name')].map(e => norm(e.textContent)),
        prices: [...document.querySelectorAll('#extra-ai .addon-price')].map(e => norm(e.textContent)),
        buttons: [...document.querySelectorAll('main .btn')].filter(e => e.checkVisibility({ visibilityProperty: true })).map(e => norm(e.textContent)),
      }
      for (const e of document.querySelectorAll('.price, .addon-price')) e.remove()
      out.text = norm(document.querySelector('main')?.innerText).replace(new RegExp(monthly, 'g'), '')
      return out
    }, PLAN_MONTHLY.source)
    const where = `browser ${screen.name}, Team owner, ${label}`
    check(`${where}: ${expected.names.length ? `the Extra AI panel offers ${expected.names.join(' and ')}` : 'no Extra AI panel'}`, [seen.panel, seen.names, seen.prices, seen.buttons.filter(b => /^Add [25]x limit$/.test(b ?? ''))], [expected.names.length > 0, expected.names, expected.prices, expected.names.map(n => `Add ${n}`)])
    check(`${where}: no other “$” on the page than the plan cards and the add-on’s price`, [seen.text.match(VISIBLE_MONEY)?.[0] ?? null], [null])
    if (expected.out) check(`${where}: at 100% ${expected.out}`, [seen.text.includes(expected.out), seen.buttons.includes('Upgrade')], [true, false])
  })
  await teamPlan('none priced', { names: [], prices: [] })
  await put('plan.team.addon_2x_usd', 9.99)
  await put('plan.team.addon_5x_usd', 19.99)
  check('Team, both priced: 2x and 5x offered', await offer(), { prices: [[2, 9.99], [5, 19.99]], available: true, addon: { current: null, limit: 1, period_end: tmEnd }, public: [2, 5], offered: true })
  await teamPlan('both priced', { names: ['2x limit', '5x limit'], prices: ['$9.99 / month', '$19.99 / month'] })
  await put('plan.team.addon_5x_usd', null) // emptied: not offered
  check('Team, 5x emptied: only 2x offered', [(await offer()).prices, (await offer()).public, view.plans.some(p => p.key === 'credits.min_topup_usd')], [[[2, 9.99]], [2], false])
  await teamPlan('only 2x priced', { names: ['2x limit'], prices: ['$9.99 / month'] })
  // At 100% with a 2x priced: the owner is told to raise the limit (402 raise_limit; Plan and Library); an editor to ask the owner.
  usedUp(tm.studio.id, tmStart, 1000)
  const [tmUp] = await upload(tm.c, [scene(61)])
  r = await reextract(tm.c, tmUp.document_id)
  check('Team at 100%, a 2x priced: 402 raise_limit, no amount, never “buy extra usage”', [r.status, r.data.data?.action, /You can raise the limit with extra AI on the Plan tab\./.test(r.data.message), /Buy extra usage|top.?up|\$\s?\d/i.test(r.data.message)], [402, 'raise_limit', true, false])
  await teamPlan('at 100% with a 2x priced', { names: ['2x limit'], prices: ['$9.99 / month'], out: 'Raise it under Extra AI.' })
  await openPages(tm.email, async (page, screen) => {
    await readPage(page, '/library', '.ai-blocked')
    const buttons = await page.evaluate(() => [...document.querySelectorAll('.ai-blocked .btn')].map(e => e.textContent?.trim()))
    check(`browser ${screen.name}, Team owner at 100%, library: the notice offers Raise limit, not Upgrade`, buttons, ['Raise limit'])
  })
  await put('plan.team.addon_2x_usd', null)
  check('Team, none priced again: nothing offered', [(await offer()).prices, (await offer()).available, (await offer()).offered], [[], false, false])
  r = await reextract(tm.c, tmUp.document_id)
  check('Team at 100%, nothing priced: 402 wait (the reset day), no raise, no upgrade', [r.status, r.data.data?.action, /raise|upgrade|Buy extra usage/i.test(r.data.message)], [402, 'wait', false])
  await teamPlan('at 100% with nothing priced', { names: [], prices: [] })

  // ---------- 11c. A site admin's removal with nothing to measure it against reads "Removed" (c166) ----------
  ok(await admin('/api/admin/wallets/adjust', { method: 'POST', body: { studio_id: ind.studio.id, amount_usd: -0.5, note: 'probe: clawback' } }), 'admin removal')
  const removal = (await wallet(ind.c)).history.find(h => h.kind === 'admin_adjust')
  check('the owner’s history: the removal has no amount and no share, direction out', [removal.amount_usd, removal.share_pct, removal.direction], [null, null, 'out'])
  await openPages(ind.email, async (page, screen) => {
    await readPage(page, '/settings/plan', '.ledger')
    const row = await page.evaluate(() => [...document.querySelectorAll('.ledger tbody tr')].map(tr => [...tr.children].map(td => td.textContent?.replace(/\s+/g, ' ').trim())).find(r => /probe: clawback/.test(r[1] ?? '')))
    check(`browser ${screen.name}, Individual owner, Plan history: the removal reads “Removed”`, row?.[2], 'Removed')
  })
  console.log('wallet-probe: all passed')
} finally {
  for (const key of touched) await admin('/api/admin/settings/reset', { method: 'POST', body: { key } })
  db.close()
  if (browser) await browser.close()
}
