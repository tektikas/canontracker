// Fonts never block rendering, load or hydration (card c214, 8 Dec 2026): node scripts/fonts-nonblocking-probe.mjs <baseUrl>
// With both Google font hosts (fonts.googleapis.com and fonts.gstatic.com) stalled so requests never answer:
//   1. `/` (signed out), `/library` (signed in) and `/share/<token>` reach `load` within a few seconds and hydrate.
//   2. Self-hosted Figtree, Literata and JetBrains Mono actually load (`document.fonts`) and are applied to the page.
//   3. Zero requests leave for `fonts.googleapis.com` or `fonts.gstatic.com`, and the server HTML does not reference them.
//   4. Archived `/preview/landing-1` (when served, i.e. non-production host) also reaches `load` and hydrates while Google is stalled.
// Needs Playwright (playwright-core; PLAYWRIGHT_MODULE, CHROMIUM_PATH) and Chromium; neither found = one SKIP line and exit 0.
// Run on a server you started yourself (production build); the guest and share it creates are throwaway.
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '')
const GOOGLE_FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com'])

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
if (!pw) { console.log('SKIP fonts-nonblocking-probe: Playwright (playwright-core) not found; set PLAYWRIGHT_MODULE to its directory'); process.exit(0) }
let browser
try { browser = await pw.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) } catch (e) {
  console.log(`SKIP fonts-nonblocking-probe: no Chromium to launch (${String(e.message).split('\n')[0]})`)
  process.exit(0)
}

let failed = 0
const check = (label, ok, detail = '') => {
  if (ok) console.log(`ok  ${label}`)
  else { failed++; console.log(`FAIL ${label}${detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`) }
}

// A throwaway guest (owner of a studio with sample projects) and a share link for `/share/<token>`.
const guestRes = await fetch(`${base}/api/auth/guest`, { method: 'POST' })
check('guest session for the probe', guestRes.status === 200, guestRes.status)
const cookieHeader = guestRes.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
const sessionCookie = guestRes.headers.getSetCookie().map(c => c.split(';')[0].split('=')).find(([k]) => k === 'nuxt-session')
check('guest session cookie present', Boolean(sessionCookie?.[1]))

const shareRes = await fetch(`${base}/api/shares`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie: cookieHeader },
  body: JSON.stringify({ name: 'Fonts probe', days: 7, options: {} }),
})
const shareData = await shareRes.json().catch(() => ({}))
check('share link created for the probe', shareRes.status === 200 && typeof shareData.token === 'string', shareRes.status)

const baseUrl = new URL(base)
const signedInCookies = sessionCookie?.[1]
  ? [{ name: 'nuxt-session', value: sessionCookie[1], domain: baseUrl.hostname, path: '/', httpOnly: true }]
  : []

