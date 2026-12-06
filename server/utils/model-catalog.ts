import { searchViaAiproxy } from '../../shared/utils/search-api.ts'
import type { ModelPurpose, Price } from './settings.ts'

// The model catalog: what each AI connection's GET {base}/models says it serves, so a site admin picks a model from a list and a
// model's price comes from the connection (aiproxy returns OpenRouter-style pricing per allowed model) instead of a table someone
// has to type. Site settings' price.<id> stays as an override, field by field (effectivePrice in settings.ts), so a newly allowed
// model never pauses AI while the wallet is on.
//
// One catalog per distinct connection (runtimeConfig): main (NUXT_META_BASE_URL + key: text, agents, images), search
// (NUXT_SEARCH_BASE_URL + key, research's web-search runs) and transcribe (NUXT_TRANSCRIBE_BASE_URL / _API_KEY, voice); a
// connection with the same base and key as one before it is that one. Plain OpenAI-style lists (Meta's own /models) carry no
// pricing and no efforts: their models are listed, unpriced.
//
// Parsed defensively: a field that is missing or odd is unknown (null), an entry without a usable id is skipped, never a crash.
// Pricing is USD per token as strings (prompt, completion, input_cache_read), per image (image) and per audio second
// (audio_second); stored as the site settings' Price (per 1M tokens, per image, per audio minute).
//
// Kept in memory and persisted in model_catalogs (the last good answer per connection with its fetch time; a failed fetch keeps
// it and records the error), so a restart or a /models outage never loses prices. Refreshed at boot (server/plugins/
// model-catalog.ts), when a site admin opens Site settings (at most once a minute), by Refresh there, when a site admin saves a
// model the wallet can't price (price-refresh.ts), and on demand from a live model call the wallet can't price (refreshIfUnpriced,
// price-refresh.ts: at most once a minute per connection, counted from the last on-demand attempt; 10 s after a failed one;
// boot, page-open and Refresh checks never hold it back). A body over MAX_BODY (counted while it streams) or an answer with no
// usable model is a failed fetch: the last good list stays. Only on a live server (NUXT_MODEL_MODE=meta): recorded mode makes no
// call. Imports nothing that needs Nitro at load time (scripts import settings.ts, and so this file).

export type ConnectionName = 'main' | 'search' | 'transcribe'
export const CONNECTION_LABEL: Record<ConnectionName, string> = { main: 'AI connection', search: 'Web search connection', transcribe: 'Voice connection' }
export interface Connection { name: ConnectionName, base: string, key: string }

/** What a model claims, when its metadata says so (null = the list doesn't say). */
export type ModelClaim = 'text' | 'image' | 'voice' | 'tools' | 'reasoning'
export interface CatalogModel {
  id: string
  name: string | null
  price: Price | null
  /** reasoning_efforts the connection lists for it (low | medium | high …); null = not stated. */
  efforts: string[] | null
  context_length: number | null
  max_output_tokens: number | null
  claims: ModelClaim[] | null
}
export interface Catalog {
  connection: ConnectionName, base_url: string, models: CatalogModel[]
  /** When the models above were fetched (null = never). */
  fetched_at: string | null
  /** The last attempt, good or not. */
  checked_at: string | null
  error: string | null, error_at: string | null
}

const MODEL_ID = /^[\w.:/@+-]{1,200}$/
const MAX_MODELS = 2000
/** The largest /models body read (bytes, counted while it streams): past it the fetch fails and the last good list stays. */
export const MAX_BODY = 4 * 1024 * 1024
const FETCH_TIMEOUT = 10_000
/** On demand (a call the wallet can't price): at most once a minute per connection after an attempt that worked, 10 s after one that failed. */
export const ON_DEMAND_EVERY_MS = 60_000
export const ON_DEMAND_RETRY_MS = 10_000

const trimBase = (s: unknown) => String(s ?? '').trim().replace(/\/+$/, '')
const live = () => { try { return useRuntimeConfig().modelMode === 'meta' } catch { return false } }

