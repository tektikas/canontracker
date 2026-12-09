// Stale-bundle chunk error reload (card c216): node scripts/chunk-reload-probe.mjs <port>
// After `pnpm build`; starts its own server from an isolated copy of `.output` in a temp dir (never mutates the repo's `.output`
// or `.data`, cleaned on every exit via scripts/lib/temp-dir.mjs) and drives headless Chromium:
//   (a) Client-side navigation to a route whose JS chunk was removed (simulating a deploy) recovers with exactly 1 reload and
//       lands on the destination route with the new chunk loaded.
//   (b) Chunk errors outside Vue Router's `router.onError` — (b1) a dynamic import / lazy component outside navigation and
//       (b2) a missing CSS preload (`Unable to preload CSS`, which Nuxt's core listener prevents from reaching `router.onError`) —
//       each recover with exactly 1 reload and end on the right page with the new chunk loaded.
//   (c) A chunk that stays missing reloads at most once: a repeat failure within the guard window is left to fail normally,
//       the page stays usable, and no reload loop occurs over 10 s.
//   (d) A normal client-side browsing session with all chunks present triggers 0 reloads.
// Needs Playwright (`playwright-core`; PLAYWRIGHT_MODULE, CHROMIUM_PATH) and Chromium; without them prints one SKIP line and
// exits 0 (fails with CHUNK_RELOAD_REQUIRED=1).
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { killOnExit, tempDir } from './lib/temp-dir.mjs'

const port = Number(process.argv[2])
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error('usage: node scripts/chunk-reload-probe.mjs <port>')
  process.exit(2)
}

const root = new URL('..', import.meta.url).pathname
const base = `http://localhost:${port}`
const required = process.env.CHUNK_RELOAD_REQUIRED === '1'

function findPlaywright() {
  const tries = [
    () => createRequire(import.meta.url)('playwright-core'),
    () => createRequire(import.meta.url)('playwright'),
  ]
  if (process.env.PLAYWRIGHT_MODULE) tries.push(() => createRequire(join(process.env.PLAYWRIGHT_MODULE, 'x.js'))('playwright-core'))
  tries.push(() => {
    const bin = execFileSync('which', ['playwright-cli'], { encoding: 'utf8' }).trim()
    return createRequire(join(dirname(bin), '..', 'lib', 'node_modules', '@playwright', 'cli', 'x.js'))('playwright-core')
  })
  for (const t of tries) { try { return t() } catch { /* next */ } }
}

const pw = findPlaywright()
if (!pw) {
  const msg = 'chunk-reload-probe: Playwright (playwright-core) not found; set PLAYWRIGHT_MODULE to its directory'
  console.log(required ? `FAIL ${msg}` : `SKIP ${msg}`)
  process.exit(required ? 1 : 0)
}
let browser
try {
  browser = await pw.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
} catch (e) {
  const msg = `chunk-reload-probe: no Chromium to launch (${String(e.message).split('\n')[0]})`
  console.log(required ? `FAIL ${msg}` : `SKIP ${msg}`)
  process.exit(required ? 1 : 0)
}

