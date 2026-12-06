// Sets the signed-in person's own colour palette (Settings → Profile → Colours; shared/utils/palettes.ts). Guests may set
// theirs too. Only a known palette id is stored; the app's layout renders it on <html data-palette> (app/layouts/default.vue).
export default defineEventHandler(async (event) => {
  const { user } = await requireUser(event)
  const { palette } = await readObject<{ palette?: unknown }>(event)
  if (!isPalette(palette)) throw createError({ statusCode: 400, statusMessage: 'BAD_PALETTE', message: `Pick one of: ${PALETTES.map(p => p.id).join(', ')}.` })
  useDb().prepare('update users set palette = ? where id = ?').run(palette, user.id)
  return { palette }
})