/** The distinct AI connections this server is configured with, main first. */
export function aiConnections(): Connection[] {
  const c = useRuntimeConfig()
  const main: Connection = { name: 'main', base: trimBase(c.metaBaseUrl), key: String(c.metaApiKey ?? '') }
  const all: Connection[] = [main]
  if (c.searchBaseUrl && !searchViaAiproxy(c)) all.push({ name: 'search', base: trimBase(c.searchBaseUrl), key: String(c.searchApiKey ?? '') })
  if (c.transcribeBaseUrl || c.transcribeApiKey)
    all.push({ name: 'transcribe', base: trimBase(c.transcribeBaseUrl || c.metaBaseUrl), key: String(c.transcribeApiKey || c.metaApiKey || '') })
  return all.filter((x, i) => !all.slice(0, i).some(y => y.base === x.base && y.key === x.key))
}
/** The connection a purpose's live calls go to: research's web-search runs to search, voice to transcribe, the rest to main. */
export function purposeConnection(purpose: ModelPurpose): Connection {
  const all = aiConnections()
  const want: ConnectionName = purpose === 'research' ? 'search' : purpose === 'transcribe' ? 'transcribe' : 'main'
  return all.find(c => c.name === want) ?? all[0]!
}

// ---------- Parsing ----------
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null)
const round6 = (n: number) => Math.round(n * 1e6) / 1e6
/** A price as aiproxy/OpenRouter send it (a decimal string, or a number); negative ("-1": variable) or unreadable = unknown. */
function amount(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.trim()) : Number.NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}
const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null)
const strings = (v: unknown, max = 50) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= max) : null)

export function parsePricing(raw: unknown): Price | null {
  const p = obj(raw)
  if (!p) return null
  const perM = (v: unknown) => { const n = amount(v); return n == null ? null : round6(n * 1_000_000) }
  const image = amount(p.image), audio = amount(p.audio_second)
  const price: Price = {
    input_per_m: perM(p.prompt), cached_input_per_m: perM(p.input_cache_read), output_per_m: perM(p.completion),
    per_image: image == null ? null : round6(image), per_audio_min: audio == null ? null : round6(audio * 60),
  }
  return Object.values(price).some(v => v != null) ? price : null
}

export function parseModel(raw: unknown): CatalogModel | null {
  const m = obj(raw)
  const id = typeof m?.id === 'string' ? m.id.trim() : ''
  if (!m || !MODEL_ID.test(id)) return null
  const price = parsePricing(m.pricing)
  const efforts = strings(m.reasoning_efforts, 20)?.map(s => s.toLowerCase()) ?? null
  const params = strings(m.supported_parameters, 60)
  const arch = obj(m.architecture)
  const inputs = strings(arch?.input_modalities) ?? [], outputs = strings(arch?.output_modalities) ?? []
  const claims = new Set<ModelClaim>()
  if (outputs.includes('text') || price?.input_per_m != null || price?.output_per_m != null || efforts?.length) claims.add('text')
  if (outputs.includes('image') || price?.per_image != null) claims.add('image')
  if (inputs.includes('audio') || price?.per_audio_min != null) claims.add('voice')
  if (params?.includes('tools')) claims.add('tools')
  if (efforts?.length || params?.includes('reasoning') || params?.includes('reasoning_effort')) claims.add('reasoning')
  return {
    id, name: typeof m.name === 'string' && m.name.trim() && m.name.length <= 200 ? m.name.trim() : null, price,
    efforts: efforts?.length ? [...new Set(efforts)] : null,
    context_length: count(m.context_length), max_output_tokens: count(obj(m.top_provider)?.max_completion_tokens),
    claims: claims.size ? [...claims] : null,
  }
}

/** The models in a /models body ({ data: [...] }, or a bare list); null when the body isn't a model list at all. */
export function parseModelList(body: unknown): CatalogModel[] | null {
  const list = Array.isArray(body) ? body : obj(body)?.data
  if (!Array.isArray(list)) return null
  const out = new Map<string, CatalogModel>()
  for (const raw of list.slice(0, MAX_MODELS)) {
    const m = parseModel(raw)
    if (m && !out.has(m.id)) out.set(m.id, m)
  }
  return [...out.values()]
}

/** A model in a list by its id as configured; if absent, by the other form (bare ↔ provider-prefixed, e.g. meta/<id>). */
export function findModel(models: CatalogModel[], id: string): CatalogModel | null {
  const exact = models.find(m => m.id === id)
  if (exact) return exact
  const slash = id.indexOf('/')
  if (slash > 0) return models.find(m => m.id === id.slice(slash + 1)) ?? null
  return models.find(m => m.id.endsWith(`/${id}`) && m.id.indexOf('/') === m.id.length - id.length - 1) ?? null
}

