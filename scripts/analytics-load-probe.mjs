// Analytics never holds the page's load or hydration (card c151, 4 Dec 2026): node scripts/analytics-load-probe.mjs <baseUrl>
// Umur's Brave left Umami's s.js "Stalled"; a <script defer> in the head holds the window `load` event and, sitting before the
// app's entry module, holds hydration too (the page rendered but no button, select or form worked). Here the browser believes it is
// on https://canontracker.com (every request to it is proxied to <baseUrl>, which sees Host: canontracker.com) while the probe
// controls https://t.tektik.tr/s.js:
//   1. s.js never answers: `load` fires, readyState reaches complete, s.js is requested only after load, the app hydrates and a
//      interaction works (Studio settings: typing in Studio name enables Save name; the page rendered but never hydrated before).
//   2. s.js is a stub that reads document.currentScript: data-website-id and data-before-send arrive, one pageview is posted.
//   3. The real s.js (fetched from t.tektik.tr; skipped with a SKIP line when unreachable) with its collect call intercepted, never
//      sent: the payload carries the website id and the page's URL.
//   4. A secret-link page (/join/<x>) on that host and any page on the plain local host request no s.js at all.
// Needs Playwright (playwright-core; PLAYWRIGHT_MODULE, CHROMIUM_PATH for a browser the library did not download) and a Chromium; neither found = one SKIP line and exit 0. Run on a server you started yourself
// (production build); the guest it creates is throwaway.
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '')
const SITE = 'https://canontracker.com'
const SJS = 'https://t.tektik.tr/s.js'
const WEBSITE = 'c5975674-54d6-4bc7-8d39-4109ae1f6221'

function findPlaywright() {
  const tries = [() => createRequire(import.meta.url)('playwright-core'), () => createRequire(import.meta.url)('playwright')]
  if (process.env.PLAYWRIGHT_MODULE) tries.push(() => createRequire(join(process.env.PLAYWRIGHT_MODULE, 'x.js'))('playwright-core'))
  tries.push(() => {
    const bin = execFileSync('which', ['playwright-cli'], { encoding: 'utf8' }).trim()
    return createRequire(join(dirname(bin), '..', 'lib', 'node_modules', '@playwright', 'cli', 'x.js'))('playwright-core')
  })
  for (const t of tries) { try { return t() } catch { /* next */ } }
}
const pw = findPlaywright()
if (!pw) { console.log('SKIP analytics-load-probe: Playwright (playwright-core) not found; set PLAYWRIGHT_MODULE to its directory'); process.exit(0) }
let browser
try { browser = await pw.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) } catch (e) {
  console.log(`SKIP analytics-load-probe: no Chromium to launch (${String(e.message).split('\n')[0]})`)
  process.exit(0)
}

let failed = 0
const check = (label, ok, detail = '') => {
  if (ok) console.log(`ok  ${label}`)
  else { failed++; console.log(`FAIL ${label}${detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`) }
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

// A tab that thinks it is on canontracker.com. `sjs`: 'stall' | 'stub' | 'real'.
async function open({ sjs, storageState }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState })
  const seen = { sjsRequests: [], collects: [], stub: null }
  // Anything else on the internet is none of this probe's business.
  await context.route(u => !u.href.startsWith(base) && !u.href.startsWith(SITE) && !u.href.startsWith('https://t.tektik.tr/'), r => r.abort())
  await context.route(`${SITE}/**`, async (route) => {
    const u = new URL(route.request().url())
    // A request the page dropped while it was proxied (navigation, closed page) can't be fulfilled any more: Playwright throws
    // "Fetch response has been disposed" / "Target closed". That's the browser moving on, not a finding; anything else still throws.
    try {
      const res = await route.fetch({ url: base + u.pathname + u.search, headers: { ...route.request().headers(), 'host': 'canontracker.com', 'x-forwarded-host': 'canontracker.com', 'x-forwarded-proto': 'https' }, maxRedirects: 0 })
      await route.fulfill({ response: res })
    } catch (e) {
      if (!/disposed|closed|Target page|has been closed/i.test(String(e?.message ?? e))) throw e
    }
  })
  // Umami's collect call: /e in the current script, /api/send in older ones and in the stub.
  await context.route(u => u.origin === 'https://t.tektik.tr' && u.pathname !== '/s.js', async (route) => {
    seen.collects.push({ url: route.request().url(), body: route.request().postData() })
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
  })
  await context.route(SJS, async (route) => {
    // What state the page was in when the browser asked for s.js.
    const page = route.request().frame().page()
    let state = 'unknown'
    try { state = await page.evaluate(() => `${document.readyState}/${window.__loadFired ? 'load-fired' : 'load-pending'}`) } catch { /* page navigating */ }
    seen.sjsRequests.push(state)
    if (sjs === 'stall') return // never answered, never aborted
    if (sjs === 'stub') {
      return route.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: `(function(){var s=document.currentScript;fetch('https://t.tektik.tr/api/send',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'event',payload:{website:s.getAttribute('data-website-id'),beforeSend:s.getAttribute('data-before-send'),filter:typeof window[s.getAttribute('data-before-send')],url:location.pathname}})})})()`,
      })
    }
    try { await route.fulfill({ response: await route.fetch() }) } catch (e) { seen.realError = String(e.message).split('\n')[0]; await route.abort() }
  })
  const page = await context.newPage()
  await page.addInitScript(() => { window.__loadFired = false; window.addEventListener('load', () => { window.__loadFired = true }) })
  return { context, page, seen }
}