let failed = 0
const check = (label, ok, detail = '') => {
  if (ok) console.log(`ok  ${label}`)
  else {
    failed++
    console.log(`FAIL ${label}${detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
  }
}

const cwd = tempDir('chunk-reload-probe-')
const output = join(cwd, '.output')
cpSync(join(root, '.output'), output, { recursive: true, verbatimSymlinks: true })

// Discover the built route chunks from the client entry bundle so the probe never depends on hard-coded hashes.
const nuxtDir = join(output, 'public/_nuxt')
const entryFile = readdirSync(nuxtDir).find(f => f.endsWith('.js') && readFileSync(join(nuxtDir, f), 'utf8').includes('__vite__mapDeps='))
if (!entryFile) {
  console.error('FAIL chunk-reload-probe: could not find client entry bundle in .output/public/_nuxt')
  await browser.close()
  process.exit(1)
}
const entrySrc = readFileSync(join(nuxtDir, entryFile), 'utf8')
const depsMatch = entrySrc.match(/m\.f=\[([^\]]+)\]/)
if (!depsMatch) {
  console.error(`FAIL chunk-reload-probe: could not read __vite__mapDeps table in ${entryFile}`)
  await browser.close()
  process.exit(1)
}
const deps = JSON.parse(`[${depsMatch[1]}]`)

function routeChunks(routeName) {
  const re = new RegExp(`name:\`${routeName}\`,path:\`([^\`]+)\`,(?:meta:\\{[^}]*\\},)?component:\\(\\)=>M\\(\\(\\)=>import\\(\`\\./([^\`]+)\`\\),__vite__mapDeps\\(\\[([^\\]]+)\\]\\)`)
  const m = entrySrc.match(re)
  if (!m) throw new Error(`Route ${routeName} not found in ${entryFile}`)
  const files = m[3].split(',').map(Number).map(i => deps[i]?.replace(/^\.\//, ''))
  return { js: m[2], css: files.filter(f => f && f.endsWith('.css')) }
}

const profile = routeChunks('settings-profile')
const plan = routeChunks('settings-plan')
const agents = routeChunks('settings-agents')
const planCss = plan.css.at(-1)
if (!profile.js || !planCss || !agents.js) {
  console.error('FAIL chunk-reload-probe: missing expected route chunks', { profile, plan, agents })
  await browser.close()
  process.exit(1)
}

const password = randomBytes(24).toString('hex')
const server = killOnExit(spawn(process.execPath, [join(output, 'server/index.mjs')], {
  cwd,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NUXT_'))),
    PORT: String(port),
    HOST: 'localhost',
    NUXT_SESSION_PASSWORD: password,
    NUXT_MODEL_MODE: 'mock',
  },
}))

async function waitHealthy() {
  for (let i = 0; i < 300; i++) {
    if (server.exitCode !== null || server.signalCode !== null) throw new Error(`server exited (${server.exitCode ?? server.signalCode})`)
    try { if ((await fetch(`${base}/api/health`)).ok) return } catch {}
    await delay(100)
  }
  throw new Error('server did not become healthy')
}

async function waitHydrated(page, timeout = 15_000) {
  return page.waitForFunction(
    () => typeof window.useNuxtApp === 'function' && window.useNuxtApp().isHydrating === false,
    null,
    { timeout },
  ).then(() => true, () => false)
}

function hideChunk(filename) {
  const full = join(nuxtDir, filename)
  renameSync(full, `${full}.gone`)
  return () => { if (existsSync(`${full}.gone`)) renameSync(`${full}.gone`, full) }
}

try {
  await waitHealthy()

  // One throwaway signed-in owner with a studio and project; reused as storageState across fresh isolated contexts.
  let storageState
  {
    const setup = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await setup.newPage()
    await page.goto(`${base}/login`, { waitUntil: 'networkidle' })
    const email = `probe-${randomBytes(4).toString('hex')}@chunk-reload-probe.test`
    const status = await page.evaluate(async (email) => {
      const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const r = await post('/api/auth/signup', { name: 'Chunk Probe', email, password: 'correct horse battery staple' })
      if (!r.ok) return `signup:${r.status}`
      const sr = await post('/api/studios', { name: 'Chunk Probe Studio' })
      if (!sr.ok) return `studio:${sr.status}`
      const studio = await sr.json()
      const pr = await post('/api/projects', { name: 'Chunk Probe Project', studio_id: studio.id, medium: 'prose' })
      if (!pr.ok) return `project:${pr.status}`
      return 'ok'
    }, email)
    check('signed-in session with project for the probe', status === 'ok', status)
    storageState = await setup.storageState()
    await setup.close()
  }

  async function openLibrary() {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState })
    const page = await context.newPage()
    let loads = 0
    let docRequests = 0
    const pageErrors = []
    page.on('load', () => { loads++ })
    page.on('request', req => { if (req.resourceType() === 'document') docRequests++ })
    page.on('pageerror', err => { pageErrors.push(err.message) })

    await page.goto(`${base}/library`, { waitUntil: 'networkidle' })
    const hydrated = await waitHydrated(page)
    if (!hydrated) throw new Error('initial /library page did not hydrate')
    loads = 0
    docRequests = 0
    return {
      context,
      page,
      counts: () => ({ loads, docRequests, pageErrors: [...pageErrors] }),
    }
  }

  // Case (a): Client-side navigation to a route whose JS chunk was removed (new chunk served on reload).
  {
    console.log('\n== (a) client-side navigation with missing JS chunk')
    const { context, page, counts } = await openLibrary()
    const restore = hideChunk(profile.js)
    let saw404 = false
    let saw200 = false
    try {
      page.on('request', req => { if (req.resourceType() === 'document') restore() })
      page.on('response', res => {
        if (!res.url().includes(profile.js)) return
        if (res.status() === 404) saw404 = true
        if (res.status() === 200) saw200 = true
      })

      const reloadPromise = page.waitForEvent('load', { timeout: 10_000 }).then(() => true, () => false)
      await page.evaluate(() => window.useNuxtApp().$router.push('/settings/profile').catch(() => {}))
      const reloaded = await reloadPromise
      await waitHydrated(page)
      await delay(1000)

      const c = counts()
      const heading = await page.getByRole('heading', { name: 'Your profile' }).isVisible().catch(() => false)
      check('(a) stale JS chunk returned 404 before reload', saw404)
      check('(a) recovered with exactly one reload', reloaded && c.loads === 1 && c.docRequests === 1, c)
      check('(a) landed on /settings/profile with new chunk loaded', new URL(page.url()).pathname === '/settings/profile' && saw200 && heading, { url: page.url(), saw200, heading })
    } finally {
      restore()
      await context.close()
    }
  }

  // Case (b1): Dynamic import / lazy component outside route navigation.
  {
    console.log('\n== (b1) dynamic import outside navigation')
    const { context, page, counts } = await openLibrary()
    const restore = hideChunk(agents.js)
    let saw404 = false
    let saw200 = false
    try {
      page.on('request', req => { if (req.resourceType() === 'document') restore() })
      page.on('response', res => {
        if (!res.url().includes(agents.js)) return
        if (res.status() === 404) saw404 = true
        if (res.status() === 200) saw200 = true
      })

      const reloadPromise = page.waitForEvent('load', { timeout: 10_000 }).then(() => true, () => false)
      // Trigger Vite's real __vitePreload dynamic import outside Vue Router navigation.
      await page.evaluate(() => {
        const loader = window.useNuxtApp().$router.resolve('/settings/agents').matched.at(-1).components.default
        void Promise.resolve(loader()).catch(() => {})
      }).catch(() => {})
      const reloaded = await reloadPromise
      await waitHydrated(page)
      await delay(1000)

      // After reload, triggering the same dynamic import loads the new chunk cleanly with no further reload.
      const loadedAfter = await page.evaluate(async () => {
        const loader = window.useNuxtApp().$router.resolve('/settings/agents').matched.at(-1).components.default
        const mod = await loader()
        return Boolean(mod && (mod.default || mod.__name || mod.setup || mod.render))
      }).catch(() => false)

      const c = counts()
      check('(b1) stale dynamic-import chunk returned 404 before reload', saw404)
      check('(b1) recovered with exactly one reload', reloaded && c.loads === 1 && c.docRequests === 1, c)
      check('(b1) stayed on /library and loaded new chunk after reload', new URL(page.url()).pathname === '/library' && saw200 && loadedAfter, { url: page.url(), saw200, loadedAfter })
    } finally {
      restore()
      await context.close()
    }
  }

  // Case (b2): Missing CSS preload chunk (`Unable to preload CSS` — Nuxt's core listener calls preventDefault so router.onError never runs).
  {
    console.log('\n== (b2) missing CSS preload chunk')
    const { context, page, counts } = await openLibrary()
    const restore = hideChunk(planCss)
    let sawFailedCss = false
    let saw200 = false
    try {
      page.on('request', req => { if (req.resourceType() === 'document') restore() })
      page.on('response', res => {
        if (!res.url().includes(planCss)) return
        if (!res.ok()) sawFailedCss = true
        if (res.status() === 200) saw200 = true
      })
      page.on('requestfailed', req => {
        if (req.url().includes(planCss)) sawFailedCss = true
      })

      const reloadPromise = page.waitForEvent('load', { timeout: 10_000 }).then(() => true, () => false)
      await page.evaluate(() => window.useNuxtApp().$router.push('/settings/plan').catch(() => {}))
      const reloaded = await reloadPromise
      await waitHydrated(page)
      await delay(1000)

      const c = counts()
      const hasSheet = await page.evaluate((css) => {
        for (const s of document.styleSheets) {
          if (!s.href?.includes(css)) continue
          try { if (s.cssRules.length > 0) return true } catch { /* cross-origin */ }
        }
        return false
      }, planCss).catch(() => false)
      check('(b2) stale CSS chunk failed before reload', sawFailedCss)
      check('(b2) recovered with exactly one reload', reloaded && c.loads === 1 && c.docRequests === 1, c)
      check('(b2) landed on /settings/plan with CSS chunk loaded', new URL(page.url()).pathname === '/settings/plan' && saw200 && hasSheet, { url: page.url(), saw200, hasSheet })
    } finally {
      restore()
      await context.close()
    }
  }

  // Case (c): A chunk that stays missing reloads at most once; repeat failure is left to fail normally; no loop for 10 s; page stays usable.
  {
    console.log('\n== (c) permanently missing chunk reloads at most once and never loops')
    const { context, page, counts } = await openLibrary()
    const restore = hideChunk(agents.js)
    try {
      const reloadPromise = page.waitForEvent('load', { timeout: 10_000 }).then(() => true, () => false)
      await page.evaluate(() => {
        const loader = window.useNuxtApp().$router.resolve('/settings/agents').matched.at(-1).components.default
        void Promise.resolve(loader()).catch(() => {})
      }).catch(() => {})
      const reloaded = await reloadPromise
      await waitHydrated(page)

      // Trigger the still-missing chunk again within the guard window: must NOT reload a second time, and must reject normally.
      const secondError = await page.evaluate(async () => {
        const loader = window.useNuxtApp().$router.resolve('/settings/agents').matched.at(-1).components.default
        try {
          await loader()
          return null
        } catch (e) {
          return String(e?.message ?? e)
        }
      }).catch(e => `interrupted:${e.message}`)

      // Wait 10 s to prove there is no reload loop.
      await delay(10_000)

      const c = counts()
      // Verify the page is still interactive and usable.
      const search = page.getByPlaceholder(/search/i).first()
      let interactive = false
      if (await search.isVisible().catch(() => false)) {
        await search.fill('still usable')
        interactive = (await search.inputValue()) === 'still usable'
      } else {
        interactive = await page.evaluate(() => typeof window.useNuxtApp === 'function' && window.useNuxtApp().isHydrating === false).catch(() => false)
      }

      check('(c) reloaded once on first missing chunk', reloaded && c.loads === 1 && c.docRequests === 1, c)
      check('(c) repeat error within guard window failed normally without reloading', Boolean(secondError) && !secondError.startsWith('interrupted:'), secondError)
      check('(c) no second reload over 10 s and page stayed usable', c.loads === 1 && c.docRequests === 1 && interactive, { ...c, interactive })
    } finally {
      restore()
      await context.close()
    }
  }

  // Case (d): Normal session with all chunks present never reloads.
  {
    console.log('\n== (d) normal session never reloads')
    const { context, page, counts } = await openLibrary()
    try {
      for (const path of ['/settings/profile', '/settings/plan', '/settings/agents', '/library']) {
        await page.evaluate(p => window.useNuxtApp().$router.push(p), path)
        await page.waitForFunction(p => location.pathname === p, path, { timeout: 10_000 })
      }
      await delay(1000)
      const c = counts()
      check('(d) zero full reloads across normal client navigations', c.loads === 0 && c.docRequests === 0 && c.pageErrors.length === 0, c)
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
  if (server.exitCode === null && server.signalCode === null) {
    const done = new Promise(r => server.once('exit', r))
    server.kill('SIGTERM')
    await Promise.race([done, delay(5000)])
  }
}

if (failed) {
  console.log(`\n${failed} FAILED`)
  process.exit(1)
}
console.log('\nall PASS')
