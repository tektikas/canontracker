// Ops (card c127): every matching waitlist entry as a CSV download (?since=&q=), formula-safe cells (server/utils/ops.ts).
export default defineEventHandler((event) => {
  requireOpsToken(event)
  const { csv } = opsWaitlistCsv(getQuery(event))
  setResponseHeader(event, 'content-type', 'text/csv; charset=utf-8')
  setResponseHeader(event, 'content-disposition', attachment(`canontracker-waitlist-${now().slice(0, 10)}.csv`, 'waitlist'))
  return csv
})
