// Confirms an e-mail from the link in the message. No session needed (the link opens on a phone), the token is the proof: random,
// stored as sha256, single use, 48 h. POST rather than GET so a mail scanner opening the link can't use it up.
const attempts = fixedWindow(30, 600_000, 10_000)

export default defineEventHandler(async (event) => {
  const wait = attempts(clientIp(event))
  if (wait) throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many tries. Try again in ${Math.ceil(wait / 60_000)} min.` })
  const body = await readObject<{ token?: string }>(event)
  const done = consumeVerification(typeof body.token === 'string' ? body.token.trim() : '')
  const u = useDb().prepare('select last_project_id from users where id = ?').get(done.user_id) as { last_project_id: string | null } | undefined
  auditAccount(done.user_id, u?.last_project_id ?? undefined, 'account.email_verified', { email: done.email })
  // A Free studio this person owns turns on its monthly AI allowance now, if this mailbox funds no other studio (server/utils/wallet.ts).
  const freeAi = startFreeAllowanceFor(done.user_id)
  return { verified: true, email: done.email, free_ai: freeAi }
})
