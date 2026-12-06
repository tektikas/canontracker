// A real deployment (NUXT_SITE_URL is not localhost) in mail mode "log" sends nothing: say so loudly at start-up. It does not refuse
// to start; the app works, only the confirmation e-mails don't go out.
export default defineNitroPlugin(() => {
  if (import.meta.prerender) return
  const cfg = useRuntimeConfig()
  if (cfg.mailMode === 'smtp' && cfg.smtpUser && cfg.smtpSecure === 'none' && plainAuthAllowed(cfg.smtpAllowPlainAuth)) console.warn(`[mail] plain AUTH (no TLS) is allowed for ${cfg.smtpHost || '(no host)'} (NUXT_SMTP_ALLOW_PLAIN_AUTH): use only on a private network`)
  if (cfg.mailMode === 'smtp' || !cfg.siteUrl || isLocalOrigin(String(cfg.siteUrl))) return
  const bar = '!'.repeat(78)
  console.warn(`\n${bar}\n[mail] NUXT_MAIL_MODE is "log" on ${cfg.siteUrl}: NO E-MAIL IS SENT. Sign-ups get no confirmation link.\n[mail] Set NUXT_MAIL_MODE=smtp and NUXT_SMTP_HOST / PORT / SECURE / USER / PASS / FROM.\n${bar}\n`)
})
