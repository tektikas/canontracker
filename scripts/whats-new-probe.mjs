// "What's new" probe against a running server: node scripts/whats-new-probe.mjs <baseUrl> <server .data/storybible.db>
// A fresh account sees nothing; an account whose last_seen_release is one release back sees the newest release once, five lines
// first and the rest behind See all; reading and the menu view (?recent=1) never mark anything seen; closing it moves the mark
// forward only; marks are per person; demo guests start at the newest; /changelog prints the same lines. Throwaway accounts.
// The database is opened only to set an old (or null, or unknown) mark, the one thing the app itself can't do on demand.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { RELEASES } from '../shared/utils/releases.ts'

const base = process.argv[2] ?? 'http://localhost:3000'
const dbPath = process.argv[3]
assert.ok(dbPath, 'usage: node scripts/whats-new-probe.mjs <baseUrl> <path to the server’s .data/storybible.db>')
const run = Date.now().toString(36)
const ok = (label, extra = '') => console.log(`ok  ${label}${extra !== '' ? ` (${extra})` : ''}`)
const db = new DatabaseSync(dbPath, { timeout: 5000 })
const latest = RELEASES[0].version
const previous = RELEASES[1].version
const lines = RELEASES[0].items
// The menu view merges the recent releases that have lines (recentReleases), not only the newest.
const recentLines = RELEASES.filter(r => r.items.length).slice(0, 3).flatMap(r => r.items)

function client(ip = '10.0.0.1') {
  let cookie = ''
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, cookie }, body: body === undefined ? undefined : JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
async function account(name) {
  const c = client(`10.20.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`)
  const email = `${name.toLowerCase()}-${run}@probe.test`
  const r = await c('/api/auth/signup', { method: 'POST', body: { name: `${name} ${run}`, email, password: 'correct horse' } })
  assert.equal(r.status, 200, `signup ${name}`)
  return { c, email }
}
const mark = email => db.prepare('select last_seen_release s from users where email = ?').get(email).s
const setMark = (email, v) => db.prepare('update users set last_seen_release = ? where email = ?').run(v, email)

// 1. Signed out: refused.
const anon = client()
assert.equal((await anon('/api/account/whats-new')).status, 401)
assert.equal((await anon('/api/account/whats-new/seen', { method: 'POST', body: {} })).status, 401)
ok('signed out: 401 on both routes')

// 2. A fresh account sees nothing, and starts at the newest release.
const ada = await account('Ada')
assert.equal(mark(ada.email), latest, 'sign-up starts at the newest release')
let r = await ada.c('/api/account/whats-new')
assert.equal(r.status, 200)
assert.equal(r.data.total, 0, 'a fresh account sees nothing')
assert.deepEqual(r.data.items, [])
ok('fresh account: nothing to show, mark = newest release', latest)

// 3. The menu view: the recent releases, no side effects.
setMark(ada.email, previous)
r = await ada.c('/api/account/whats-new?recent=1')
assert.equal(r.status, 200)
assert.equal(r.data.total, recentLines.length, 'the menu view lists the recent releases')
assert.equal(mark(ada.email), previous, 'recent=1 does not mark anything seen')
assert.equal((await ada.c('/api/account/whats-new?recent=true')).data.total, recentLines.length, 'recent=true is the menu view')
assert.equal(mark(ada.email), previous, 'neither marks anything seen')
ok('recent=1 lists the release and changes nothing')

// 4. An account one release back sees the newest release once: up to 5 lines + the rest.
r = await ada.c('/api/account/whats-new')
assert.equal(r.data.total, lines.length)
assert.equal(r.data.items.length, Math.min(5, lines.length), 'up to five lines first')
assert.equal(r.data.more.length, Math.max(0, lines.length - 5), 'the rest behind See all')
assert.equal(r.data.latest, latest)
assert.equal(r.data.items[0].title, lines[0].title, 'newest line first')
assert.equal(mark(ada.email), previous, 'reading does not mark it seen')
assert.equal((await ada.c('/api/account/whats-new')).data.total, lines.length, 'still unseen until it is closed')
ok('one release back: five lines + See all, unseen until closed', `${lines.length} lines`)

// 5. Closing it marks it seen, for this person only; then nothing until the next release.
const bob = await account('Bob')
setMark(bob.email, previous)
r = await ada.c('/api/account/whats-new/seen', { method: 'POST', body: { release: latest } })
assert.equal(r.status, 200)
assert.deepEqual(r.data, { ok: true, seen: latest })
assert.equal((await ada.c('/api/account/whats-new')).data.total, 0, 'seen: nothing more')
assert.equal((await bob.c('/api/account/whats-new')).data.total, lines.length, 'another person still sees it')
assert.equal((await ada.c('/api/account/whats-new?recent=0')).data.total, 0, 'recent=0 is the unseen view (nothing left)')
assert.equal((await ada.c('/api/account/whats-new?recent=1')).data.total, recentLines.length, 'recent=1 still lists the release')
ok('closing marks it seen for that person only')

// 6. Forward only; unknown release and bad bodies are 400s; no release means the newest.
r = await ada.c('/api/account/whats-new/seen', { method: 'POST', body: { release: previous } })
assert.equal(r.status, 200)
assert.equal(r.data.seen, latest)
assert.equal(mark(ada.email), latest, 'an older release never moves the mark back')
for (const body of [{ release: 'no-such-release' }, { release: 7 }, { release: ['x'] }, [1], 'text']) {
  assert.equal((await ada.c('/api/account/whats-new/seen', { method: 'POST', body })).status, 400, `bad body ${JSON.stringify(body)}`)
}
r = await bob.c('/api/account/whats-new/seen', { method: 'POST', body: {} })
assert.equal(r.status, 200)
assert.equal(mark(bob.email), latest, 'no release = the newest')
ok('forward only; unknown release and bad bodies are 400')

// 7. A null or unknown stored mark is rebaselined on the first read (no pile of old news).
setMark(ada.email, null)
assert.equal((await ada.c('/api/account/whats-new')).data.total, 0)
assert.equal(mark(ada.email), latest, 'null is set to the newest')
setMark(ada.email, 'no-longer-in-the-list')
assert.equal((await ada.c('/api/account/whats-new')).data.total, 0)
assert.equal(mark(ada.email), latest, 'an unrecognised release key is set to the newest')
ok('null and unknown marks are rebaselined')

// 8. A demo guest starts at the newest too.
const guest = client('10.30.0.1')
assert.equal((await guest('/api/auth/guest', { method: 'POST' })).status, 200)
assert.equal((await guest('/api/account/whats-new')).data.total, 0, 'a guest sees nothing')
ok('guest: nothing to show')

// 9. The public changelog prints the same release lines (same wording) above the dated list.
const page = await (await fetch(`${base}/changelog`)).text()
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
assert.ok(page.includes(`Version ${latest}`), 'the changelog names the release')
for (const i of lines) assert.ok(page.includes(esc(i.title)) && page.includes(esc(i.text)), `the changelog has "${i.title}"`)
assert.ok(page.indexOf(esc(lines[0].title)) < page.indexOf('4 Nov 2026'), 'the release comes before the dated list')
ok('/changelog prints the same lines above the dated list')
db.close()
console.log('whats-new-probe: ok')
