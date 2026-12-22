// "Not the same": a person says a suggested pair of pending candidates is not a duplicate. Editor+, web only (requireHuman).
// Stored by both candidates' statement identity (merge-candidates.ts), so it survives a re-run that makes the same candidates
// again; audited `candidate.duplicate_dismissed` once. Idempotent: the same answer twice is { ok: true } twice.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  const body = await readObject<{ a_id?: unknown, b_id?: unknown }>(event)
  if (typeof body.a_id !== 'string' || typeof body.b_id !== 'string' || !body.a_id || !body.b_id)
    throw createError({ statusCode: 400, statusMessage: 'IDS_REQUIRED', message: 'Send a_id and b_id: the two candidates.' })
  dismissDuplicate(body.a_id, body.b_id)
  return { ok: true }
})
