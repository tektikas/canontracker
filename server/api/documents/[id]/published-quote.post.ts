// A person's answer about an accepted fact changed before this document was published (server/utils/published.ts unquotedFacts):
// { fact_id, quote } the sentence of the published text that states it: a verified citation, and the fact is locked from then on;
// { fact_id, absent: true } the text doesn't say this: off the list for this version. Editor+, never over MCP.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  const body = await readObject<{ fact_id?: unknown, quote?: unknown, absent?: unknown }>(event)
  const doc = useDb().prepare('select * from documents where id = ? and project_id = ?').get(getRouterParam(event, 'id')!, pid()) as unknown as DocumentRow | undefined
  if (!doc) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Document not found.' })
  const quote = typeof body.quote === 'string' ? body.quote.trim() : ''
  return tx(() => answerUnquotedFact(doc, String(body.fact_id ?? ''), body.absent === true ? { absent: true } : { quote }))
})
