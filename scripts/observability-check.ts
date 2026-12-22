// Self-check for error tracking (shared/utils/observability.ts): node scripts/observability-check.ts (Node 24 strips the types).
// The environment is never production by default, the SDK is off without a DSN or outside staging/production, breadcrumbs and
// events lose query strings, fragments, share/invite tokens, console lines, cookies, bodies and anything but the user id, and
// every v11 data collection category is off. Offline. Exits non-zero on a failure.
import assert from 'node:assert/strict'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { CHUNK_ERROR_MESSAGES, RELOAD_KEY, RELOAD_TTL_MS, targetPath, type StorageLike } from '../shared/utils/chunk-reload.ts'
import { BROWSER_DSN, DATA_COLLECTION, isClientError, isConfigState, isRecoverableChunkError, scrubBreadcrumb, scrubError, scrubEvent, scrubTokenPaths, scrubUrl, sentryEnvironment, sentryOptions } from '../shared/utils/observability.ts'

// 1. Environment
assert.equal(sentryEnvironment('production'), 'production')
assert.equal(sentryEnvironment('staging'), 'staging')
for (const v of [undefined, '', 'prod', 'Production', 'live', 'dev', 0, null]) assert.equal(sentryEnvironment(v), 'development', `${String(v)} must be development`)
assert.equal(sentryOptions('development', 'https://k@glitchtip.example/3').enabled, false, 'development sends nothing')
assert.equal(sentryOptions('staging', undefined).enabled, false, 'no DSN sends nothing')
assert.equal(sentryOptions('staging', '').enabled, false, 'empty DSN sends nothing')
assert.equal(sentryOptions('staging', BROWSER_DSN).enabled, true)
assert.match(BROWSER_DSN, /^https:\/\/[0-9a-f]{32}@e\.tektik\.tr\/\d+$/, 'browser DSN goes to the public ingest host')
console.log('ok  environment: only exact staging/production, off without a DSN')

// 2. URLs
assert.equal(scrubUrl('https://canontracker.com/verify-email?token=abc#x'), 'https://canontracker.com/verify-email')
assert.equal(scrubUrl('/share/abcdef0123?x=1'), '/share/[token]')
assert.equal(scrubUrl('/api/public/share/abc/portrait/ent_1'), '/api/public/share/[token]/portrait/ent_1')
assert.equal(scrubUrl('https://x.test/invite/tok123'), 'https://x.test/invite/[token]')
assert.equal(scrubUrl('/api/invites/tok123/accept'), '/api/invites/[token]/accept')
assert.equal(scrubUrl('https://x.test/join/tok123'), 'https://x.test/join/[token]')
assert.equal(scrubUrl('/api/auth/join/tok123'), '/api/auth/join/[token]')
assert.equal(scrubUrl('https://x.test/reset-password/tok123'), 'https://x.test/reset-password/[token]')
assert.equal(scrubTokenPaths('[request error] [unhandled] [POST] http://x.test/api/auth/join/Ab_9-x\n Error: at "/join/Zz1" and /invite/q and /reset-password/Rp_9 ok'), '[request error] [unhandled] [POST] http://x.test/api/auth/join/[token]\n Error: at "/join/[token]" and /invite/[token] and /reset-password/[token] ok', 'log text: token segments end at whitespace and quotes')
assert.equal(scrubUrl('/library#top'), '/library')
assert.equal(scrubUrl('/documents/doc_1'), '/documents/doc_1', 'ordinary paths are kept')
console.log('ok  scrubUrl: query, fragment and token segments')

// 3. Breadcrumbs
assert.equal(scrubBreadcrumb({ category: 'console', data: { arguments: ['me@example.com'] } }), null, 'console dropped')
const nav = scrubBreadcrumb({ category: 'navigation', data: { from: '/share/tok?a=1', to: '/login?next=%2Fask&email=me%40example.com' } })
assert.deepEqual(nav?.data, { from: '/share/[token]', to: '/login' })
const fetchCrumb = scrubBreadcrumb({ category: 'fetch', data: { url: '/api/search?q=secret', method: 'GET', status_code: 200 } })
assert.deepEqual(fetchCrumb?.data, { url: '/api/search', method: 'GET', status_code: 200 })
assert.ok(scrubBreadcrumb({ category: 'ui.click' }), 'other breadcrumbs kept')
console.log('ok  breadcrumbs: console dropped, URLs scrubbed')

