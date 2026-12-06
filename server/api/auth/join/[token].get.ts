// Public (card c133): what an admin invite link is for, so /join/<token> can show it. Never consumes the link.
// Unknown 404; used / expired / revoked 410 INVITE_USED | INVITE_EXPIRED | INVITE_REVOKED (server/utils/admin-users.ts).
const looks = fixedWindow(60, 60_000, 10_000)

export default defineEventHandler(event => joinRoute(event, () => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const wait = looks(clientIp(event))
  if (wait) throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many tries. Try again in ${Math.ceil(wait / 1000)} s.` })
  return joinInfo(getRouterParam(event, 'token'))
}))
