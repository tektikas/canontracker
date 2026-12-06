// Fetches the AI connections' model lists (server/utils/model-catalog.ts) shortly after start-up, after the database guard has
// opened (or refused) the database: a refused database is left alone. Live servers only (NUXT_MODEL_MODE=meta); a failure keeps
// the persisted list and is shown on Site settings → Models.
export default defineNitroPlugin(() => {
  if (import.meta.prerender) return
  setTimeout(() => {
    try { useDb() } catch { return }
    refreshCatalogs().catch(e => console.error('[models] refresh at start-up failed:', (e as Error).message))
  }, 1000).unref()
})
