// Every site setting with its default, plus the newest change log entries. Site admins only (server/middleware/access.ts).
// Opening the page refreshes the AI connections' model lists first (at most once a minute, waiting up to 5 s; model-catalog.ts).
export default defineEventHandler(async (event) => {
  await requireSiteAdmin(event)
  await refreshCatalogs({ maxAgeMs: 60_000, timeoutMs: 5_000 })
  return { ...adminSettingsView(), log: settingsLog(100) }
})
