// The change log, newest first, 100 at a time (?before=<log id> for older entries).
export default defineEventHandler(async (event) => {
  await requireSiteAdmin(event)
  const q = getQuery(event)
  return settingsLog(100, typeof q.before === 'string' ? q.before : undefined)
})
