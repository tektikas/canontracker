// Unauthenticated liveness: used by the container healthcheck and the deploy pipeline. Skips the project guard (see access.ts).
// A refused database (useDb, server/utils/db.ts) fails it with 503, so neither the healthcheck nor deploy.yml's "ok":true check pass.
export default defineEventHandler((event) => {
  try {
    return { ok: true, schema: schemaVersion(), model: modelInfo().mode }
  } catch (e) {
    if (!(e instanceof DbRefused)) throw e
    setResponseStatus(event, 503)
    return { ok: false, error: 'DB_REFUSED', schema: e.schema }
  }
})
