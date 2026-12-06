// Ops (card c127): the waitlist, newest first, a page at a time. ?since=<ISO date>&q=<text in e-mail, name, studio>&limit=&cursor=
// Bearer CANONTRACKER_ADMIN_TOKEN (server/utils/ops.ts); outside the project guard.
export default defineEventHandler((event) => {
  requireOpsToken(event)
  return listOpsWaitlist(getQuery(event))
})