// ---------- Storage ----------
interface Row { id: string, connection: string, base_url: string, models: string, fetched_at: string | null, checked_at: string | null, error: string | null, error_at: string | null }
let cache: Map<string, Catalog> | undefined
const catalogId = (c: Connection) => `${c.name} ${c.base}`
function loaded() {
  if (!cache) {
    const rows = useDb().prepare('select * from model_catalogs').all() as unknown as Row[]
    cache = new Map(rows.map((r) => {
      let models: CatalogModel[] = []
      try { models = parseStored(JSON.parse(r.models)) } catch { /* a damaged row reads as no models */ }
      return [r.id, { connection: r.connection as ConnectionName, base_url: r.base_url, models, fetched_at: r.fetched_at, checked_at: r.checked_at, error: r.error, error_at: r.error_at }]
    }))
  }
  return cache
}
// Stored models are ours, but read them the same careful way (a row written by an older version may lack a field).
function parseStored(v: unknown): CatalogModel[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((m) => {
    const o = obj(m)
    if (!o || typeof o.id !== 'string' || !MODEL_ID.test(o.id)) return []
    const price = obj(o.price)
    return [{
      id: o.id, name: typeof o.name === 'string' ? o.name : null,
      price: price ? Object.fromEntries(['input_per_m', 'cached_input_per_m', 'output_per_m', 'per_image', 'per_audio_min'].map(f => [f, amount(price[f])])) as Price : null,
      efforts: strings(o.efforts, 20), context_length: count(o.context_length), max_output_tokens: count(o.max_output_tokens),
      claims: strings(o.claims, 20) as ModelClaim[] | null,
    }]
  })
}
function save(conn: Connection, cat: Catalog) {
  useDb().prepare(`insert into model_catalogs (id, connection, base_url, models, fetched_at, checked_at, error, error_at) values (?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(id) do update set models = excluded.models, fetched_at = excluded.fetched_at, checked_at = excluded.checked_at, error = excluded.error, error_at = excluded.error_at`)
    .run(catalogId(conn), conn.name, conn.base, JSON.stringify(cat.models), cat.fetched_at, cat.checked_at, cat.error, cat.error_at)
  loaded().set(catalogId(conn), cat)
}
const empty = (c: Connection): Catalog => ({ connection: c.name, base_url: c.base, models: [], fetched_at: null, checked_at: null, error: null, error_at: null })
/** The catalog of a connection as last fetched (empty when never fetched). */
export const catalogOf = (c: Connection): Catalog => loaded().get(catalogId(c)) ?? empty(c)

/** The connection's price for a model (the first connection, main first, whose list prices it), or null. */
export function catalogPrice(modelId: string): { price: Price, connection: ConnectionName, id: string } | null {
  for (const c of aiConnections()) {
    const m = findModel(catalogOf(c).models, modelId)
    if (m?.price) return { price: m.price, connection: c.name, id: m.id }
  }
  return null
}

// ---------- Fetching ----------
const MB = (n: number) => `${Math.round(n / 1024 / 1024)} MB`
/** The body as text, read chunk by chunk and given up past max bytes (a stated length over it is refused before reading). */
async function readCapped(res: Response, max: number): Promise<string> {
  const tooBig = () => new Error(`The connection’s model list is larger than ${MB(max)}.`)
  const stated = Number(res.headers.get('content-length'))
  if (Number.isFinite(stated) && stated > max) {
    await res.body?.cancel().catch(() => {})
    throw tooBig()
  }
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      throw tooBig()
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}
const unreachable = (e: unknown) => {
  const err = e as Error & { cause?: { code?: string } }
  return new Error(err.name === 'TimeoutError' ? 'The connection did not answer in time.' : `Could not reach the connection (${err.cause?.code ?? err.message}).`)
}
async function fetchList(c: Connection): Promise<CatalogModel[]> {
  if (!c.key) throw new Error('No key is set for this connection.')
  let res: Response
  let text: string
  try {
    res = await fetch(`${c.base}/models`, { headers: { Authorization: `Bearer ${c.key}`, accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT) })
  } catch (e) { throw unreachable(e) }
  try {
    text = await readCapped(res, MAX_BODY)
  } catch (e) {
    if ((e as Error).message.startsWith('The connection’s model list')) throw e
    throw unreachable(e)
  }
  let body: unknown = null
  try { body = JSON.parse(text) } catch { /* not JSON */ }
  if (!res.ok) {
    const e = obj(obj(body)?.error), detail = typeof e?.message === 'string' ? e.message : typeof obj(body)?.detail === 'string' ? obj(body)!.detail as string : ''
    throw new Error(`The connection answered ${res.status}${detail ? `: ${detail.replace(/\.$/, '').slice(0, 300)}` : ''}.`)
  }
  const models = parseModelList(body)
  if (!models) throw new Error('The connection’s answer is not a model list.')
  // An empty list (a gateway hiccup, a key whose allow-list was emptied) never replaces the last good one.
  if (!models.length) throw new Error('The connection’s model list has no models this server can read.')
  return models
}

