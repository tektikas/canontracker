// Public: consume a password reset token (in the POST body, never the URL), set the new password and sign in.
const tries = fixedWindow(30, 600_000, 10_000)

export default defineEventHandler(async (event) => {
  const body = await readObject<{ token?: string, password?: string }>(event)
  return resetRoute(event, body.token, () => {
    const wait = tries(clientIp(event))
    if (wait) throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many tries. Try again in ${Math.ceil(wait / 60_000)} min.`, data: { code: 'TOO_MANY_REQUESTS' } })
    return completePasswordReset(event, body.token, body.password)
  })
})