// 4. Events
const ev = scrubEvent({
  transaction: 'GET /api/public/share/tok123',
  request: { url: 'https://canontracker.trythis.work/share/tok123?x=1', query_string: 'x=1', cookies: { s: '1' }, data: '{"password":"x"}' },
  user: { id: 'usr_1', email: 'me@example.com', ip_address: '1.2.3.4', username: 'me' },
})
assert.equal(ev.transaction, 'GET /api/public/share/[token]')
assert.deepEqual(ev.request, { url: 'https://canontracker.trythis.work/share/[token]' })
assert.deepEqual(ev.user, { id: 'usr_1' })
assert.deepEqual(scrubEvent({ user: { email: 'me@example.com' } }).user, {}, 'a user without an id keeps nothing')
const tx = scrubEvent({
  transaction: 'GET /api/invites/tok9',
  contexts: { trace: { data: { 'url.full': 'https://x.test/api/invites/tok9?next=%2Fask', 'url.path': '/api/invites/tok9', 'url.query': '?next=%2Fask', 'http.target': '/api/invites/tok9?next=1', 'http.response.status_code': 200 } } },
  spans: [{ description: 'GET https://x.test/api/public/share/tok9?a=1', data: { 'http.url': '/share/tok9', 'http.query': 'a=1' } }],
})
assert.ok(!JSON.stringify(tx).includes('tok9'), `a token survived in a transaction: ${JSON.stringify(tx)}`)
assert.ok(!JSON.stringify(tx).includes('next'), 'a query survived in a transaction')
assert.equal(tx.contexts?.trace?.data?.['http.response.status_code'], 200, 'other attributes kept')
assert.equal(tx.spans?.[0]?.description, 'GET https://x.test/api/public/share/[token]')
for (const e of [{ statusCode: 401 }, { statusCode: 404 }, { status: 409 }, { statusCode: 302 }]) assert.equal(isClientError(e), true, JSON.stringify(e))
for (const e of [{ statusCode: 500 }, { status: 503 }, new Error('x'), null, 'x', {}]) assert.equal(isClientError(e), false, JSON.stringify(e))
assert.equal(scrubError({ request: { url: '/api/stats' } }, { originalException: Object.assign(new Error('Log in to continue.'), { statusCode: 401 }) }), null, '4xx dropped')
for (const e of [
  Object.assign(new Error('The image AI declined this request because of its content rules.'), { statusCode: 422, statusMessage: 'IMAGE_DECLINED', data: { code: 'IMAGE_DECLINED' } }),
  { status: 422, data: { statusMessage: 'IMAGE_DECLINED', data: { code: 'IMAGE_DECLINED' } } },
]) assert.equal(scrubError({ request: { url: '/api/images' } }, { originalException: e }), null, '422 IMAGE_DECLINED dropped')
assert.deepEqual(scrubError({ request: { url: '/share/t?x=1' } }, { originalException: new Error('boom') }), { request: { url: '/share/[token]' } }, 'errors kept, scrubbed')
// A model without a price (503 MODEL_UNPRICED) or a missing provider key (503 MODEL_NOT_CONFIGURED) is a configuration state, not a
// crash: dropped on both sides, however the code arrives.
for (const code of ['MODEL_UNPRICED', 'MODEL_NOT_CONFIGURED']) {
  const state = Object.assign(new Error('AI isn’t available right now.'), { statusCode: 503, statusMessage: code, data: { code } })
  for (const e of [state, { statusCode: 503, data: { code } }, { statusCode: 503, data: { statusMessage: code } }]) {
    assert.equal(isConfigState(e), true, JSON.stringify(e))
    assert.equal(scrubError({ request: { url: '/api/images' } }, { originalException: e }), null, `${code} dropped`)
  }
}
for (const e of [Object.assign(new Error('x'), { statusCode: 503, statusMessage: 'MODEL_UNAVAILABLE' }), { statusCode: 500 }, new Error('MODEL_UNPRICED'), null, 'MODEL_UNPRICED', {}]) assert.equal(isConfigState(e), false, String(JSON.stringify(e)))
assert.ok(scrubError({ request: { url: '/api/images' } }, { originalException: Object.assign(new Error('x'), { statusCode: 503, statusMessage: 'MODEL_UNAVAILABLE' }) }), 'other 503s are still reported')
console.log('ok  events: request and user reduced, 3xx/4xx and a model without a price or key (MODEL_UNPRICED, MODEL_NOT_CONFIGURED) dropped')

