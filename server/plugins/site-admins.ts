// NUXT_SITE_ADMINS takes user ids only (server/utils/settings.ts). Say at start-up which entries are ignored, so an e-mail
// left there from an old config doesn't silently lock the admins out, and never grants anything.
export default defineNitroPlugin(() => {
  if (import.meta.prerender) return
  const { ignored } = siteAdminEntries()
  if (ignored.length)
    console.warn(`[site-admins] NUXT_SITE_ADMINS: ignored ${ignored.length} entr${ignored.length === 1 ? 'y' : 'ies'} that ${ignored.length === 1 ? 'is' : 'are'} not a user id (usr_ + 16 hex). List user ids from Settings → Profile, not e-mails.`)
})
