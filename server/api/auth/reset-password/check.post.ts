// Public: check whether a password reset token (in the POST body, never the URL) is valid. Read-only; never consumes it.
const looks = fixedWindow(60, 60_000, 10_000)

export default defineEventHandler(async (event) => {
  const body = await readObject<{ token?: string }>(event)
  return resetRoute(event, body.token, () => {
    const wait = looks(clientIp(event))
    if (wait) throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many tries. Try again in ${Math.ceil(wait / 1000)} s.`, data: { code: 'TOO_MANY_REQUESTS' } })
    return checkPasswordReset(body.token)
  })
})