const inflight = new Map<string, Promise<Catalog>>()
function refreshOne(c: Connection): Promise<Catalog> {
  const id = catalogId(c)
  const running = inflight.get(id)
  if (running) return running
  const job = (async () => {
    const was = catalogOf(c)
    const at = now()
    let next: Catalog
    try {
      next = { connection: c.name, base_url: c.base, models: await fetchList(c), fetched_at: at, checked_at: at, error: null, error_at: null }
    } catch (e) {
      // The last good list stays (prices included); the error is shown to the site admin.
      next = { ...was, checked_at: at, error: (e as Error).message, error_at: at }
    }
    save(c, next)
    return next
  })().finally(() => inflight.delete(id))
  inflight.set(id, job)
  return job
}

const waitAtMost = (p: Promise<unknown>, ms?: number) => (ms ? Promise.race([p, new Promise(resolve => setTimeout(resolve, ms).unref())]) : p)

/**
 * Fetches every connection's /models (only on a live server). maxAgeMs: skip a connection checked more recently than that.
 * timeoutMs: stop waiting (the fetch goes on and is kept when it finishes). Never throws: a failure
 * is in the catalog's error.
 */
export async function refreshCatalogs(o: { maxAgeMs?: number, timeoutMs?: number } = {}) {
  if (!live()) return
  const due = aiConnections().filter((c) => {
    const at = catalogOf(c).checked_at
    return !o.maxAgeMs || !at || Date.now() - Date.parse(at) >= o.maxAgeMs
  })
  if (!due.length) return
  await waitAtMost(Promise.all(due.map(c => refreshOne(c).catch((e) => { console.error('[models] refresh failed:', (e as Error).message) }))), o.timeoutMs)
}

// The on-demand throttle, per connection: its own clock, armed only by an on-demand attempt (never by the boot, page-open or
// Refresh checks), for a minute after an attempt that worked and 10 s after one that failed, so a model the connection allows
// after any earlier check is priced on its first call, and a failed check never holds back the next one for long.
const onDemand = new Map<string, { at: number, ok: boolean | null }>()
/**
 * Refreshes the connections whose on-demand clock allows it (a live model call the wallet can't price: refreshIfUnpriced in
 * price-refresh.ts), waiting up to timeoutMs. An attempt still running is joined, not repeated. Never throws.
 */
export async function refreshOnDemand(timeoutMs = 5_000) {
  if (!live()) return
  const t = Date.now()
  const jobs = aiConnections().flatMap((c) => {
    const id = catalogId(c)
    let rec = onDemand.get(id)
    if (rec && rec.ok !== null && t - rec.at < (rec.ok ? ON_DEMAND_EVERY_MS : ON_DEMAND_RETRY_MS)) return []
    if (!rec || rec.ok !== null) onDemand.set(id, rec = { at: t, ok: null })
    const mine = rec
    return [refreshOne(c).then((cat) => { mine.ok = !cat.error }, (e) => { mine.ok = false; console.error('[models] refresh failed:', (e as Error).message) })]
  })
  if (jobs.length) await waitAtMost(Promise.all(jobs), timeoutMs)
}

/** What the admin page shows for each connection. */
export function catalogViews() {
  return aiConnections().map(c => ({ ...catalogOf(c), label: CONNECTION_LABEL[c.name], live: live(), has_key: !!c.key }))
}
