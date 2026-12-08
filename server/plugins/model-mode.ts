// Says once at start-up when NUXT_MODEL_MODE still uses live's old name (server/utils/model-mode.ts).
export default defineNitroPlugin(() => {
  if (!import.meta.prerender) logModelModeAlias()
})
