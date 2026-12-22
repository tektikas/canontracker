import { createHash, randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'

// Password reset by e-mail (task #804): 32 random bytes, sha256 stored only, single use, 1 hour.
// A newer request or any password change revokes older links of that person. Requesting a link never reveals whether an
// address has an account and never awaits mail delivery. Consuming a link runs in one `begin immediate` transaction with a
// guarded update, sets users.sessions_from (signing out every other browser), verifies email_verified_at and turns on a Free
// studio's monthly AI allowance, then signs this browser in after sessions_from.

export const RESET_TTL_MS = 3_600_000
export const RESET_SENDS_PER_HOUR = 3

const hashResetToken = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')
const fail = (statusCode: number, code: string, message: string) => createError({ statusCode, statusMessage: code, message, data: { code } })

interface ResetLookup {
  id: string
  user_id: string
  email: string
  created_at: string
  expires_at: string
  used_at: string | null
  revoked_at: string | null
  current_email: string
  user_name: string
  last_project_id: string | null
  guest: number
  disabled_at: string | null
}

/**
 * Requests a reset link for `rawEmail`. Always answers `{ ok: true }` for any syntactically valid address (real, unknown,
 * guest, template, *.invalid, disabled, or over the 3/hour account limit). Mail is queued after the answer so timing reveals
 * nothing; `account.password_reset_requested` is audited only when an eligible account actually gets a link.
 */
export function requestPasswordReset(event: H3Event, rawEmail: unknown) {
  const email = cleanEmail(rawEmail)
  const db = useDb()
  const user = db.prepare('select id, name, email, guest, disabled_at, last_project_id from users where email = ?').get(email) as
    { id: string, name: string, email: string, guest: number, disabled_at: string | null, last_project_id: string | null } | undefined
  if (!user || !hasMailbox(user) || user.disabled_at) return { ok: true }

  let token: string | null = null
  tx(() => {
    const since = new Date(Date.now() - 3_600_000).toISOString()
    const n = (db.prepare('select count(*) as n from password_resets where user_id = ? and created_at > ?').get(user.id, since) as { n: number }).n
    if (n >= RESET_SENDS_PER_HOUR) return
    const t = randomBytes(32).toString('base64url')
    const at = new Date()
    const atIso = at.toISOString()
    const expiresIso = new Date(at.getTime() + RESET_TTL_MS).toISOString()
    db.prepare('update password_resets set revoked_at = ? where user_id = ? and used_at is null and revoked_at is null').run(atIso, user.id)
    db.prepare('insert into password_resets (id, user_id, email, token_hash, created_at, expires_at) values (?, ?, ?, ?, ?, ?)')
      .run(newId('pwr'), user.id, user.email, hashResetToken(t), atIso, expiresIso)
    token = t
  })

  if (token) {
    auditAccount(user.id, user.last_project_id ?? projectsFor(user.id)[0]?.id, 'account.password_reset_requested')
    queuePasswordResetMail(event, user, token)
  }
  return { ok: true }
}

/** Read-only check of a reset token. Never consumes the link. */
function inspectResetToken(rawToken: unknown): ResetLookup {
  const t = typeof rawToken === 'string' ? rawToken.trim() : ''
  const row = t.length >= 20 && t.length <= 200
    ? useDb().prepare(`select r.*, u.email as current_email, u.name as user_name, u.last_project_id, u.guest, u.disabled_at
        from password_resets r join users u on u.id = r.user_id where r.token_hash = ?`).get(hashResetToken(t)) as unknown as ResetLookup | undefined
    : undefined
  if (!row) throw fail(404, 'INVALID_TOKEN', 'This reset link isn’t valid. Ask for a new one.')
  if (row.disabled_at) throw fail(403, 'ACCOUNT_DISABLED', ACCOUNT_DISABLED)
  if (!hasMailbox({ email: row.current_email, guest: row.guest })) throw fail(404, 'INVALID_TOKEN', 'This reset link isn’t valid. Ask for a new one.')
  if (row.used_at) throw fail(410, 'TOKEN_USED', 'This reset link was already used. Ask for a new one if you still need to reset your password.')
  if (row.revoked_at) throw fail(410, 'TOKEN_REPLACED', 'This reset link is no longer active because a newer link was sent or the password changed. Ask for a new one.')
  if (row.expires_at <= now()) throw fail(410, 'TOKEN_EXPIRED', 'This reset link has expired. Reset links work for one hour — ask for a new one.')
  if (row.email !== row.current_email) throw fail(410, 'TOKEN_OUTDATED', 'The e-mail on this account changed after this link was sent. Ask for a new one.')
  return row
}

/** Used by /reset-password/<token> on load so mail scanners opening the page never use up the link. */
export function checkPasswordReset(rawToken: unknown) {
  inspectResetToken(rawToken)
  return { valid: true }
}

/**
 * Consumes the reset token and sets the new password inside one `begin immediate` transaction:
 * - guarded update on password_resets (exactly one winner on parallel posts)
 * - guarded update on users (still same email, not disabled, not guest/*.invalid), setting sessions_from and email_verified_at
 * - signs this browser in after sessions_from, opens last_project_id (as login does), audits, turns on Free AI, queues notice mail.
 */
export async function completePasswordReset(event: H3Event, rawToken: unknown, rawPassword: unknown) {
  const row = inspectResetToken(rawToken)
  if (typeof rawPassword !== 'string' || rawPassword.length < MIN_PASSWORD)
    throw fail(400, 'WEAK_PASSWORD', `Use at least ${MIN_PASSWORD} characters for your new password.`)
  const hash = hashSecret(rawPassword)
  const db = useDb()
  let atMs = 0
  tx(() => {
    atMs = Date.now()
    const atIso = new Date(atMs).toISOString()
    const used = db.prepare('update password_resets set used_at = ? where id = ? and used_at is null and revoked_at is null and expires_at > ?')
      .run(atIso, row.id, atIso)
    if (!used.changes) {
      const cur = db.prepare('select used_at, revoked_at, expires_at from password_resets where id = ?').get(row.id) as
        { used_at: string | null, revoked_at: string | null, expires_at: string } | undefined
      if (cur?.revoked_at) throw fail(410, 'TOKEN_REPLACED', 'This reset link is no longer active because a newer link was sent or the password changed. Ask for a new one.')
      if (cur && cur.expires_at <= atIso) throw fail(410, 'TOKEN_EXPIRED', 'This reset link has expired. Reset links work for one hour — ask for a new one.')
      throw fail(410, 'TOKEN_USED', 'This reset link was already used. Ask for a new one if you still need to reset your password.')
    }
    const upd = db.prepare(`update users set password_hash = ?, sessions_from = ?, email_verified_at = coalesce(email_verified_at, ?)
      where id = ? and email = ? and disabled_at is null and guest = 0 and lower(email) not like '%.invalid'`)
      .run(hash, atIso, atIso, row.user_id, row.email)
    if (!upd.changes) {
      const u = db.prepare('select disabled_at from users where id = ?').get(row.user_id) as { disabled_at: string | null } | undefined
      if (u?.disabled_at) throw fail(403, 'ACCOUNT_DISABLED', ACCOUNT_DISABLED)
      throw fail(410, 'TOKEN_OUTDATED', 'The e-mail on this account changed after this link was sent. Ask for a new one.')
    }
    db.prepare('update password_resets set revoked_at = ? where user_id = ? and id != ? and used_at is null and revoked_at is null').run(atIso, row.user_id, row.id)
  })

  const projects = projectsFor(row.user_id)
  const project = projects.find(p => p.id === row.last_project_id) ?? projects[0]
  await signIn(event, { user: { id: row.user_id }, projectId: project?.id ?? null }, atMs)
  auditAccount(row.user_id, project?.id ?? row.last_project_id ?? undefined, 'account.password_reset')
  const freeAi = startFreeAllowanceFor(row.user_id)
  queuePasswordChangedMail(event, { id: row.user_id, name: row.user_name, email: row.email })
  return { ok: true, id: row.user_id, project_id: project?.id ?? null, free_ai: freeAi }
}

/**
 * Answers every error from /api/auth/reset-password* itself, 5xx included, so the token never reaches a response body, server
 * log or Sentry event (same pattern as joinRoute in server/utils/admin-users.ts).
 */
export async function resetRoute<T>(event: H3Event, rawToken: unknown, run: () => T | Promise<T>): Promise<T> {
  const token = typeof rawToken === 'string' ? rawToken.trim() : ''
  const hide = (t: unknown) => scrubTokenPaths(token ? String(t ?? '').replaceAll(token, '[token]') : String(t ?? ''))
  try {
    return await run()
  } catch (e) {
    const err = e as { statusCode?: number, statusMessage?: string, message?: string, data?: unknown }
    const status = typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500
    setResponseHeader(event, 'cache-control', 'no-store')
    if (status < 500) {
      setResponseStatus(event, status, err.statusMessage)
      return { error: true, statusCode: status, statusMessage: err.statusMessage, message: hide(err.message), data: err.data } as never
    }
    const safe = new Error(`reset-password failed: ${hide(e instanceof Error ? e.message : e)}`)
    safe.stack = hide(e instanceof Error ? e.stack : safe.stack)
    console.error(`[reset-password] ${event.method} ${event.path.split('?')[0]} failed:`, safe.stack)
    try { useNitroApp().captureError?.(safe, { event, tags: ['reset-password'] }) } catch { /* reporting must not change the answer */ }
    setResponseStatus(event, 500, 'RESET_FAILED')
    return { error: true, statusCode: 500, statusMessage: 'RESET_FAILED', message: 'Something went wrong on our side. Try again in a minute.', data: { code: 'RESET_FAILED' } } as never
  }
}
