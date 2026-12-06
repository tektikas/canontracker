// Admin tokens (server/utils/admin-tokens.ts): one boot line per ignored NUXT_ADMIN_TOKENS entry or skipped shared variable,
// naming its position, name or variable, never the token.
export default defineNitroPlugin(() => {
  if (import.meta.prerender) return
  for (const w of adminTokens().warnings) console.warn(`[admin-tokens] ${w}`)
})