// 5. Data collection (every category the installed SDK's types know, off)
// @sentry/core is not a direct dependency: find the copy @sentry/nuxt uses.
const nuxtSdk = realpathSync(new URL('../node_modules/@sentry/nuxt', import.meta.url))
const core = dirname(createRequire(join(nuxtSdk, 'package.json')).resolve('@sentry/core/package.json'))
const types = readFileSync(join(core, 'build/types/types/datacollection.d.ts'), 'utf8')
const known = [...types.matchAll(/^\s{4}(\w+)\?:/gm)].map(m => m[1]).filter(k => k !== 'frameContextLines' && k !== 'request' && k !== 'response' && k !== 'document' && k !== 'variables' && k !== 'inputs' && k !== 'outputs')
for (const k of known) assert.ok(k in DATA_COLLECTION, `dataCollection.${k} is not set: the installed SDK collects it by default`)
const d = DATA_COLLECTION
assert.equal(d.userInfo, false); assert.equal(d.cookies, false); assert.deepEqual(d.httpBodies, []); assert.equal(d.urlQueryParams, false)
assert.deepEqual(d.httpHeaders, { allow: ['user-agent'] }); assert.equal(d.stackFrameVariables, false); assert.equal(d.databaseQueryData, false)
assert.deepEqual(d.genAI, { inputs: false, outputs: false }); assert.deepEqual(d.mcp, { inputs: false, outputs: false })
const opts = sentryOptions('staging', BROWSER_DSN)
assert.equal(opts.tracesSampleRate, 0.1); assert.equal(opts.sampleRate, 1); assert.equal(opts.traceLifecycle, 'static')
for (const k of ['replaysSessionSampleRate', 'replaysOnErrorSampleRate', 'profilesSampleRate', 'sendDefaultPii']) assert.ok(!(k in opts), `${k} must not be set`)
console.log(`ok  data collection: ${known.length} categories off, no replay or profiling`)

