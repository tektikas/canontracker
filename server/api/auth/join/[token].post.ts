// Public (card c133): create the account from an admin invite link { name, password } and sign in. Works while sign-up is closed:
// the link is the permission. 100 per 10 minutes per IP, like sign-up (server/utils/admin-users.ts acceptJoin).
const joins = fixedWindow(100, 600_000, 10_000)

export default defineEventHandler(event => joinRoute(event, async () => {
  const wait = joins(clientIp(event))
  if (wait) throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many sign-ups from this network. Try again in ${Math.ceil(wait / 60_000)} min.` })
  return acceptJoin(event, getRouterParam(event, 'token'), await readObject(event))
}))
