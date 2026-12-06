// Offline self-check for "What's new" (card c126): the release list's merge rules (shared/utils/releases.ts) and the per-person
// seen mark (server/utils/whats-new.ts) on a real database file, including the column's first-time baseline in useDb().
// Run: node scripts/whats-new-check.ts
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  RELEASES, groupByDate, keysThrough, latestReleaseKey, mergeReleases, NEWS_LIMIT, previousReleaseKey, recentReleases, releaseDateLabel,
  releasesAfter, type Release,
} from '../shared/utils/releases.ts'

// 1. The shipped list obeys its own rules.
assert.ok(RELEASES.length >= 2, 'a newest release and a baseline below it')
assert.equal(new Set(RELEASES.map(r => r.version)).size, RELEASES.length, 'release keys are unique')
assert.equal(RELEASES.at(-1)!.items.length, 0, 'the oldest entry is the baseline: no lines')
const launch = RELEASES[0]!
// The first release with lines (just above the baseline) was the launch list: 8-15 lines. Later releases: 1-15 lines each.
const first = RELEASES.at(-2)!
assert.ok(first.items.length >= 8 && first.items.length <= 15, `the first release has 8-15 lines (${first.items.length})`)
for (const r of RELEASES.slice(0, -2)) assert.ok(r.items.length >= 1 && r.items.length <= 15, `${r.version} has 1-15 lines (${r.items.length})`)
for (const r of RELEASES) {
  assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/, `${r.version} has a YYYY-MM-DD date`)
  for (const i of r.items) {
    assert.ok(i.title.length > 0 && i.title.length <= 40, `title length: ${i.title}`)
    assert.ok(i.text.length > 0 && i.text.length <= 140, `text length (one short sentence, two at most; ≤ 140): ${i.title}`)
    // User-facing: no card ids, no model names, no internal jargon.
    assert.doesNotMatch(`${i.title} ${i.text}`, /\bc\d{2,3}\b|muse|spark|llama|\bMCP\b|aiproxy|secret-store|sqlite|nitro|wallet|webhook/i, `plain language: ${i.title}`)
  }
}
for (let n = 1; n < RELEASES.length; n++) assert.ok(RELEASES[n - 1]!.date >= RELEASES[n]!.date, 'newest first')
assert.equal(previousReleaseKey(), RELEASES[1]!.version)
assert.equal(latestReleaseKey(), launch.version)
console.log('ok  the shipped list: unique keys, baseline last, plain lines (8-15 in the first release, 1-15 after)')

// 2. Merge rules, on a synthetic list.
const item = (t: string) => ({ title: t, text: `${t} text` })
const list: Release[] = [
  { version: '3', date: '2026-12-03', items: ['a1', 'a2', 'a3', 'a4'].map(item) },
  { version: '2', date: '2026-12-02', items: ['b1', 'b2', 'b3'].map(item) },
  { version: '1', date: '2026-12-01', items: ['c1', 'c2'].map(item) },
  { version: '0', date: '2026-11-01', items: [] },
]
assert.deepEqual(releasesAfter('2', list).map(r => r.version), ['3'], 'only releases newer than the mark')
assert.deepEqual(releasesAfter('3', list), [], 'the newest seen: nothing')
assert.deepEqual(releasesAfter(null, list), [], 'no mark: nothing (unseenNews baselines it)')
assert.deepEqual(releasesAfter('nope', list), [], 'unknown mark: nothing')
const merged = mergeReleases(releasesAfter('0', list))
assert.equal(merged.total, 9)
assert.equal(merged.items.length, NEWS_LIMIT, 'at most 5 lines first')
assert.deepEqual(merged.items.map(i => i.title), ['a1', 'a2', 'a3', 'a4', 'b1'], 'newest release first, release order kept')
assert.deepEqual(merged.more.map(i => i.title), ['b2', 'b3', 'c1', 'c2'], 'the rest behind See all')
assert.equal(merged.latest, '3', 'the dialog marks the newest key it showed')
assert.deepEqual(mergeReleases([]), { items: [], more: [], total: 0, latest: null })
assert.deepEqual(groupByDate(merged.items).map(g => [g.date, g.items.length]), [['2026-12-03', 4], ['2026-12-02', 1]], 'one heading per release day')
assert.deepEqual(recentReleases(list, 2).map(r => r.version), ['3', '2'], 'the menu view: recent releases')
assert.deepEqual(recentReleases(list, 10).map(r => r.version), ['3', '2', '1'], 'the menu view skips an empty baseline')
assert.deepEqual(keysThrough('2', list), ['3', '2'])
assert.equal(keysThrough('nope', list), null)
assert.equal(releaseDateLabel('2026-12-01'), '1 Dec 2026')
console.log('ok  merge: newest first, 5 + See all, one heading per day, recent view')

