import { AsyncLocalStorage } from 'node:async_hooks'
import { effectivePrice } from './settings.ts'

// Metering: what each model call used and what it cost, attributed to the studio and the person who caused it, in model_calls.
// Every live call goes to NUXT_META_BASE_URL (aiproxy in staging; aiproxy keeps one client key for CanonTracker and its own
// budget), and the per-studio ledger is ours: the rows below. c90's wallet sums them with studioUsage().
//
// Columns (model_calls, added in place): studio_id, user_id (from access(): the signed-in person, a token's owner, or the
// uploader of a background extraction, whose job keeps its request's context), input_tokens, output_tokens, units + unit_kind
// (tokens | images | audio_seconds), cost_usd, usage_source, usage_missing, price_missing.
// usage_source:
//   provider  the provider's own usage block (tokens, images returned, audioDurationMs)
//   estimate  the reply had no usage: tokens are chars/4 of what was sent and received, audio the seconds we sent; usage_missing = 1
//   replay    recorded output (mock mode, a sample load): no call was made, cost_usd = 0
//   none      no model request completed (a tool run, a note in the trace, a request that failed without a reply): cost_usd = 0
//   (retired) rows from before schema 17 recorded as paid with a studio's AI key keep RETIRED_USAGE_SOURCE (db.ts): real requests,
//             cost_usd = 0, never billed (not in billed_calls, the guest cap or the wallet), kept by a reset like billed rows
// cost_usd uses the cost-basis price of the model actually called (effectivePrice: a site admin's price.<model id> override,
// field by field, else the AI connection's /models price; server/utils/model-catalog.ts). A model
// with no price, or a used quantity whose price field is empty, is stored as cost_usd null with price_missing = 1: never as free.
// A project reset (sample load) keeps billed rows as ledger only (detached_at, trace text cleared; resetData in db.ts), so
// reloading a sample never erases what a studio spent.

export type UnitKind = 'tokens' | 'images' | 'audio_seconds'
export type UsageSource = 'provider' | 'estimate' | 'replay' | 'none'
export interface Usage { input_tokens: number | null, output_tokens: number | null, cached_tokens?: number, units: number | null, unit_kind: UnitKind | null, source: UsageSource, missing: boolean }

/** Tokens for text we only have as characters, when the provider sent no usage. */
export const estimateTokens = (chars: number) => Math.ceil(chars / 4)

// A traced call (server/utils/model.ts traced()) may make several requests (a long recording in chunks): each adds to its meter.
interface Meter { requests: number, input: number, output: number, cached: number, units: number, unitKind: UnitKind | null, missing: boolean, tokensSeen: boolean, answeredModels: Set<string> }
const meters = new AsyncLocalStorage<Meter>()
export function withMeter<T>(fn: () => Promise<T>) {
  const meter: Meter = { requests: 0, input: 0, output: 0, cached: 0, units: 0, unitKind: null, missing: false, tokensSeen: false, answeredModels: new Set() }
  return { meter, run: () => meters.run(meter, fn) }
}
/** Provider provenance only: never infer an answering model from the requested id. */
export const answeredModel = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null
export function meterModel(value: unknown) {
  const model = answeredModel(value)
  if (model) meters.getStore()?.answeredModels.add(model)
}
// A chunked recording can have several answering models after a combo fallback; keep every observed id.
export const meterAnsweredModel = (m: Meter, replay: boolean) => replay ? null : [...m.answeredModels].join(' + ') || null

/** One completed provider request, inside a traced call. */
export function meterRequest(u: { input_tokens?: number | null, output_tokens?: number | null, cached_tokens?: number, units?: number, unit_kind?: UnitKind, missing?: boolean }) {
  const m = meters.getStore()
  if (!m) return
  m.requests++
  if (u.input_tokens != null || u.output_tokens != null) m.tokensSeen = true
  m.input += u.input_tokens ?? 0
  m.output += u.output_tokens ?? 0
  m.cached += u.cached_tokens ?? 0
  if (u.unit_kind) { m.unitKind = u.unit_kind; m.units += u.units ?? 0 }
  if (u.missing) m.missing = true
}
export function meterUsage(m: Meter, replay: boolean): Usage {
  if (replay) return REPLAY
  if (!m.requests) return NO_USAGE
  const tokens = m.tokensSeen ? { input_tokens: m.input, output_tokens: m.output, ...(m.cached ? { cached_tokens: m.cached } : {}) } : { input_tokens: null, output_tokens: null }
  return { ...tokens, units: m.unitKind ? m.units : m.input + m.output, unit_kind: m.unitKind ?? 'tokens', source: m.missing ? 'estimate' : 'provider', missing: m.missing }
}
export const NO_USAGE: Usage = { input_tokens: null, output_tokens: null, units: null, unit_kind: null, source: 'none', missing: false }
export const REPLAY: Usage = { input_tokens: null, output_tokens: null, units: 0, unit_kind: null, source: 'replay', missing: false }

/**
 * Token usage from a Chat Completions (prompt/completion) or Responses / Images (input/output) usage block; null when absent.
 * A block with only total_tokens (some gateways) is still the provider's usage: all of it is counted as input, so it is
 * priced at the input rate and not flagged missing.
 * cached_tokens (prompt_tokens_details / input_tokens_details.cached_tokens, part of input_tokens) is priced at the model's
 * cached_input_per_m when set, else at the full input rate (costOf).
 */
