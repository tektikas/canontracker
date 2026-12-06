import { refreshCatalogs, refreshOnDemand } from './model-catalog.ts'
import { getSetting, MODEL_PURPOSES, type ModelPurpose } from './settings.ts'
import { costOf } from './usage.ts'
import { estimateNeed, type Need } from './wallet.ts'

// When to ask the AI connections' /models again for a price (model-catalog.ts), so a model the connection newly allows, or a
// price it newly sends (an image model's per-image price), is used instead of pausing AI. The trigger is the wallet's own test:
// holdForCall refuses MODEL_UNPRICED when costOf(model, the call's estimate) is null, so that is what is checked here, before the
// hold, and holdForCall then checks again with whatever the refresh brought. Imports nothing that needs Nitro at load time.

/** Whether the wallet can cost this call (the test holdForCall refuses on). */
export const canPrice = (modelId: string, need: Need) => costOf(modelId, estimateNeed(need)) != null

/**
 * Before a live model call a studio pays for: when the wallet couldn't cost it, refresh the connections' model lists first
 * (refreshOnDemand: at most once a minute per connection since its last on-demand attempt, 10 s after a failed one; waiting up
 * to 5 s). Scripts and site-admin tests have no studio; recorded output (mock:) costs nothing. Never throws.
 */
export async function refreshIfUnpriced(modelId: string, studioId: string | null, need: Need) {
  if (!studioId || modelId.startsWith('mock:') || canPrice(modelId, need)) return
  try {
    await refreshOnDemand(5_000)
  } catch (e) {
    console.error('[models] on-demand refresh failed:', (e as Error).message)
  }
}

/** What one call of a purpose needs priced: an image, a minute of audio, or tokens in and out. */
export const purposeNeed = (purpose: ModelPurpose): Need =>
  purpose === 'image' ? { images: 1 } : purpose === 'transcribe' ? { audio_seconds: 60 } : { input_chars: 4 }

/**
 * After a site admin saves, resets or restores a setting: when it is a purpose's model and the wallet couldn't cost that
 * purpose's call on it, refresh the connections' lists once (no throttle: a person asked; a price may come from any of them), waiting up to 5 s, so the page
 * they come back to shows the connection's price. Never throws.
 */
export async function refreshForModelSetting(key: string) {
  const purpose = MODEL_PURPOSES.find(p => key === `model.${p}`)
  if (!purpose) return
  try {
    const modelId = getSetting<string>(key)
    if (typeof modelId !== 'string' || canPrice(modelId, purposeNeed(purpose))) return
    await refreshCatalogs({ timeoutMs: 5_000 })
  } catch (e) {
    console.error('[models] refresh after a model change failed:', (e as Error).message)
  }
}
