// Back to the code's default for one setting: { key }. Logged like a save.
import { refreshForModelSetting } from '../../../utils/price-refresh'
export default defineEventHandler(async (event) => {
  const actor = await requireSiteAdmin(event)
  const body = await readObject(event)
  if (typeof body.key !== 'string') throw createError({ statusCode: 400, statusMessage: 'BAD_SETTING', message: 'Name the setting (key).' })
  const r = resetSetting(body.key, actor)
  if (r.changed) await refreshForModelSetting(body.key)
  return { key: body.key, changed: r.changed, value: getSetting(body.key) }
})
