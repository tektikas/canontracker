// Site admins: the waitlist, newest first (?format=csv downloads it). /api/admin/** is 404 for anyone else (server/middleware/access.ts).
export default defineEventHandler(async (event) => {
  await requireSiteAdmin(event)
  const list = listWaitlist()
  if (getQuery(event).format !== 'csv') return list
  setResponseHeader(event, 'content-type', 'text/csv; charset=utf-8')
  setResponseHeader(event, 'content-disposition', attachment(`canontracker-waitlist-${now().slice(0, 10)}.csv`, 'waitlist'))
  setResponseHeader(event, 'cache-control', 'no-store')
  return waitlistCsv(list.entries)
})
