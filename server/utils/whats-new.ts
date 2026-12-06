import { keysThrough, latestReleaseKey, mergeReleases, recentReleases, releasesAfter, type News } from '../../shared/utils/releases.ts'

// "What's new" (card c126). Per person: users.last_seen_release is the newest release they have seen. Every insert into users
// sets it to the newest release (a new account sees nothing); when the column was first added, accounts that existed started one
// release back (useDb), so they see the newest release once. Releases live in shared/utils/releases.ts.

/**
 * The release lines this person has not seen, merged (newest first: the first 5 plus the rest). Reading never marks anything
 * seen, but it does write a baseline: a null mark, or one whose key is no longer in the list (a release renamed before it
 * shipped), is set to the newest release, like a new account. Left alone, such a key would show nothing forever.
 */
export function unseenNews(userId: string): News {
  const db = useDb()
  const row = db.prepare('select last_seen_release seen from users where id = ?').get(userId) as { seen: string | null } | undefined
  if (row && (row.seen === null || !keysThrough(row.seen))) {
    // Guarded on the value read, so a mark written in between is not overwritten.
    db.prepare(`update users set last_seen_release = ? where id = ? and last_seen_release is ?`).run(latestReleaseKey(), userId, row.seen)
  }
  return mergeReleases(releasesAfter(row?.seen ?? null))
}

/** The menu's "What's new": the recent releases, seen or not. No side effects. */
export const recentNews = (): News => mergeReleases(recentReleases())

/**
 * The dialog was closed: this person has seen everything up to `release` (the newest key it showed; default the newest).
 * Only forward: a stale tab cannot move the mark back to an older release.
 */
export function markNewsSeen(userId: string, release: unknown) {
  const key = release === undefined || release === null ? latestReleaseKey() : release
  const upTo = typeof key === 'string' ? keysThrough(key) : null
  if (typeof key !== 'string' || !upTo) throw createError({ statusCode: 400, statusMessage: 'BAD_RELEASE', message: 'That release is not known.' })
  const db = useDb()
  const row = db.prepare('select last_seen_release seen from users where id = ?').get(userId) as { seen: string | null } | undefined
  // Forward only: keep the mark when it is already this release or a newer one (keysThrough lists the key and every newer one).
  const current = row?.seen ?? null
  const keep = current !== null && upTo.includes(current)
  if (row && !keep) db.prepare('update users set last_seen_release = ? where id = ?').run(key, userId)
  return { ok: true, seen: keep ? current : key }
}
