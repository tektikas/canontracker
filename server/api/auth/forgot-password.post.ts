// Public: request a password reset link by e-mail. Always answers 200 { ok: true } for any valid address, without waiting
// for the mail (server/utils/password-reset.ts). 10 requests per 10 minutes per IP, like waitlist.
const perIp = fixedWindow(10, 600_000, 10_000)

export default defineEventHandler(async (event) => {
  const wait = perIp(clientIp(event))
  if (wait) throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many requests from this network. Try again in ${Math.ceil(wait / 60_000)} min.`, data: { code: 'TOO_MANY_REQUESTS' } })
  const body = await readObject<{ email?: string }>(event)
  return requestPasswordReset(event, body.email)
})
