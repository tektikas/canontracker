import type { H3Event } from 'h3'
import { SESSION_MAX_AGE, SESSION_RENEW_AFTER } from '#shared/utils/session'

// `renewedAt` (ms) in the session data is when the sign-in was last confirmed: set by every sign-in and by /api/me at most
// once per SESSION_RENEW_AFTER. Every cookie write carries Max-Age 30 days (nuxt.config.ts), so writing the session again is
// all a renewal needs. A session without renewedAt was written before 5 Dec 2026 (no expiry, any age): it is kept and renewed
// on the next page load, never refused for its age.
export async function renewSession(event: H3Event, force = false) {
  const session = await getUserSession(event)
  if (!session.user) return
  const renewed = typeof session.renewedAt === 'number' ? session.renewedAt : 0
  if (!force && Date.now() - renewed < SESSION_RENEW_AFTER * 1000) return
  await setUserSession(event, { renewedAt: Date.now() })
}

/** Signed in, but not renewed for SESSION_MAX_AGE: the browser should have dropped the cookie; the server refuses it too. */
export const sessionIdleTooLong = (session: { user?: unknown, renewedAt?: unknown }) =>
  !!session.user && typeof session.renewedAt === 'number' && Date.now() - session.renewedAt > SESSION_MAX_AGE * 1000

// Every way in (log-in, sign-up, guest, admin-invite join).
export async function signIn(event: H3Event, data: { user: { id: string }, projectId: string | null }) {
  await setUserSession(event, { ...data, loggedInAt: now(), renewedAt: Date.now() })
}
