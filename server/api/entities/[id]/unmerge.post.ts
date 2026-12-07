// An identity decision, exactly like merge: web editors and above only.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  const body = await readObject<{ merge_audit_id?: string }>(event)
  if (typeof body.merge_audit_id !== 'string' || !body.merge_audit_id.trim())
    throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'Choose the merge to undo.' })
  const auditId = body.merge_audit_id
  const { result } = withRestoredPortraits(stage => tx(() => unmergeEntity(getRouterParam(event, 'id')!, auditId, stage)))
  return result
})
