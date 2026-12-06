// Opens the database at start-up, so a refused one (an older image on a newer volume, see useDb in server/utils/db.ts) is in the
// log at boot, not at the first request. The process stays up: /api/health answers 503 DB_REFUSED. Any other failure is logged
// and the next request tries again, as before.
export default defineNitroPlugin(() => {
  if (import.meta.prerender) return
  try {
    useDb()
  } catch (e) {
    if (!(e instanceof DbRefused)) console.error('[db] opening the database at start-up failed; the next request tries again:', e)
  }
})
