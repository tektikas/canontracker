// Refresh: fetch every AI connection's GET /models now (server/utils/model-catalog.ts) and answer the lists as the admin page
// shows them. A failure keeps the last good list and is in that connection's error. Site admins only.
export default defineEventHandler(async (event) => {
  await requireSiteAdmin(event)
  await refreshCatalogs({ timeoutMs: 15_000 })
  return { catalogs: catalogViews(), live: useRuntimeConfig().modelMode === 'meta' }
})
