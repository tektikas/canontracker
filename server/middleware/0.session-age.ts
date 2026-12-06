// Runs before access.ts (middleware run in file-name order): a session nobody has renewed for 30 days is signed out here, so
// every route sees it as signed out (server/utils/session.ts). Requests without the session cookie are untouched.
// h3's clearSession only drops its cached record: the next getUserSession would read the request's cookie again, so the cookie
// is also taken off this request.
export default defineEventHandler(async (event) => {
  const name = (useRuntimeConfig(event).session as { name?: string } | undefined)?.name || 'nuxt-session'
  if (!getCookie(event, name)) return
  if (!sessionIdleTooLong(await getUserSession(event))) return
  await clearUserSession(event)
  const rest = (event.node.req.headers.cookie ?? '').split(';').map(c => c.trim()).filter(c => c && c.split('=')[0]!.trim() !== name) // names trimmed as h3 (cookie-es) reads them
  if (rest.length) event.node.req.headers.cookie = rest.join('; ')
  else delete event.node.req.headers.cookie
})