// 6. Stale-bundle chunk errors (c216b): dropped while recovery can happen, sent when recovery failed or storage is blocked.
{
  assert.equal(RELOAD_KEY, 'nuxt:reload')
  assert.equal(RELOAD_TTL_MS, 30_000)
  assert.equal(targetPath('/', '/settings/profile#top'), '/settings/profile')
  assert.equal(targetPath('/app/', '/settings/profile?x=1#top'), '/app/settings/profile?x=1')

  const makeStorage = (initial: Record<string, string> = {}): StorageLike => {
    const map = new Map(Object.entries(initial))
    return {
      getItem: k => map.get(k) ?? null,
      setItem: (k, v) => { map.set(k, v) },
      removeItem: (k) => { map.delete(k) },
    }
  }
  const throwingReadStorage: StorageLike = {
    getItem: () => { throw new Error('SecurityError') },
    setItem: () => {},
    removeItem: () => {},
  }
  const throwingWriteStorage: StorageLike = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError') },
    removeItem: () => {},
  }

  const now = 1_700_000_000_000
  const path = '/library'
  const shapes: Array<{ label: string, err: Error }> = [
    { label: 'chromium dynamic import', err: new TypeError('Failed to fetch dynamically imported module: https://canontracker.com/_nuxt/C0mweYGA.js') },
    { label: 'webkit module script', err: new TypeError('Importing a module script failed.') },
    { label: 'firefox dynamic import', err: new TypeError('error loading dynamically imported module: https://canontracker.com/_nuxt/C0mweYGA.js') },
    { label: 'vite css preload', err: new Error('Unable to preload CSS for https://canontracker.com/_nuxt/plan.css') },
  ]
  assert.equal(shapes.length, CHUNK_ERROR_MESSAGES.length)

  const guardCases: Array<{ label: string, storage: StorageLike, drop: boolean }> = [
    { label: 'guard empty', storage: makeStorage(), drop: true },
    { label: 'guard set for path and unexpired', storage: makeStorage({ [RELOAD_KEY]: JSON.stringify({ path, expires: now + 10_000 }) }), drop: false },
    { label: 'guard expired (past)', storage: makeStorage({ [RELOAD_KEY]: JSON.stringify({ path, expires: now - 1 }) }), drop: true },
    { label: 'guard expired (boundary)', storage: makeStorage({ [RELOAD_KEY]: JSON.stringify({ path, expires: now }) }), drop: true },
    { label: 'storage throws on read', storage: throwingReadStorage, drop: false },
    { label: 'storage throws on write', storage: throwingWriteStorage, drop: false },
    { label: 'another path guard', storage: makeStorage({ [RELOAD_KEY]: JSON.stringify({ path: '/settings/profile', expires: now + 10_000 }) }), drop: true },
  ]

  for (const { label: shapeLabel, err } of shapes) {
    for (const { label: guardLabel, storage, drop } of guardCases) {
      const ctx = { path, storage, now }
      // Via originalException
      const ev = { request: { url: '/share/tok?x=1' } }
      assert.equal(isRecoverableChunkError(ev, { originalException: err }, ctx), drop, `${shapeLabel} × ${guardLabel}`)
      const out = scrubError(ev, { originalException: err }, ctx)
      if (drop) assert.equal(out, null, `scrubError drops ${shapeLabel} × ${guardLabel}`)
      else assert.deepEqual(out, { request: { url: '/share/[token]' } }, `scrubError keeps & scrubs ${shapeLabel} × ${guardLabel}`)

      // Via serialized event.exception.values without originalException
      const evSerialized = { exception: { values: [{ type: err.name, value: err.message }] } }
      assert.equal(isRecoverableChunkError(evSerialized, undefined, ctx), drop, `serialized ${shapeLabel} × ${guardLabel}`)
    }

    // Same-document reload in progress drops even after nuxt:reload was synchronously written for the same path.
    const sameDocGuard = makeStorage({ [RELOAD_KEY]: JSON.stringify({ path, expires: now + 10_000 }) })
    assert.equal(isRecoverableChunkError({}, { originalException: err }, { path, storage: sameDocGuard, now, reloading: true }), true, `${shapeLabel} × reloading in progress`)
    assert.equal(scrubError({}, { originalException: err }, { path, storage: sameDocGuard, now, reloading: true }), null)

    // Server events (no chunk recovery context) are never dropped.
    assert.equal(isRecoverableChunkError({}, { originalException: err }), false, `server ${shapeLabel}`)
    assert.deepEqual(scrubError({ request: { url: '/share/t?q=1' } }, { originalException: err }), { request: { url: '/share/[token]' } }, `server keeps ${shapeLabel}`)
  }

  // Event message alone (captureMessage) is matched too.
  assert.equal(isRecoverableChunkError({ message: 'Unable to preload CSS for /_nuxt/a.css' }, undefined, { path, storage: makeStorage(), now }), true)

  // Non-chunk client errors pass through regardless of guard state or reloading flag.
  for (const err of [new Error('boom'), new TypeError('Cannot read properties of undefined (reading "x")')]) {
    for (const ctx of [{ path, storage: makeStorage(), now }, { path, storage: makeStorage(), now, reloading: true }]) {
      assert.equal(isRecoverableChunkError({ request: { url: '/share/t?q=1' } }, { originalException: err }, ctx), false, `non-chunk passes through: ${err.message}`)
      assert.deepEqual(scrubError({ request: { url: '/share/t?q=1' } }, { originalException: err }, ctx), { request: { url: '/share/[token]' } })
    }
  }
  console.log(`ok  chunk errors: ${shapes.length} message shapes × ${guardCases.length} guard states, reloading, server and non-chunk pass-through`)
}