// 3. The seen mark, on a real database file in a temp working directory (useDb opens ./.data/storybible.db).
const dir = mkdtempSync(join(tmpdir(), 'whats-new-check-'))
mkdirSync(join(dir, '.data'))
process.chdir(dir)
// A database as production has it before this card: the real SCHEMA at the current version, users without the column.
const { SCHEMA_VERSION } = await import('../server/utils/db.ts')
const schema = readFileSync(new URL('../server/utils/db.ts', import.meta.url), 'utf8').match(/const SCHEMA = `([\s\S]*?)`/)![1]!
const legacy = new DatabaseSync(join(dir, '.data/storybible.db'))
legacy.exec(schema)
legacy.exec('alter table users add column guest integer not null default 0')
legacy.exec(`pragma user_version = ${SCHEMA_VERSION}`)
const at = new Date().toISOString()
legacy.prepare('insert into users (id, email, name, password_hash, created_at, guest) values (?, ?, ?, ?, ?, ?)').run('usr_old', 'old@example.test', 'Old', 'x', at, 0)
legacy.prepare('insert into users (id, email, name, password_hash, created_at, guest) values (?, ?, ?, ?, ?, ?)').run('usr_guest', 'g@demo.invalid', 'Guest', 'guest', at, 1)
// A trigger makes the one-time baseline update fail, to prove the column and the baseline are one transaction.
legacy.exec("create trigger boom before update on users begin select raise(abort, 'boom'); end")
legacy.close()

// Nitro auto-imports the real ones in the server: stand-ins for the two globals db.ts and whats-new.ts read.
Object.assign(globalThis, { INTERRUPTED: 'Interrupted by a restart', createError: (o: { message: string }) => Object.assign(new Error(o.message), o) })
const { useDb } = await import('../server/utils/db.ts')
// First open with a failing baseline: useDb throws and the column must not exist (rolled back), so the next open still baselines.
assert.throws(() => useDb(), /boom/, 'a failing baseline fails the open')
const probe = new DatabaseSync(join(dir, '.data/storybible.db'))
assert.equal((probe.prepare('pragma table_info(users)').all() as { name: string }[]).some(c => c.name === 'last_seen_release'), false, 'no column without its baseline (one transaction)')
probe.exec('drop trigger boom')
probe.close()
console.log('ok  migration is atomic: a failed baseline rolls the column back')
Object.assign(globalThis, { useDb })
const { unseenNews, recentNews, markNewsSeen } = await import('../server/utils/whats-new.ts')
const db = useDb()
const seen = (id: string) => (db.prepare('select last_seen_release s from users where id = ?').get(id) as { s: string | null }).s

// The column's first-time baseline: an account that existed starts one release back, a demo guest at the newest.
assert.equal(seen('usr_old'), previousReleaseKey(), 'an existing account starts one release back')
assert.equal(seen('usr_guest'), latestReleaseKey(), 'an existing demo guest starts at the newest')
console.log('ok  migration: existing accounts one release back, guests at the newest')

// An existing account sees the newest release once, in full (up to 5 + the rest).
let n = unseenNews('usr_old')
assert.equal(n.total, launch.items.length)
assert.equal(n.items.length, Math.min(NEWS_LIMIT, launch.items.length))
assert.equal(n.more.length, Math.max(0, launch.items.length - NEWS_LIMIT))
assert.equal(n.latest, latestReleaseKey())
assert.equal(seen('usr_old'), previousReleaseKey(), 'reading does not mark anything seen')
assert.equal(recentNews().total > 0, true, 'the menu view lists releases')
assert.equal(seen('usr_old'), previousReleaseKey(), 'the menu view has no side effect')
assert.deepEqual(markNewsSeen('usr_old', n.latest), { ok: true, seen: latestReleaseKey() })
assert.equal(unseenNews('usr_old').total, 0, 'after closing it, nothing until the next release')

// A new account (the sign-up, guest and template inserts set the newest key) sees nothing.
db.prepare('insert into users (id, email, name, password_hash, created_at, last_seen_release) values (?, ?, ?, ?, ?, ?)').run('usr_new', 'new@example.test', 'New', 'x', at, latestReleaseKey())
assert.equal(unseenNews('usr_new').total, 0, 'a new account sees nothing')
assert.equal(unseenNews('usr_guest').total, 0, 'a guest sees nothing')

// Forward only: a stale tab cannot move the mark back; an unknown release is a 400.
assert.deepEqual(markNewsSeen('usr_new', previousReleaseKey()), { ok: true, seen: latestReleaseKey() }, 'an older release does not move the mark back')
assert.equal(seen('usr_new'), latestReleaseKey())
assert.throws(() => markNewsSeen('usr_new', 'nope'), /not known/)
assert.throws(() => markNewsSeen('usr_new', 7), /not known/)
assert.deepEqual(markNewsSeen('usr_new', undefined), { ok: true, seen: latestReleaseKey() }, 'no release means the newest')
db.prepare('update users set last_seen_release = ? where id = ?').run(previousReleaseKey(), 'usr_old')
assert.deepEqual(markNewsSeen('usr_old', undefined), { ok: true, seen: latestReleaseKey() }, 'forward from an older mark')
assert.equal(unseenNews('missing-user').total, 0, 'an unknown person gets nothing')
console.log('ok  seen mark: one dialog per release, forward only, unknown release refused')

// A null or unknown stored key is rebaselined on the first read, so the next release shows again.
db.prepare('insert into users (id, email, name, password_hash, created_at) values (?, ?, ?, ?, ?)').run('usr_null', 'null@example.test', 'Null', 'x', at)
assert.equal(seen('usr_null'), null)
assert.equal(unseenNews('usr_null').total, 0)
assert.equal(seen('usr_null'), latestReleaseKey(), 'a null mark is set to the newest')
db.prepare('update users set last_seen_release = ? where id = ?').run('renamed-before-it-shipped', 'usr_null')
assert.equal(unseenNews('usr_null').total, 0)
assert.equal(seen('usr_null'), latestReleaseKey(), 'a key no longer in the list is set to the newest')
console.log('ok  null and stale keys are rebaselined')

console.log('whats-new-check: ok')
