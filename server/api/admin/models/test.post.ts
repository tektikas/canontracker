import type { ModelPurpose } from '../../../utils/settings'
// Test: { purpose } → one tiny live call on that purpose's connection and model (testPurposeModel, server/utils/admin-settings.ts),
// recorded in model_calls with its cost. Answers ok or the provider's own error text. Site admins only.
export default defineEventHandler(async (event) => {
  await requireSiteAdmin(event)
  const body = await readObject(event)
  const purpose = typeof body.purpose === 'string' ? body.purpose : ''
  if (!(MODEL_PURPOSES as readonly string[]).includes(purpose))
    throw createError({ statusCode: 400, statusMessage: 'BAD_PURPOSE', message: `Name an AI feature: ${MODEL_PURPOSES.join(', ')}.` })
  return testPurposeModel(purpose as ModelPurpose)
})