export function providerTokens(u: unknown): { input_tokens: number, output_tokens: number, cached_tokens?: number } | null {
  const o = u && typeof u === 'object' ? u as Record<string, unknown> : null
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  const input = n(o?.prompt_tokens) ?? n(o?.input_tokens), output = n(o?.completion_tokens) ?? n(o?.output_tokens)
  if (input == null && output == null) {
    const total = n(o?.total_tokens)
    return total == null ? null : { input_tokens: total, output_tokens: 0 }
  }
  const d = (o?.prompt_tokens_details ?? o?.input_tokens_details) as Record<string, unknown> | null | undefined
  const cached = Math.min(n(d?.cached_tokens) ?? 0, input ?? 0)
  return { input_tokens: input ?? 0, output_tokens: output ?? 0, ...(cached ? { cached_tokens: cached } : {}) }
}

/**
 * The cost of one row at the model's cost-basis price. Tokens are priced per million (input_per_m, output_per_m), images per
 * image (per_image; their token counts, when the provider reports them, are then not charged again), audio per minute
 * (per_audio_min). null = can't be priced: the model has no price, or a quantity it used has no price field set.
 */
export function costOf(modelId: string, u: Usage): number | null {
  if (u.source === 'replay' || u.source === 'none') return 0
  const price = effectivePrice(modelId)
  if (!price) return null
  const perM = (n: number | null, p: number | null) => (!n ? 0 : p == null ? null : n * p / 1_000_000)
  const tokens = () => {
    // Cached tokens are part of input_tokens: priced at the cached rate (unset = the input rate), the rest at the input rate.
    const cached = Math.min(u.cached_tokens ?? 0, u.input_tokens ?? 0)
    const fresh = perM((u.input_tokens ?? 0) - cached, price.input_per_m), hit = perM(cached, price.cached_input_per_m ?? price.input_per_m)
    const i = fresh == null || hit == null ? null : fresh + hit, o = perM(u.output_tokens, price.output_per_m)
    return i == null || o == null ? null : i + o
  }
  if (u.unit_kind === 'images') return price.per_image != null ? (u.units ?? 0) * price.per_image : u.input_tokens || u.output_tokens ? tokens() : null
  if (u.unit_kind === 'audio_seconds') return price.per_audio_min != null ? (u.units ?? 0) / 60 * price.per_audio_min : null
  return tokens()
}

/** studio_id and user_id of whoever caused the call (null outside a project context, e.g. a script). */
export function caller() {
  try {
    const a = access()
    return { studio_id: a.studio.id, user_id: a.user.id }
  } catch { return { studio_id: null, user_id: null } }
}

/** The metering columns of a model_calls row, in METER_COLUMNS order. */
export const METER_COLUMNS = 'studio_id, user_id, input_tokens, output_tokens, units, unit_kind, cost_usd, usage_source, usage_missing, price_missing'
export function meterValues(modelId: string, usage: Usage) {
  const who = caller()
  const cost = costOf(modelId, usage)
  return [who.studio_id, who.user_id, usage.input_tokens, usage.output_tokens, usage.units, usage.unit_kind, cost, usage.source, usage.missing ? 1 : 0, cost == null ? 1 : 0] as const
}

export interface UsageTotals {
  /** Every row, replayed recordings and no-request rows (tool runs, failed requests) included: NOT a billing count. */
  calls: number
  /** Requests billed by us (usage_source provider | estimate): the count to bill or limit on. */
  billed_calls: number
  input_tokens: number, output_tokens: number, images: number, audio_seconds: number
  /** Sum of every priced row. Rows that couldn't be priced are counted in unpriced_calls, not added as 0. */
  cost_usd: number, unpriced_calls: number, estimated_calls: number
}
/**
 * A studio's model usage between from (inclusive) and to (exclusive), ISO timestamps: totals and per purpose, one query
 * (indexed on studio_id, created_at). Replayed and non-request rows count in calls at cost 0, but not in billed_calls.
 */
export function studioUsage(studioId: string, from: string, to: string) {
  const rows = useDb().prepare(`select purpose, count(*) calls, coalesce(sum(usage_source in ('provider', 'estimate')), 0) billed_calls, coalesce(sum(input_tokens), 0) input_tokens, coalesce(sum(output_tokens), 0) output_tokens,
      coalesce(sum(case when unit_kind = 'images' then units end), 0) images, coalesce(sum(case when unit_kind = 'audio_seconds' then units end), 0) audio_seconds,
      coalesce(sum(cost_usd), 0) cost_usd, coalesce(sum(price_missing), 0) unpriced_calls, coalesce(sum(usage_missing), 0) estimated_calls
    from model_calls where studio_id = ? and created_at >= ? and created_at < ? group by purpose order by purpose`).all(studioId, from, to) as unknown as (UsageTotals & { purpose: string })[]
  const total: UsageTotals = { calls: 0, billed_calls: 0, input_tokens: 0, output_tokens: 0, images: 0, audio_seconds: 0, cost_usd: 0, unpriced_calls: 0, estimated_calls: 0 }
  for (const r of rows) for (const k of Object.keys(total) as (keyof UsageTotals)[]) total[k] += r[k]
  return { studio_id: studioId, from, to, ...total, by_purpose: rows }
}
