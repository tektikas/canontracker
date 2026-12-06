import { createHash, randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'
import { latestReleaseKey } from '../../shared/utils/releases.ts'

// Admin invites and account switches (card c133), for the operator's ops surface (server/utils/ops.ts): the REST routes under
// /api/ops/ and the tools on /ops/mcp call these same functions. Sign-up stays closed (NUXT_SIGNUP_OPEN); an invited address gets
// a real mail with a single-use, 7-day link to /join/<token>, sets its own password there and lands in the studio with the role.
// Only the sha256 of the link token is stored, and neither the token nor the link is ever returned, logged or audited.
// Every action is written to admin_audit (append-only): actor = the admin token's name, via = api | mcp (web for an acceptance).

export const INVITE_TTL_MS = 7 * 24 * 3_600_000
export const INVITE_MAILS_PER_HOUR = 3
export type Via = 'api' | 'mcp' | 'web'
export interface AdminCtx { event: H3Event, actor: OpsActor, via: Via }
type MailResult = 'sent' | 'failed' | 'none'

interface InviteRow {
  id: string, email: string, name: string | null, studio_id: string | null, new_studio_name: string | null, role: Role, token_hash: string,
  created_by: string, created_at: string, expires_at: string, mailed_at: string | null, accepted_at: string | null, accepted_by: string | null, revoked_at: string | null
}

const fail = (statusCode: number, code: string, message: string) => createError({ statusCode, statusMessage: code, message, data: { code } })
const bad = (message: string) => fail(400, 'BAD_INPUT', message)
const hashInviteToken = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')
const newToken = () => randomBytes(32).toString('base64url')
const record = (o: Record<string, unknown>) => (o && typeof o === 'object' && !Array.isArray(o) ? o : {})

/** Appends one admin_audit row. Never pass a token or a link in detail. */
export function adminAudit(o: { actor: string, via: Via, ip: string | null, action: string, email: string | null, detail?: Record<string, unknown> }) {
  useDb().prepare('insert into admin_audit (id, at, actor, via, ip, action, target_email, detail) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(newId('adm'), now(), o.actor, o.via, o.ip, o.action, o.email, JSON.stringify(o.detail ?? {}))
}
const auditCtx = (c: AdminCtx, action: string, email: string, detail: Record<string, unknown>) =>
  adminAudit({ actor: c.actor.actor, via: c.via, ip: c.actor.ip, action, email, detail })

const emailOf = (v: unknown) => cleanEmail(v)
const optionalName = (v: unknown) => (v === undefined || v === null || (typeof v === 'string' && !v.trim()) ? null : cleanName(v, 'name'))

/** A studio a guest or the demo template owns or belongs to: never a target for an admin invite. */
export const demoStudio = (studioId: string) => !!useDb().prepare(`select 1 from studios s where s.id = ?1 and (
  exists (select 1 from users u where u.id = s.created_by and (u.guest = 1 or u.email like '%.invalid'))
  or exists (select 1 from memberships m join users u on u.id = m.user_id where m.studio_id = s.id and (u.guest = 1 or u.email like '%.invalid')))`).get(studioId)

/** Unused, unrevoked invites for an address, newest first (open and expired alike). */
const unusedInvites = (email: string) => useDb().prepare(`select * from user_invites where email = ? and accepted_at is null and revoked_at is null
  order by created_at desc, rowid desc`).all(email) as unknown as InviteRow[]
const isOpen = (i: InviteRow) => i.expires_at > now()

const studioName = (id: string | null) => (id ? (useDb().prepare('select name from studios where id = ?').get(id) as { name: string } | undefined)?.name ?? null : null)
const studioOut = (i: Pick<InviteRow, 'studio_id' | 'new_studio_name'>) => (i.studio_id
  ? { id: i.studio_id, name: studioName(i.studio_id), new: false }
  : { id: null, name: i.new_studio_name, new: true })

const inviterOf = (createdBy: string) => inviterName({ actor: createdBy, named: createdBy !== SHARED_ACTOR })

async function mailInvite(c: AdminCtx, i: Pick<InviteRow, 'id' | 'email' | 'name' | 'studio_id' | 'new_studio_name' | 'role' | 'expires_at'>, token: string): Promise<MailResult> {
  const s = studioOut(i)
  const mail = await sendAdminInvite(c.event, i.email, { name: i.name, inviter: inviterName(c.actor), studio: s.name ?? 'your studio', newStudio: s.new, role: i.role, token, expires: i.expires_at })
  if (mail === 'sent') useDb().prepare('update user_invites set mailed_at = ? where id = ?').run(now(), i.id)
  return mail
}

/**
 * Invites a new user. studio: { id } joins an existing studio with `role` (viewer | editor | admin | owner, default editor);
 * { new: name } makes a new studio the person owns. Refuses an address with an account (409 EMAIL_TAKEN), one with a pending
 * invite (409 INVITE_PENDING), an unknown studio (404), a guest's or the demo template's studio (400 BAD_STUDIO) and a studio
 * with no free seat (409 SEAT_LIMIT, the studio invite rule). A failed mail keeps the invite (resend retries).
 */
export async function inviteUser(c: AdminCtx, input: Record<string, unknown>) {
  const o = record(input)
  const email = emailOf(o.email)
  const name = optionalName(o.name)
  const st = o.studio
  if (!st || typeof st !== 'object' || Array.isArray(st)) throw bad('Give studio as {"id":"std_…"} for an existing studio or {"new":"Studio name"} for a new one.')
  const { id: rawId, new: rawNew } = st as { id?: unknown, new?: unknown }
  const hasId = typeof rawId === 'string' && rawId.trim() !== ''
  const hasNew = rawNew !== undefined && rawNew !== null && rawNew !== ''
  if (hasId === hasNew) throw bad('Give exactly one of studio.id (an existing studio) or studio.new (a new studio’s name).')
  const studioId = hasId ? (rawId as string).trim() : null
  const newStudio = hasNew ? cleanName(rawNew, 'studio name') : null
  let role: Role = 'owner'
  if (studioId) {
    if (o.role !== undefined && o.role !== null && !ROLES.includes(o.role as Role)) throw bad(`role must be one of ${ROLES.join(', ')}.`)
    role = (o.role as Role | undefined) ?? 'editor'
  }
  const db = useDb()
  const token = newToken()
  const id = newId('uin')
  const at = new Date()
  const expires = new Date(at.getTime() + INVITE_TTL_MS).toISOString()
  // Checks and insert in one transaction: two calls for the same address can't both pass the pending check.
  tx(() => {
    if (db.prepare('select 1 from users where email = ?').get(email)) throw fail(409, 'EMAIL_TAKEN', 'An account with this e-mail already exists. Inviting existing accounts into studios isn’t available here.')
    if (unusedInvites(email).some(isOpen)) throw fail(409, 'INVITE_PENDING', 'This e-mail already has a pending invite. Use resend_invite to mail it again, or revoke_invite first.')
    if (studioId) {
      if (!db.prepare('select 1 from studios where id = ?').get(studioId)) throw fail(404, 'NOT_FOUND', 'Studio not found.')
      if (demoStudio(studioId)) throw fail(400, 'BAD_STUDIO', 'That is a demo studio (Try the demo). Invite into a real studio, or make a new one.')
      assertSeatForInvite(studioId)
    }
    db.prepare(`insert into user_invites (id, email, name, studio_id, new_studio_name, role, token_hash, created_by, created_at, expires_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, email, name, studioId, newStudio, role, hashInviteToken(token), c.actor.actor, at.toISOString(), expires)
  })
  const invite = { id, email, name, studio_id: studioId, new_studio_name: newStudio, role, expires_at: expires }
  const mail = await mailInvite(c, invite, token)
  const studio = studioOut(invite)
  auditCtx(c, 'invite.created', email, { invite_id: id, studio_id: studio.id, studio_name: studio.name, new_studio: studio.new, role, mail })
  return { id, email, name, studio, role, expires_at: expires, status: 'invited' as const, mail }
}

/** Mails a fresh link for the newest open or expired (unused, unrevoked) invite: a new token and 7 days; the old link stops working. */
export async function resendInvite(c: AdminCtx, input: Record<string, unknown>) {
  const email = emailOf(record(input).email)
  const db = useDb()
  const token = newToken()
  const expires = new Date(Date.now() + INVITE_TTL_MS).toISOString()
  let invite!: InviteRow
  tx(() => {
    const found = unusedInvites(email)[0]
    if (!found) throw fail(404, 'NOT_FOUND', 'No open or expired invite for this e-mail. Use invite_user to make one.')
    if (db.prepare('select 1 from users where email = ?').get(email)) throw fail(409, 'EMAIL_TAKEN', 'This e-mail has an account by now, so the invite can’t be used. Revoke it.')
    const since = new Date(Date.now() - 3_600_000).toISOString()
    const sent = (db.prepare(`select count(*) n from admin_audit where target_email = ? and action in ('invite.created', 'invite.resent') and at > ?`).get(email, since) as { n: number }).n
    if (sent >= INVITE_MAILS_PER_HOUR) throw fail(409, 'TOO_MANY_MAILS', `This address got ${INVITE_MAILS_PER_HOUR} invite mails in the last hour. Try again later.`)
    // An expired invite no longer holds a seat: reviving it needs one free, like a new invite.
    if (found.studio_id && !isOpen(found)) assertSeatForInvite(found.studio_id)
    db.prepare('update user_invites set token_hash = ?, expires_at = ? where id = ?').run(hashInviteToken(token), expires, found.id)
    invite = { ...found, expires_at: expires }
  })
  const mail = await mailInvite(c, invite, token)
  const studio = studioOut(invite)
  auditCtx(c, 'invite.resent', email, { invite_id: invite.id, studio_id: studio.id, studio_name: studio.name, new_studio: studio.new, role: invite.role, mail })
  return { id: invite.id, email, name: invite.name, studio, role: invite.role, expires_at: expires, status: 'invited' as const, mail }
}

/** Revokes every unused invite of the address (open or expired), so neither its link nor a resend can use it. */
export function revokeInvite(c: AdminCtx, input: Record<string, unknown>) {
  const email = emailOf(record(input).email)
  const db = useDb()
  const rows = unusedInvites(email)
  if (!rows.length) throw fail(404, 'NOT_FOUND', 'No open invite for this e-mail.')
  const at = now()
  const n = db.prepare('update user_invites set revoked_at = ? where email = ? and accepted_at is null and revoked_at is null').run(at, email).changes
  const s = studioOut(rows[0]!)
  auditCtx(c, 'invite.revoked', email, { invite_ids: rows.map(r => r.id), studio_id: s.id, studio_name: s.name, new_studio: s.new, role: rows[0]!.role })
  return { email, revoked: Number(n), revoked_at: at }
}

/** Disables or enables an account. Disabled: log-in refused, its sessions and API tokens stop at the next request. Never deletes. */
export function setDisabled(c: AdminCtx, input: Record<string, unknown>, disabled: boolean) {
  const email = emailOf(record(input).email)
  const db = useDb()
  const user = db.prepare(`select id, email, disabled_at from users where email = ? and guest = 0 and email not like '%.invalid'`).get(email) as { id: string, email: string, disabled_at: string | null } | undefined
  if (!user) throw fail(404, 'NOT_FOUND', 'No account with this e-mail.')
  const at = disabled ? (user.disabled_at ?? now()) : null
  db.prepare('update users set disabled_at = ? where id = ?').run(at, user.id)
  auditCtx(c, disabled ? 'user.disabled' : 'user.enabled', email, { user_id: user.id, was: user.disabled_at ? 'disabled' : 'active' })
  return { email, status: disabled ? 'disabled' as const : 'active' as const, disabled_at: at }
}

// ---------- Lists ----------
export const ADMIN_PAGE = { default: 50, max: 200 }
const limitOf = (v: unknown) => {
  const n = v === undefined || v === null || v === '' ? ADMIN_PAGE.default : Number(v)
  if (!Number.isInteger(n) || n < 1 || n > ADMIN_PAGE.max) throw bad(`limit must be a whole number from 1 to ${ADMIN_PAGE.max}.`)
  return n
}
const cursorOf = (v: unknown): [string, string] | null => {
  if (v === undefined || v === null || v === '') return null
  try {
    const c = typeof v === 'string' ? JSON.parse(Buffer.from(v, 'base64url').toString('utf8')) : null
    if (Array.isArray(c) && typeof c[0] === 'string' && typeof c[1] === 'string') return [c[0], c[1]]
  } catch {}
  throw bad('cursor is not one this API returned. Start again without it.')
}
const cursorFor = (created: string, id: string) => Buffer.from(JSON.stringify([created, id])).toString('base64url')

export type UserStatus = 'active' | 'disabled' | 'invited' | 'invite_expired'
export interface AdminUserEntry { email: string, name: string | null, status: UserStatus, created_at: string, studios: { id: string | null, name: string | null, role: Role, new?: true }[], expires_at?: string }

/** Accounts and pending invites (unused, unrevoked, no account yet), newest first. Never guests or the demo template's users. */
export function listUsers(input: Record<string, unknown>): { users: AdminUserEntry[], next_cursor: string | null } {
  const o = record(input)
  const limit = limitOf(o.limit)
  const after = cursorOf(o.cursor)
  const where: string[] = []
  const args: (string | number)[] = []
  if (o.q !== undefined && o.q !== null && o.q !== '') {
    if (typeof o.q !== 'string' || o.q.length > 200) throw bad('q must be text of at most 200 characters.')
    const like = `%${o.q.trim().toLowerCase().replace(/[\\%_]/g, ch => `\\${ch}`)}%`
    where.push(`(lower(email) like ? escape '\\' or lower(coalesce(name, '')) like ? escape '\\')`)
    args.push(like, like)
  }
  if (after) {
    where.push('(created_at < ? or (created_at = ? and id < ?))')
    args.push(after[0], after[0], after[1])
  }
  const db = useDb()
  const rows = db.prepare(`select * from (
      select 'user' kind, u.id, u.email, u.name, u.created_at, u.disabled_at, null expires_at, null studio_id, null new_studio_name, null role
        from users u where u.guest = 0 and u.email not like '%.invalid'
      union all
      select 'invite', i.id, i.email, i.name, i.created_at, null, i.expires_at, i.studio_id, i.new_studio_name, i.role
        from user_invites i where i.accepted_at is null and i.revoked_at is null and not exists (select 1 from users u where u.email = i.email)
    ) ${where.length ? `where ${where.join(' and ')}` : ''} order by created_at desc, id desc limit ?`).all(...args, limit + 1) as unknown as
    { kind: 'user' | 'invite', id: string, email: string, name: string | null, created_at: string, disabled_at: string | null, expires_at: string | null, studio_id: string | null, new_studio_name: string | null, role: Role | null }[]
  const page = rows.slice(0, limit)
  const memberships = db.prepare('select s.id, s.name, m.role from memberships m join studios s on s.id = m.studio_id where m.user_id = ? order by m.created_at')
  const t = now()
  const users = page.map((r): AdminUserEntry => r.kind === 'user'
    ? { email: r.email, name: r.name, status: r.disabled_at ? 'disabled' : 'active', created_at: r.created_at, studios: memberships.all(r.id) as unknown as AdminUserEntry['studios'] }
    : {
        email: r.email, name: r.name, status: r.expires_at! > t ? 'invited' : 'invite_expired', created_at: r.created_at, expires_at: r.expires_at!,
        studios: [r.studio_id ? { id: r.studio_id, name: studioName(r.studio_id), role: r.role! } : { id: null, name: r.new_studio_name, role: 'owner', new: true }],
      })
  const last = page.at(-1)
  return { users, next_cursor: rows.length > limit && last ? cursorFor(last.created_at, last.id) : null }
}

/** admin_audit, newest first; optionally one address. */
export function listAdminAudit(input: Record<string, unknown>) {
  const o = record(input)
  const limit = limitOf(o.limit)
  const email = o.email === undefined || o.email === null || o.email === '' ? null : emailOf(o.email)
  const rows = useDb().prepare(`select id, at, actor, via, ip, action, target_email, detail from admin_audit ${email ? 'where target_email = ?' : ''}
    order by at desc, rowid desc limit ?`).all(...(email ? [email, limit] : [limit])) as { detail: string }[]
  return { entries: rows.map(r => ({ ...r, detail: JSON.parse(r.detail) as Record<string, unknown> })) }
}

// ---------- Join (public, /join/<token>) ----------
type JoinStatus = 'valid' | 'used' | 'expired' | 'revoked'
const JOIN_GONE: Record<Exclude<JoinStatus, 'valid'>, [string, string]> = {
  used: ['INVITE_USED', 'This invite link was already used. Log in instead, or ask the person who invited you for a new link.'],
  expired: ['INVITE_EXPIRED', 'This invite link has expired. Ask the person who invited you for a new link.'],
  revoked: ['INVITE_REVOKED', 'This invite link was withdrawn. Ask the person who invited you for a new link.'],
}
const statusOf = (i: InviteRow): JoinStatus => (i.revoked_at ? 'revoked' : i.accepted_at ? 'used' : i.expires_at <= now() ? 'expired' : 'valid')
const gone = (s: Exclude<JoinStatus, 'valid'>) => fail(410, JOIN_GONE[s][0], JOIN_GONE[s][1])

/** The invite behind a link, or 404 (unknown) / 410 (used, expired, revoked). Reads only. */
function openInvite(token: unknown) {
  const t = typeof token === 'string' ? token.trim() : ''
  const row = t.length >= 20 && t.length <= 200
    ? useDb().prepare('select * from user_invites where token_hash = ?').get(hashInviteToken(t)) as unknown as InviteRow | undefined
    : undefined
  if (!row) throw fail(404, 'NOT_FOUND', 'This invite link isn’t valid. It may have been copied only in part. Ask the person who invited you for a new link.')
  const status = statusOf(row)
  if (status !== 'valid') throw gone(status)
  return row
}

/** What the join page shows. Never consumes the link. */
export function joinInfo(token: unknown) {
  const i = openInvite(token)
  const s = studioOut(i)
  return { email: i.email, name: i.name, studio: s.name, new_studio: s.new, role: i.role, inviter: inviterOf(i.created_by), expires_at: i.expires_at, status: 'valid' as const }
}

/**
 * Creates the account from the link, in one transaction: the user (e-mail from the invite, confirmed by the link), the new studio
 * with them as owner or the membership in the existing one (seat checked again), the invite used up by a guarded update (so a
 * second tab, an expiry or a revoke in between loses). Then the session, admin_audit invite.accepted and the Free monthly AI allowance.
 */
export async function acceptJoin(event: H3Event, token: unknown, body: Record<string, unknown>) {
  const invite = openInvite(token)
  const name = cleanName(body.name, 'name')
  if (typeof body.password !== 'string' || body.password.length < MIN_PASSWORD)
    throw fail(400, 'WEAK_PASSWORD', `Use at least ${MIN_PASSWORD} characters for your password.`)
  const db = useDb()
  if (db.prepare('select 1 from users where email = ?').get(invite.email))
    throw fail(409, 'EMAIL_TAKEN', 'An account with this e-mail already exists. Log in instead.')
  const id = newId('usr')
  const hash = hashSecret(body.password)
  let studioId = invite.studio_id
  let projectId: string | null = null
  tx(() => {
    const at = now()
    db.prepare('insert into users (id, email, name, password_hash, created_at, last_seen_release, email_verified_at) values (?, ?, ?, ?, ?, ?, ?)')
      .run(id, invite.email, name, hash, at, latestReleaseKey(), at)
    const used = db.prepare('update user_invites set accepted_at = ?, accepted_by = ? where id = ? and accepted_at is null and revoked_at is null and expires_at > ?')
      .run(at, id, invite.id, at)
    if (!used.changes) {
      const current = db.prepare('select * from user_invites where id = ?').get(invite.id) as unknown as InviteRow
      const s = statusOf(current)
      throw gone(s === 'valid' ? 'used' : s)
    }
    if (studioId) {
      if (!db.prepare('select 1 from studios where id = ?').get(studioId)) throw fail(410, 'INVITE_EXPIRED', 'The studio of this invite no longer exists. Ask the person who invited you for a new link.')
      assertSeatForJoin(studioId)
      db.prepare('insert into memberships values (?, ?, ?, ?)').run(studioId, id, invite.role, at)
      // Land where the team is working, like sign-up with a studio invite: the studio's most recently active project.
      projectId = (db.prepare(`select p.id from projects p where p.studio_id = ?
        order by (select max(a.created_at) from audit_events a where a.project_id = p.id) desc nulls last, p.created_at limit 1`).get(studioId) as { id: string } | undefined)?.id ?? null
      if (projectId) db.prepare('update users set last_project_id = ? where id = ?').run(projectId, id)
    } else {
      studioId = newId('std')
      db.prepare('insert into studios (id, name, created_by, created_at) values (?, ?, ?, ?)').run(studioId, invite.new_studio_name ?? `${name}’s studio`, id, at)
      db.prepare(`insert into memberships values (?, ?, 'owner', ?)`).run(studioId, id, at)
    }
  })
  await signIn(event, { user: { id }, projectId })
  const s = studioOut({ studio_id: studioId, new_studio_name: null })
  adminAudit({ actor: invite.email, via: 'web', ip: clientIp(event), action: 'invite.accepted', email: invite.email,
    detail: { invite_id: invite.id, user_id: id, studio_id: studioId, studio_name: s.name, new_studio: !invite.studio_id, role: invite.role, invited_by: invite.created_by } })
  // The link proved the mailbox, as e-mail confirmation does: a Free studio they own turns on its monthly AI allowance now.
  const freeAi = startFreeAllowanceFor(id)
  return { id, name, email: invite.email, studio_id: studioId!, project_id: projectId, role: invite.role, free_ai: freeAi }
}

/**
 * Runs a /api/auth/join/<token> handler and answers every error itself, 5xx included, so none reaches h3/Nitro's error handler
 * (whose body repeats the request URL and whose log line prints it). A refusal (4xx) keeps its code and message; anything else
 * is a 500 with a generic message, logged and reported to Sentry with the link token replaced.
 */
export async function joinRoute<T>(event: H3Event, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    const err = e as { statusCode?: number, statusMessage?: string, message?: string, data?: unknown }
    const status = typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500
    setResponseHeader(event, 'cache-control', 'no-store')
    // Typed as the success shape: callers see an error status, so $fetch/useFetch treat this body as the error's data.
    if (status < 500) {
      setResponseStatus(event, status, err.statusMessage)
      return { error: true, statusCode: status, statusMessage: err.statusMessage, message: err.message, data: err.data } as never
    }
    const token = getRouterParam(event, 'token') ?? ''
    const hide = (t: unknown) => scrubTokenPaths(token ? String(t ?? '').replaceAll(token, '[token]') : String(t ?? ''))
    const safe = new Error(`join failed: ${hide(e instanceof Error ? e.message : e)}`)
    safe.stack = hide(e instanceof Error ? e.stack : safe.stack)
    console.error(`[join] ${event.method} /api/auth/join/[token] failed:`, safe.stack)
    try { useNitroApp().captureError?.(safe, { event, tags: ['join'] }) } catch { /* reporting must not change the answer */ }
    setResponseStatus(event, 500, 'JOIN_FAILED')
    return { error: true, statusCode: 500, statusMessage: 'JOIN_FAILED', message: 'Something went wrong on our side. Try again in a minute.', data: { code: 'JOIN_FAILED' } } as never
  }
}
