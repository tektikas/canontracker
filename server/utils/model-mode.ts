// NUXT_MODEL_MODE, read here and nowhere else: `live` calls the AI provider, `mock` (the default) replays recordings.
// `meta` is live's old name (staging and production kv still set it); any other value is recorded mode, as it always was.
// Read once per process on first use, so the boot line and every isLiveMode() see the same value.
// Plain-Node checks import this through wallet.ts and model.ts: outside Nitro there is no runtime config, so not live (not cached).
const LEGACY_LIVE = 'meta'
let cached: { mode: unknown } | undefined
const raw = (): unknown => {
  if (cached) return cached.mode
  try { cached = { mode: useRuntimeConfig().modelMode } } catch { return undefined }
  return cached.mode
}
export const isLiveMode = () => { const m = raw(); return m === 'live' || m === LEGACY_LIVE }
/** The one boot line for the old name (server/plugins/model-mode.ts). */
export const logModelModeAlias = () => { if (raw() === LEGACY_LIVE) console.log(`[model] NUXT_MODEL_MODE=${LEGACY_LIVE} is read as live`) }
/** For checks that switch the stubbed mode inside one process (scripts/model-catalog-check.ts); app code never calls it. */
export const resetModelModeForChecks = () => { cached = undefined }
