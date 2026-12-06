// Put back the value a logged change replaced: { log_id }. The restore is itself a new log entry.
import { refreshForModelSetting } from '../../../utils/price-refresh'
export default defineEventHandler(async (event) => {
  const actor = await requireSiteAdmin(event)
  const body = await readObject(event)
  if (typeof body.log_id !== 'string') throw createError({ statusCode: 400, statusMessage: 'BAD_SETTING', message: 'Name the change to restore (log_id).' })
  const r = restoreSetting(body.log_id, actor)
  if (r.changed) await refreshForModelSetting(r.key)
  return { ...r, value: getSetting(r.key) }
})
