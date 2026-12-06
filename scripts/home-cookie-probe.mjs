// GlitchTip issue 24 (staging, 4 Dec 2026): "TypeError: Cannot read properties of null (reading 'includes')" at
// app/components/GettingStarted.vue: the "Getting started hidden" cookie is the browser's, so it can hold anything (cleared to
// null, hand-edited, an older build's shape). Home must render for every value; only a list of keys counts as hidden.
// Usage: node scripts/home-cookie-probe.mjs <url>   (a throwaway guest: Try the demo)
import assert from 'node:assert/strict'

const base = process.argv[2]
if (!base) throw new Error('usage: node scripts/home-cookie-probe.mjs <url>')
const guest = await fetch(`${base}/api/auth/guest`, { method: 'POST' })
assert.equal(guest.status, 200, `guest ${guest.status}`)
const session = guest.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
const me = await (await fetch(`${base}/api/me`, { headers: { cookie: session } })).json()
const key = `${me.user.id}:${me.current.project.id}`

const cases = [
  ['no cookie', null],
  ['null', 'null'],
  ['an object', encodeURIComponent('{}')],
  ['a number', '5'],
  ['a string', encodeURIComponent('"x"')],
  ['a list with a non-string', encodeURIComponent(JSON.stringify([3, null]))],
  ['a list holding this project (hidden)', encodeURIComponent(JSON.stringify([key]))],
]
let n = 0
for (const [label, value] of cases) {
  const res = await fetch(`${base}/`, { headers: { cookie: value === null ? session : `${session}; sb-getting-started-hidden=${value}` } })
  const html = await res.text()
  assert.equal(res.status, 200, `Home with the cookie as ${label}: ${res.status} ${html.match(/includes is not a function|Cannot read properties of null[^<"]*/)?.[0] ?? ''}`)
  assert.doesNotMatch(html, /includes is not a function|Cannot read properties of null/, `Home with the cookie as ${label}: an error in the page`)
  const hidden = label.endsWith('(hidden)')
  assert.equal(/Getting started/.test(html), !hidden, `Home with the cookie as ${label}: Getting started ${hidden ? 'hidden' : 'shown'}`)
  console.log(`ok  Home renders with the cookie as ${label}${hidden ? ', Getting started hidden' : ', Getting started shown'}`)
  n++
}
console.log(`home-cookie-probe: all ${n} checks passed`)