// A throwaway guest (owner of its own studio and projects), signed in on the canontracker.com origin.
const setup = await open({ sjs: 'stub' })
await setup.page.goto(`${SITE}/login`)
const guest = await setup.page.evaluate(async () => (await fetch('/api/auth/guest', { method: 'POST' })).status)
check('guest session for the probe', guest === 200, guest)
const storageState = await setup.context.storageState()
await setup.context.close()

// 1. s.js never answers.
{
  console.log('\n== s.js stalled')
  const { context, page, seen } = await open({ sjs: 'stall', storageState })
  await page.goto(`${SITE}/settings`, { waitUntil: 'commit' })
  const t0 = Date.now()
  const complete = await page.waitForFunction(() => document.readyState === 'complete' && window.__loadFired === true, null, { timeout: 10_000 }).then(() => true, () => false)
  check('window load fires and readyState is complete within 10 s while s.js never answers', complete, await page.evaluate(() => `${document.readyState}, load fired: ${window.__loadFired}`).catch(() => 'page unreachable'))
  const hydrated = await page.waitForFunction(() => typeof window.useNuxtApp === 'function' && window.useNuxtApp().isHydrating === false, null, { timeout: 10_000 }).then(() => true, () => false)
  check('the app hydrates', hydrated)
  const input = page.getByLabel('Studio name')
  const save = page.getByRole('button', { name: 'Save name' })
  const initiallyDisabled = await save.isDisabled({ timeout: 5000 }).catch(() => null)
  await input.fill(`Probe studio ${Date.now().toString(36)}`, { timeout: 5000 }).catch(() => {})
  const enabled = await save.isEnabled({ timeout: 3000 }).catch(() => false)
  check('typing in Studio name enables Save name (interaction works)', initiallyDisabled === true && enabled, { initiallyDisabled, enabled })
  await sleep(500)
  check('s.js was requested only after load', seen.sjsRequests.length >= 1 && seen.sjsRequests.every(s => s === 'complete/load-fired'), seen.sjsRequests)
  console.log(`   (checked in ${Date.now() - t0} ms)`)
  await context.close()
}

// 2. Stub s.js: attributes as the tracker reads them, one pageview.
{
  console.log('\n== s.js stub')
  const { context, page, seen } = await open({ sjs: 'stub' })
  await page.goto(`${SITE}/login`)
  await sleep(2500)
  check('s.js is requested once, after load', seen.sjsRequests.length === 1 && seen.sjsRequests[0] === 'complete/load-fired', seen.sjsRequests)
  const sends = seen.collects.map(c => JSON.parse(c.body ?? '{}').payload ?? {})
  check('one pageview with the website id, the filter name and a defined filter function', sends.length === 1 && sends[0].website === WEBSITE && sends[0].beforeSend === 'ctAnalyticsFilter' && sends[0].filter === 'function' && sends[0].url === '/login', sends)
  const tags = await page.evaluate(() => [...document.querySelectorAll('script[src*="t.tektik.tr"]')].map(s => ({ parent: s.parentElement.tagName, defer: s.defer })))
  check('exactly one tracker tag, injected at runtime', tags.length === 1, tags)
  // Client navigation must not add a second tag or send from the filter's secret pages.
  await page.evaluate(() => { history.pushState({}, '', '/pricing') })
  await sleep(300)
  check('still one tracker tag after navigation', (await page.locator('script[src*="t.tektik.tr"]').count()) === 1)
  const html = await (await context.request.get(`${base}/login`, { headers: { host: 'canontracker.com' } })).text()
  check('server HTML has no tracker tag (the inline filter only)', !html.includes('t.tektik.tr') && html.includes('ctAnalyticsFilter'))
  await context.close()
}

// 3. The real s.js, its collect call intercepted.
{
  console.log('\n== real s.js, collect intercepted')
  const { context, page, seen } = await open({ sjs: 'real' })
  await page.goto(`${SITE}/login`)
  await sleep(4000)
  if (seen.realError || seen.sjsRequests.length === 0) console.log(`SKIP real s.js: ${seen.realError ?? 'not requested'}`)
  else {
    const sent = seen.collects.map(c => ({ url: c.url, body: (() => { try { return JSON.parse(c.body ?? '{}') } catch { return {} } })() }))
    const views = sent.filter(c => c.body.type === 'event' && c.body.payload?.website)
    check('real s.js sends one pageview to its collect endpoint (intercepted, nothing reaches Umami)', views.length === 1, sent)
    const p = views[0]?.body.payload ?? {}
    check('…with the website id and the page URL', p.website === WEBSITE && String(p.url).includes('/login'), p)
    check('…and s.js was requested after load', seen.sjsRequests.every(s => s === 'complete/load-fired'), seen.sjsRequests)
  }
  await context.close()
}

// 4. No tracker where there must be none.
{
  console.log('\n== no tracker')
  const secret = await open({ sjs: 'stub' })
  await secret.page.goto(`${SITE}/join/probe-token-not-real`)
  await sleep(2500)
  check('a /join/<token> first load requests no s.js', secret.seen.sjsRequests.length === 0 && secret.seen.collects.length === 0, secret.seen.sjsRequests)
  check('…and has no tracker tag', (await secret.page.locator('script[src*="t.tektik.tr"]').count()) === 0)
  await secret.context.close()
  const local = await open({ sjs: 'stub' })
  await local.page.goto(`${base}/login`)
  await sleep(2500)
  check('the plain local host requests no s.js', local.seen.sjsRequests.length === 0 && local.seen.collects.length === 0, local.seen.sjsRequests)
  await local.context.close()
}

await browser.close()
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log('\nall PASS')
