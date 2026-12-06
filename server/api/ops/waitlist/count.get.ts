// Ops (card c127): how many waitlist entries match ?since=&q= (server/utils/ops.ts).
export default defineEventHandler((event) => {
  requireOpsToken(event)
  return { count: countOpsWaitlist(getQuery(event)) }
})
