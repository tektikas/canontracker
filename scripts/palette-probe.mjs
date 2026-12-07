// Colour palettes probe against a running server: node scripts/palette-probe.mjs <baseUrl>
// Throwaway accounts. Asserts: /api/me says the default palette for a new account; PUT /api/account/palette sets it (signed-in
// person only, their own row; signed out 401; an unknown or non-string value 400 BAD_PALETTE, nothing changes); a guest sets
// their own; the signed-in app renders it on <html data-palette> on the server (no flash), another person keeps theirs; the
// palette stylesheet is served; and the public site, help, the print page and a share link render no data-palette (default).
import assert from 'node:assert/strict'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
if (!base) throw new Error('Usage: node scripts/palette-probe.mjs <baseUrl>')
const run = Date.now().toString(36)

function client() {
  const jar = new Map()
  return async (path, { method = 'GET', body } = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) })
    for (const c of res.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0].split('='); if (k) jar.set(k.trim(), v.join('=')) }
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data, text }
  }
}
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual)})`) }
/** The data-palette attribute on the server-rendered <html> tag (null when absent). */
async function htmlPalette(c, path) {
  const r = await c(path)
  assert.equal(r.status, 200, `${path} answers 200 (got ${r.status})`)
  const tag = r.text.match(/<html[^>]*>/)?.[0]
  assert.ok(tag, `${path} has an <html> tag`)
  return tag.match(/\sdata-palette="([^"]*)"/)?.[1] ?? null
}
async function account(n) {
  const c = client()
  const r = await c('/api/auth/signup', { method: 'POST', body: { name: n, email: `${n.toLowerCase()}-${run}@palette-probe.test`, password: 'correct horse battery staple' } })
  assert.equal(r.status, 200, `signup ${n}: ${JSON.stringify(r.data)}`)
  const studio = (await c('/api/studios', { method: 'POST', body: { name: `${n} studio` } })).data
  assert.equal((await c('/api/projects', { method: 'POST', body: { auto_extract: true, name: `${n} world`, studio_id: studio.id } })).status, 200)
  return c
}

const ada = await account('Ada')
const bob = await account('Bob')

// A new account: the default, on the API and on the server-rendered app.
check('new account: /api/me palette', (await ada('/api/me')).data.user.palette, 'paper')
check('new account: SSR <html data-palette> on Home', await htmlPalette(ada, '/'), 'paper')

// Set, read, render.
check('signed out: PUT 401', (await client()('/api/account/palette', { method: 'PUT', body: { palette: 'classic' } })).status, 401)
const put = await ada('/api/account/palette', { method: 'PUT', body: { palette: 'classic' } })
check('PUT classic', [put.status, put.data.palette], [200, 'classic'])
check('/api/me says classic', (await ada('/api/me')).data.user.palette, 'classic')
for (const path of ['/', '/review', '/canon', '/conflicts', '/settings/profile']) check(`SSR ${path} <html data-palette>`, await htmlPalette(ada, path), 'classic')
check('another person keeps theirs (API)', (await bob('/api/me')).data.user.palette, 'paper')
check('another person keeps theirs (SSR)', await htmlPalette(bob, '/'), 'paper')

// Unknown values are refused and change nothing.
for (const bad of ['neon', 'Classic', '', 3, null]) {
  const r = await ada('/api/account/palette', { method: 'PUT', body: { palette: bad } })
  check(`PUT ${JSON.stringify(bad)} refused`, [r.status, r.data.statusMessage ?? r.data.message], [400, 'BAD_PALETTE'])
}
check('after refusals: still classic', (await ada('/api/me')).data.user.palette, 'classic')

// The palette stylesheet reaches the page.
{
  const html = (await ada('/')).text
  const css = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map(m => m[1])
  const inline = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n')
  const sheets = inline + (await Promise.all(css.map(h => fetch(new URL(h, base)).then(r => r.text())))).join('\n')
  for (const id of ['classic', 'harbour', 'contrast']) check(`stylesheet has the ${id} rule`, sheets.includes(`[data-palette=${id}]`), true)
  check('palette rules sit inside @supports (light-dark())', /@supports\s*\(color:\s*light-dark\(#000,\s*#fff\)\)\s*\{/.test(sheets), true)
}

// The browser's theme-color follows the palette in the signed-in app (and is Paper's elsewhere).
const themeColors = async (c, path) => [...(await c(path)).text.matchAll(/<meta[^>]*name="theme-color"[^>]*>/g)].map(m => [m[0].match(/content="([^"]*)"/)?.[1], m[0].match(/media="([^"]*)"/)?.[1]])
check('classic app: theme-color per scheme', await themeColors(ada, '/review'), [['#f2f3f5', '(prefers-color-scheme: light)'], ['#111214', '(prefers-color-scheme: dark)']])
check('classic person, public page: theme-color is Paper\'s', await themeColors(ada, '/pricing'), [['#fff8ef', '(prefers-color-scheme: light)'], ['#261c30', '(prefers-color-scheme: dark)']])
check('paper person, app: theme-color is Paper\'s', await themeColors(bob, '/review'), [['#fff8ef', '(prefers-color-scheme: light)'], ['#261c30', '(prefers-color-scheme: dark)']])

// Scope fences: everything that isn't the signed-in app keeps the default (no attribute), even for a signed-in person.
for (const path of ['/pricing', '/features', '/changelog', '/help', '/help/profile', '/export/print']) check(`signed in, ${path}: no data-palette`, await htmlPalette(ada, path), null)
check('signed out, Home (the landing): no data-palette', await htmlPalette(client(), '/'), null)
const share = await ada('/api/shares', { method: 'POST', body: { name: 'Palette probe', days: 7, options: {} } })
assert.equal(share.status, 200, JSON.stringify(share.data))
check('share link page (signed in as the palette owner): no data-palette', await htmlPalette(ada, `/share/${share.data.token}`), null)
check('share link page (signed out): no data-palette', await htmlPalette(client(), `/share/${share.data.token}`), null)

// A guest ("Try the demo") sets their own.
const guest = client()
check('guest created', (await guest('/api/auth/guest', { method: 'POST' })).status, 200)
check('guest: default', (await guest('/api/me')).data.user.palette, 'paper')
check('guest: PUT contrast', (await guest('/api/account/palette', { method: 'PUT', body: { palette: 'contrast' } })).status, 200)
check('guest: SSR <html data-palette>', await htmlPalette(guest, '/'), 'contrast')
check('Ada unchanged by the guest', (await ada('/api/me')).data.user.palette, 'classic')

console.log('\npalette probe passed')
