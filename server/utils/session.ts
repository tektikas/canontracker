import type { H3Event } from 'h3'
import { SESSION_MAX_AGE, SESSION_RENEW_AFTER } from '#shared/utils/session'

// `renewedAt` (ms) in the session data is when the sign-in was last confirmed: set by every sign-in and by /api/me at most
// once per SESSION_RENEW_AFTER. Every cookie write carries Max-Age 30 days (nuxt.config.ts), so writing the session again is
// all a renewal needs. A session without renewedAt was written before 5 Dec 2026 (no expiry, any age): it is kept and renewed
// on the next page load, never refused for its age — except when users.sessions_from is set (password reset or change), where
// a missing renewedAt or one <= sessions_from is treated as older and signed out.
export async function renewSession(event: H3Event, force = false, afterMs?: number) {
  const session = await getUserSession(event)
  if (!session.user) return
  const renewed = typeof session.renewedAt === 'number' ? session.renewedAt : 0
  if (!force && Date.now() - renewed < SESSION_RENEW_AFTER * 1000) return
  // The password may have changed since 0.session-age.ts let this request in. The cutoff is read again in the same synchronous
  // step that takes the new time: a session it signs out is never renewed, and a change after this step has a later cutoff.
  if (afterMs === undefined) {
    const row = useDb().prepare('select sessions_from from users where id = ?').get(session.user.id) as { sessions_from: string | null } | undefined
    if (sessionRevoked(session, row?.sessions_from)) return
  }
  const at = afterMs !== undefined ? Math.max(Date.now(), afterMs + 1) : Date.now()
  await setUserSession(event, { renewedAt: at })
}

/** Signed in, but not renewed for SESSION_MAX_AGE: the browser should have dropped the cookie; the server refuses it too. */
export const sessionIdleTooLong = (session: { user?: unknown, renewedAt?: unknown }) =>
  !!session.user && typeof session.renewedAt === 'number' && Date.now() - session.renewedAt > SESSION_MAX_AGE * 1000

/** Signed out by a password reset or change (users.sessions_from): missing renewedAt or renewedAt <= cutoff counts as older. */
export function sessionRevoked(session: { user?: unknown, renewedAt?: unknown }, sessionsFrom: string | null | undefined) {
  if (!session.user || !sessionsFrom) return false
  const cutoff = Date.parse(sessionsFrom)
  if (Number.isNaN(cutoff)) return false
  return typeof session.renewedAt !== 'number' || session.renewedAt <= cutoff
}

// Every way in (log-in, sign-up, guest, admin-invite join, password reset).
export async function signIn(event: H3Event, data: { user: { id: string }, projectId: string | null }, afterMs?: number) {
  let minMs = afterMs ?? 0
  if (afterMs === undefined) {
    const row = useDb().prepare('select sessions_from from users where id = ?').get(data.user.id) as { sessions_from: string | null } | undefined
    const parsed = row?.sessions_from ? Date.parse(row.sessions_from) : NaN
    if (!Number.isNaN(parsed)) minMs = parsed
  }
  const at = minMs ? Math.max(Date.now(), minMs + 1) : Date.now()
  await replaceUserSession(event, { ...data, loggedInAt: now(), renewedAt: at })
}
