// Changes the signed-in person's own password. Needs the current one. Sets users.sessions_from (signing out every other
// browser while keeping this one), revokes any open password-reset links, sends the security notice mail, and audits without
// ever logging either password.
export default defineEventHandler(async (event) => {
  const { user, session } = await requireUser(event)
  const body = await readObject<{ current?: string, next?: string }>(event)
  if (typeof body.current !== 'string' || !verifySecret(user.password_hash, body.current))
    throw createError({ statusCode: 403, statusMessage: 'WRONG_PASSWORD', message: 'Your current password isn’t right.' })
  if (typeof body.next !== 'string' || body.next.length < MIN_PASSWORD)
    throw createError({ statusCode: 400, statusMessage: 'WEAK_PASSWORD', message: `Use at least ${MIN_PASSWORD} characters for your new password.` })
  if (body.next === body.current)
    throw createError({ statusCode: 400, statusMessage: 'SAME_PASSWORD', message: 'Pick a password different from your current one.' })
  const hash = hashSecret(body.next)
  let atMs = 0
  tx(() => {
    atMs = Date.now()
    const atIso = new Date(atMs).toISOString()
    const db = useDb()
    db.prepare('update users set password_hash = ?, sessions_from = ? where id = ?').run(hash, atIso, user.id)
    db.prepare('update password_resets set revoked_at = ? where user_id = ? and used_at is null and revoked_at is null').run(atIso, user.id)
  })
  await renewSession(event, true, atMs)
  auditAccount(user.id, (session as { projectId?: string }).projectId, 'account.password_changed')
  queuePasswordChangedMail(event, user)
  return { ok: true }
})
