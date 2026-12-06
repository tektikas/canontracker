import { latestReleaseKey } from '../../../shared/utils/releases.ts'

// Sign-ups: 100 per 10 minutes per IP (bounds password hashing and account spam; high enough for a team on one office IP).
const signups = fixedWindow(100, 600_000, 10_000)

// With `invite` (a valid invite link's token) the new account joins that studio in the same transaction, as accept would.
// While sign-up is closed (NUXT_SIGNUP_OPEN=false, server/utils/waitlist.ts) that is the only way to create an account, and
// never with a link a guest made (403 INVITE_FROM_GUEST; guests can't make links either).
export default defineEventHandler(async (event) => {
  const body = await readObject<{ name?: string, email?: string, password?: string, invite?: string }>(event)
  const token = typeof body.invite === 'string' ? body.invite.trim() : ''
  if (!token) assertSignupOpen()
  const wait = signups(clientIp(event))
  if (wait) throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many sign-ups from this network. Try again in ${Math.ceil(wait / 60_000)} min.` })
  const invite = token ? findInvite(token) : null
  if (invite && invite.status !== 'valid')
    throw createError({ statusCode: 410, statusMessage: 'INVITE_' + invite.status.toUpperCase(), message: `This invite link was ${invite.status === 'used' ? 'already used' : invite.status}. Ask ${invite.created_by_name} for a new one.` })
  // A guest-made link (Try the demo is anonymous) is no way past closed sign-up, open or closed alike.
  if (invite?.created_by_guest) throw guestInviteRefused()
  const name = cleanName(body.name, 'name')
  const email = cleanEmail(body.email)
  if (typeof body.password !== 'string' || body.password.length < MIN_PASSWORD)
    throw createError({ statusCode: 400, statusMessage: 'WEAK_PASSWORD', message: `Use at least ${MIN_PASSWORD} characters for your password.` })
  const db = useDb()
  if (db.prepare('select 1 from users where email = ?').get(email))
    throw createError({ statusCode: 409, statusMessage: 'EMAIL_TAKEN', message: 'An account with this email already exists. Log in instead.' })
  const id = newId('usr')
  const hash = hashSecret(body.password)
  let projectId: string | null = null
  tx(() => {
    db.prepare('insert into users (id, email, name, password_hash, created_at, last_seen_release) values (?, ?, ?, ?, ?, ?)').run(id, email, name, hash, now(), latestReleaseKey())
    if (!invite) return
    if (inviteFromGuest(invite.id)) throw guestInviteRefused()
    assertSeatForJoin(invite.studio_id)
    // Single use: only the request that still finds the link open joins (another tab may have used it meanwhile).
    const used = db.prepare('update invites set accepted_by = ?, accepted_at = ? where id = ? and accepted_at is null and revoked_at is null').run(id, now(), invite.id)
    if (!used.changes) throw createError({ statusCode: 410, statusMessage: 'INVITE_USED', message: `This invite link was already used. Ask ${invite.created_by_name} for a new one.` })
    db.prepare('insert into memberships values (?, ?, ?, ?)').run(invite.studio_id, id, invite.role, now())
    // Land where the team is working, like accept: the studio's most recently active project.
    projectId = (db.prepare(`select p.id from projects p where p.studio_id = ?
      order by (select max(a.created_at) from audit_events a where a.project_id = p.id) desc nulls last, p.created_at limit 1`).get(invite.studio_id) as { id: string } | undefined)?.id ?? null
    if (projectId) db.prepare('update users set last_project_id = ? where id = ?').run(projectId, id)
  })
  await signIn(event, { user: { id }, projectId })
  // The confirmation mail never blocks or fails a sign-up: the banner's Resend covers a message that didn't go out.
  const mail = await sendVerification(event, { id, name, email })
  return { id, name, email, mail, ...(invite ? { studio_id: invite.studio_id, project_id: projectId } : {}) }
})