// Open a fresh context where Google font hosts stall forever and any other external host is aborted.
async function openStalled({ signedIn = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  if (signedIn && signedInCookies.length) await context.addCookies(signedInCookies)
  const googleRequests = []
  await context.route(() => true, (route) => {
    const u = new URL(route.request().url())
    if (GOOGLE_FONT_HOSTS.has(u.hostname)) {
      googleRequests.push(u.href)
      return // stalled forever: never answered, never aborted
    }
    if (u.origin === baseUrl.origin) return route.continue()
    return route.abort()
  })
  const page = await context.newPage()
  await page.addInitScript(() => {
    window.__dclFired = false
    window.__loadFired = false
    document.addEventListener('DOMContentLoaded', () => { window.__dclFired = true })
    window.addEventListener('load', () => { window.__loadFired = true })
  })
  return { context, page, googleRequests }
}

async function checkRoute(label, path, { signedIn = false, expectZeroGoogle = true, checkSelfHostedFonts = true } = {}) {
  console.log(`\n== ${label} (${path})`)
  const { context, page, googleRequests } = await openStalled({ signedIn })
  const t0 = Date.now()
  try {
    await page.goto(`${base}${path}`, { waitUntil: 'commit', timeout: 10_000 })
    const loaded = await page.waitForFunction(
      () => document.readyState === 'complete' && window.__dclFired === true && window.__loadFired === true,
      null,
      { timeout: 6000 },
    ).then(() => true, () => false)
    const loadMs = Date.now() - t0
    const state = await page.evaluate(() => `${document.readyState}, dcl=${window.__dclFired}, load=${window.__loadFired}`).catch(() => 'page unreachable')
    check(`${label}: reaches load within 6 s while Google Fonts stall`, loaded, `${state} (${loadMs} ms)`)

    const hydrated = await page.waitForFunction(
      () => typeof window.useNuxtApp === 'function' && window.useNuxtApp().isHydrating === false,
      null,
      { timeout: 6000 },
    ).then(() => true, () => false)
    check(`${label}: hydrates`, hydrated, `${Date.now() - t0} ms`)

    if (checkSelfHostedFonts) {
      // Wait for fonts (bounded so a stalled font never hangs the probe) and also load JetBrains Mono on demand.
      const fontReport = await Promise.race([
        page.evaluate(async () => {
          await document.fonts.ready
          await document.fonts.load('400 14px "JetBrains Mono"').catch(() => [])
          const loadedFamilies = [...new Set(
            [...document.fonts]
              .filter(f => f.status === 'loaded')
              .map(f => f.family.replace(/^["']|["']$/g, '')),
          )].sort()
          const bodyFont = getComputedStyle(document.body).fontFamily
          const h1 = document.querySelector('h1')
          const h1Font = h1 ? getComputedStyle(h1).fontFamily : ''
          return { loadedFamilies, bodyFont, h1Font }
        }),
        new Promise(resolve => setTimeout(() => resolve({ timedOut: true, loadedFamilies: [], bodyFont: '', h1Font: '' }), 5000)),
      ])
      check(`${label}: Figtree loaded via document.fonts`, !fontReport.timedOut && fontReport.loadedFamilies.includes('Figtree'), fontReport)
      check(`${label}: Literata loaded via document.fonts`, !fontReport.timedOut && fontReport.loadedFamilies.includes('Literata'), fontReport)
      check(`${label}: JetBrains Mono loaded via document.fonts`, !fontReport.timedOut && fontReport.loadedFamilies.includes('JetBrains Mono'), fontReport)
      check(`${label}: body uses Figtree and h1 uses Literata`, /Figtree/i.test(fontReport.bodyFont) && /Literata/i.test(fontReport.h1Font), { bodyFont: fontReport.bodyFont, h1Font: fontReport.h1Font })
    }

    if (expectZeroGoogle) {
      check(`${label}: no request to Google Fonts hosts`, googleRequests.length === 0, googleRequests)
      const htmlRes = await fetch(`${base}${path}`, { headers: signedIn ? { cookie: cookieHeader } : {} })
      const html = await htmlRes.text()
      check(`${label}: server HTML references no Google Fonts host`, !/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(html))
    }

    console.log(`   (checked in ${Date.now() - t0} ms)`)
  } finally {
    await context.close()
  }
}

await checkRoute('landing /', '/', { signedIn: false })
await checkRoute('signed-in /library', '/library', { signedIn: true })
await checkRoute('public /share/<token>', `/share/${shareData.token}`, { signedIn: false })

// Archived design previews (non-production hosts only): must also never block load or hydration if Google Fonts stall.
const previewStatus = (await fetch(`${base}/preview/landing-1`)).status
if (previewStatus === 200) {
  await checkRoute('preview /preview/landing-1', '/preview/landing-1', {
    signedIn: false,
    expectZeroGoogle: false,
    checkSelfHostedFonts: false,
  })
}

// Social card template (scripts/brand/og.html): must use self-hosted public/fonts (no Google Fonts).
console.log('\n== brand template (scripts/brand/og.html)')
const ogPath = new URL('./brand/og.html', import.meta.url).pathname
const ogHtml = readFileSync(ogPath, 'utf8')
check('og.html references no Google Fonts host', !/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(ogHtml))
const ogFontUrls = [...ogHtml.matchAll(/url\(['"]([^'"]+\.woff2)['"]\)/g)].map(m => m[1])
check('og.html declares @font-face files in public/fonts', ogFontUrls.length >= 2 && ogFontUrls.every(u => u.startsWith('../../public/fonts/') && existsSync(resolve(dirname(ogPath), u))), ogFontUrls)
{
  const { context, page, googleRequests } = await openStalled({ signedIn: false })
  try {
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
    const rendered = ogHtml
      .replaceAll('../../public/fonts/', `${base}/fonts/`)
      .replace('<html lang="en">', `<html lang="en" data-variant="landing" data-origin="${base}">`)
    await page.setContent(rendered, { waitUntil: 'networkidle' })
    const ogFonts = await page.evaluate(async () => {
      await document.fonts.ready
      const lit = await document.fonts.load('800 54px "Literata"')
      const fig = await document.fonts.load('600 20px "Figtree"')
      return { lit: lit.length, fig: fig.length }
    })
    check('og.html loads self-hosted Literata and Figtree while Google Fonts stall', ogFonts.lit > 0 && ogFonts.fig > 0, ogFonts)
    check('og.html makes zero requests to Google Fonts hosts', googleRequests.length === 0, googleRequests)
  } finally {
    await context.close()
  }
}

await browser.close()
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log('\nall PASS')
