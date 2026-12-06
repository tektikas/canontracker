// Save one setting: { key, value }. The value is checked first (400 BAD_SETTING, nothing saved); the change log keeps the old one.
import { refreshForModelSetting } from '../../../utils/price-refresh'
export default defineEventHandler(async (event) => {
  const actor = await requireSiteAdmin(event)
  const body = await readObject(event)
  if (typeof body.key !== 'string') throw createError({ statusCode: 400, statusMessage: 'BAD_SETTING', message: 'Name the setting (key).' })
  const r = saveSetting(body.key, body.value, actor)
  // A model the wallet can't price: the connections' lists are asked once now (price-refresh.ts), so it is priced from the start.
  if (r.changed) await refreshForModelSetting(body.key)
  return { key: body.key, changed: r.changed, value: getSetting(body.key) }
})
