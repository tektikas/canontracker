import { createHash } from 'node:crypto'
import type { H3Event } from 'h3'
import { catalogPrice } from './model-catalog.ts'

// Site settings: what a site admin changes on /admin/settings without a deploy: the model and reasoning effort per AI purpose,
// system prompt overrides, cost-basis prices per model, plan values. Read on every model call through getSetting(), which keeps
// every stored row in memory (one process per database; a save replaces the cache), and falls back to the code's default for a
// key nobody set, so a fresh database behaves exactly as before this table existed.
// Site admin is not a studio role: the user ids in NUXT_SITE_ADMINS (never e-mails: they aren't verified and can be changed), checked on the server for every /api/admin route
// (requireSiteAdmin); anyone else, and any MCP call, gets 404.
// Imports nothing that needs Nitro at load time: scripts import model.ts (and so this file) with plain stand-ins for useDb
// and useRuntimeConfig.

export const MODEL_PURPOSES = ['extract', 'answer', 'rule_check', 'critic', 'research', 'continuity', 'image', 'transcribe'] as const
export type ModelPurpose = typeof MODEL_PURPOSES[number]
export const PROMPT_PURPOSES = ['extract', 'answer', 'rule_check', 'critic', 'research', 'continuity'] as const
export type PromptPurpose = typeof PROMPT_PURPOSES[number]

export const PURPOSE_LABEL: Record<ModelPurpose, string> = {
  extract: 'Extraction', answer: 'Ask (canon answers)', rule_check: 'World-rule checks', critic: 'AI critic',
  research: 'Research', continuity: 'Continuity check', image: 'Images', transcribe: 'Voice transcription',
}

const REASONING = ['minimal', 'low', 'medium', 'high']
// Effort per purpose: reasoning_effort for chat calls ('' = send none: the model's own default, or for the critic the level
// NUXT_CRITIC_EFFORT picks); low | high run budgets for the agent runs (server/utils/agent.ts EFFORT). Images and voice have none.
export const EFFORT_OPTIONS: Partial<Record<ModelPurpose, { value: string, label: string }[]>> = {
  extract: REASONING.map(v => ({ value: v, label: v })),
  answer: [{ value: '', label: 'model default' }, ...REASONING.map(v => ({ value: v, label: v }))],
  rule_check: [{ value: '', label: 'model default' }, ...REASONING.map(v => ({ value: v, label: v }))],
  critic: [{ value: '', label: 'by critic level' }, ...REASONING.map(v => ({ value: v, label: v }))],
  research: [{ value: 'low', label: 'low budget' }, { value: 'high', label: 'high budget' }],
  continuity: [{ value: 'low', label: 'low budget' }, { value: 'high', label: 'high budget' }],
}

export const PLAN_KEYS = [
  // Seats per studio on each plan (members; open invite links count when inviting). CTO: Free and Individual are one person.
  { key: 'plan.free.seats', label: 'Free: seat limit', unit: 'seats', default: 1 },
  // Free studios' monthly AI allowance, in model cost, renewed on the studio's monthly anniversary (server/utils/wallet.ts, c164).
  // Members see it only as a percentage. 0 = no AI on Free.
  { key: 'plan.free.included_usd', label: 'Free: included model cost a month', unit: 'usd', default: 1 },
  { key: 'plan.individual.seats', label: 'Individual: seat limit', unit: 'seats', default: 1 },
  { key: 'plan.individual.monthly_usd', label: 'Individual: monthly price', unit: 'usd', default: 14.99 },
  { key: 'plan.individual.included_usd', label: 'Individual: included model cost', unit: 'usd', default: 5 },
  { key: 'plan.team.monthly_usd', label: 'Team: monthly price', unit: 'usd', default: 49.99 },
  { key: 'plan.team.included_usd', label: 'Team: included model cost', unit: 'usd', default: 20 },
  { key: 'plan.team.seats', label: 'Team: seat limit', unit: 'seats', default: 5 },
  // Team add-ons (c166): the monthly price of raising Team's AI limit to 2x or 5x, a second item on the Team subscription
  // (server/utils/billing.ts changeAddon). Empty (the default) = that add-on is not offered anywhere.
  { key: 'plan.team.addon_2x_usd', label: 'Team: 2x AI limit, monthly price', unit: 'usd_optional', default: null },
  { key: 'plan.team.addon_5x_usd', label: 'Team: 5x AI limit, monthly price', unit: 'usd_optional', default: null },
  // The retired one-time trial (no longer granted, c164): old trial credits still show as a share of this amount.
  { key: 'trial.allowance_usd', label: 'Old one-time trial (no longer granted)', unit: 'usd', default: 1 },
  // Credits are no longer sold (c166: credits.min_topup_usd is retired); credits a studio already has still convert at this margin.
  { key: 'credits.margin_pct', label: 'Credit margin on cost', unit: 'percent', default: 0 },
  { key: 'stripe.tax_enabled', label: 'Stripe Tax', unit: 'bool', default: false },
  // Live AI a "Try the demo" guest may use after the replayed load, in model cost (server/utils/wallet.ts).
  { key: 'guest.ai_cap_usd', label: 'Demo guest: AI cap', unit: 'usd', default: 0.25 },
  // The AI wallet (server/utils/wallet.ts). Off (default: a fresh or self-hosted server, staging before its prices are set):
  // every live call is still metered, but no studio balance is checked or spent. A site admin turns it on; that is refused while
  // the model of any text purpose has no price (WALLET_TEXT_PURPOSES).
  { key: 'wallet.enforced', label: 'AI wallet: charge studios', unit: 'bool', default: false },
] as const

/** The purposes that call the text model: all must be priced before the wallet can be turned on. */
export const WALLET_TEXT_PURPOSES = ['extract', 'answer', 'rule_check', 'critic', 'research', 'continuity'] as const

export const PRICE_FIELDS = ['input_per_m', 'cached_input_per_m', 'output_per_m', 'per_image', 'per_audio_min'] as const
export type Price = Record<typeof PRICE_FIELDS[number], number | null>
/** A stored value as JSON gives it back (null = the code default). */
export type SettingValue = string | number | boolean | Price | null

const MODEL_ID = /^[\w.:/@+-]{1,200}$/
const MAX_PROMPT = 50_000

function modelDefault(purpose: ModelPurpose): string {
  const c = useRuntimeConfig()
  if (purpose === 'image') return String(c.imageModelId)
  if (purpose === 'transcribe') return String(c.transcribeModelId)
  if (purpose === 'critic') return String(c.criticModelId || c.modelId)
  return String(c.modelId)
}
function effortDefault(purpose: ModelPurpose): string | undefined {
  const c = useRuntimeConfig()
  if (purpose === 'extract') return String(c.extractReasoningEffort || 'low')
  if (purpose === 'critic') return REASONING.includes(String(c.criticReasoningEffort ?? '')) ? String(c.criticReasoningEffort) : ''
  if (purpose === 'answer' || purpose === 'rule_check') return ''
  if (purpose === 'research' || purpose === 'continuity') return 'high'
  return undefined
}

type Kind = 'model' | 'effort' | 'prompt' | 'price' | 'usd' | 'usd_optional' | 'seats' | 'percent' | 'bool'
const fail = (message: string) => createError({ statusCode: 400, statusMessage: 'BAD_SETTING', message })
const isPurpose = <T extends readonly string[]>(list: T, v: string): v is T[number] => (list as readonly string[]).includes(v)

/** What a key is, or undefined for a key that isn't a setting. */
export function settingKind(key: string): { kind: Kind, purpose?: ModelPurpose, model?: string } | undefined {
  const [head, ...rest] = key.split('.')
  const tail = rest.join('.')
  if (head === 'model' && isPurpose(MODEL_PURPOSES, tail)) return { kind: 'model', purpose: tail }
  if (head === 'effort' && isPurpose(MODEL_PURPOSES, tail) && EFFORT_OPTIONS[tail]) return { kind: 'effort', purpose: tail }
  if (head === 'prompt' && isPurpose(PROMPT_PURPOSES, tail)) return { kind: 'prompt', purpose: tail }
  if (head === 'price' && MODEL_ID.test(tail)) return { kind: 'price', model: tail }
  const plan = PLAN_KEYS.find(p => p.key === key)
  return plan ? { kind: plan.unit } : undefined
}

/** The code's value for a key nobody set (null: none, e.g. a prompt override or a price). */
export function settingDefault(key: string): unknown {
  const k = settingKind(key)
  if (!k) return null
  if (k.kind === 'model') return modelDefault(k.purpose!)
  if (k.kind === 'effort') return effortDefault(k.purpose!) ?? null
  if (k.kind === 'prompt' || k.kind === 'price') return null
  return PLAN_KEYS.find(p => p.key === key)!.default
}

/** Checks and normalises a value for a key; throws 400 BAD_SETTING with one plain sentence. */
export function validateSetting(key: string, value: unknown): unknown {
  const k = settingKind(key)
  if (!k) throw fail(`Unknown setting: ${key}.`)
  const num = (v: unknown, what: string, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw fail(`${what} must be a number.`)
    if (v < min || v > max) throw fail(`${what} must be between ${min} and ${max}.`)
    return Math.round(v * 1e6) / 1e6
  }
  switch (k.kind) {
    case 'model': {
      const v = typeof value === 'string' ? value.trim() : ''
      if (!v) throw fail('The model id can’t be empty.')
      if (!MODEL_ID.test(v)) throw fail('A model id is letters, digits and . _ - : / @ + only, without spaces.')
      return v
    }
    case 'effort': {
      const opts = EFFORT_OPTIONS[k.purpose!]!.map(o => o.value)
      if (typeof value !== 'string' || !opts.includes(value)) throw fail(`Effort must be one of: ${opts.map(o => o || '(model default)').join(', ')}.`)
      return value
    }
    case 'prompt': {
      if (typeof value !== 'string' || !value.trim()) throw fail('A prompt override can’t be empty. Use Reset to go back to the default.')
      if (value.length > MAX_PROMPT) throw fail(`A prompt override is at most ${MAX_PROMPT.toLocaleString('en')} characters.`)
      return value.replace(/\r\n/g, '\n')
    }
    case 'price': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('A price is an object with input_per_m, cached_input_per_m, output_per_m, per_image and per_audio_min.')
      const v = value as Record<string, unknown>
      const extra = Object.keys(v).filter(f => !(PRICE_FIELDS as readonly string[]).includes(f))
      if (extra.length) throw fail(`Unknown price field: ${extra.join(', ')}.`)
      const out = Object.fromEntries(PRICE_FIELDS.map(f => [f, v[f] == null || v[f] === '' ? null : num(v[f], 'A price', 0, 1_000_000)])) as Price
      if (PRICE_FIELDS.every(f => out[f] == null)) throw fail('Set at least one price, or use Reset to clear them.')
      return out
    }
    case 'usd': return num(value, 'An amount in USD', 0, 100_000)
    // Empty = not offered; else a price like the plans' (Stripe charges at least $0.50).
    case 'usd_optional': return value === null || value === '' ? null : num(value, 'A price in USD', 0.5, 100_000)
    case 'seats': {
      const v = num(value, 'The seat limit', 1, 10_000)
      if (!Number.isInteger(v)) throw fail('The seat limit must be a whole number.')
      return v
    }
    case 'percent': return num(value, 'The margin', 0, 500)
    case 'bool':
      if (typeof value !== 'boolean') throw fail('Must be on (true) or off (false).')
      if (key === 'wallet.enforced' && value) {
        // Every text feature must be priced before studios are charged: an unpriced model would refuse each of its calls.
        // Images and voice may stay unpriced; under the wallet they are refused until priced.
        // A price from the AI connection's /models counts (effectivePrice): the override table is only needed where it has none.
        const missing = [...new Set(WALLET_TEXT_PURPOSES.map(p => getSetting<string>(`model.${p}`)))].filter((m) => {
          const price = effectivePrice(m)
          return !price || price.input_per_m == null || price.output_per_m == null
        })
        if (missing.length) throw fail(`Set input and output prices for ${missing.join(', ')} in Prices before turning the AI wallet on.`)
      }
      return value
  }
}

// ---------- The cached reader ----------
let cache: Map<string, unknown> | undefined
function stored() {
  if (!cache) {
    const rows = useDb().prepare('select key, value from site_settings').all() as { key: string, value: string }[]
    cache = new Map(rows.map(r => [r.key, JSON.parse(r.value)]))
  }
  return cache
}
/** The stored value for a key, or undefined when nobody set it. */
export const storedSetting = (key: string) => stored().get(key)
/** The value in force: the stored one, else the code's default. */
export function getSetting<T = unknown>(key: string): T {
  const s = stored()
  return (s.has(key) ? s.get(key) : settingDefault(key)) as T
}
export const allStored = () => new Map(stored())

/** The model a purpose calls on a live server. */
export const modelFor = (purpose: ModelPurpose) => getSetting<string>(`model.${purpose}`)
/** The effort a purpose runs at ('' = none sent). */
export const effortFor = (purpose: ModelPurpose) => getSetting<string>(`effort.${purpose}`) ?? ''
/** A system prompt override, or undefined for the code's own prompt. */
export const promptOverride = (purpose: string) => isPurpose(PROMPT_PURPOSES, purpose) ? storedSetting(`prompt.${purpose}`) as string | undefined : undefined
// ---------- Prices: the override, else the AI connection's ----------
export type PriceSource = 'override' | 'connection'
export interface PriceView {
  model: string
  /** The setting a site admin's override is stored under. */
  key: string
  override: Price | null
  /** The connection's price (model-catalog.ts) and where it came from, or null. */
  catalog: Price | null, catalog_connection: string | null, catalog_id: string | null
  /** In force, field by field: the override's value, else the connection's; null when neither has one (no field at all). */
  price: Price | null
  source: Record<typeof PRICE_FIELDS[number], PriceSource | null>
}
/**
 * The one reader of a model's cost-basis price (site setting price.<model id>): metering (usage.ts costOf), the wallet's hold
 * and settle (through costOf), the wallet-on guard above and the admin page all come here. Each field is the site admin's
 * override if set, else the AI connection's /models price (the id as configured, else its bare / provider-prefixed form),
 * else none. price is null only when no field is known from either: then cost_usd is null + price_missing, and with the
 * wallet on the call is refused (503 MODEL_UNPRICED).
 */
export function priceView(modelId: string): PriceView {
  const key = `price.${modelId}`
  const override = (stored().get(key) as Price | undefined) ?? null
  const cat = catalogPrice(modelId)
  const source = {} as PriceView['source']
  const merged = {} as Price
  for (const f of PRICE_FIELDS) {
    const o = override?.[f] ?? null, c = cat?.price[f] ?? null
    merged[f] = o ?? c
    source[f] = o != null ? 'override' : c != null ? 'connection' : null
  }
  const known = PRICE_FIELDS.some(f => merged[f] != null)
  return { model: modelId, key, override, catalog: cat?.price ?? null, catalog_connection: cat?.connection ?? null, catalog_id: cat?.id ?? null, price: known ? merged : null, source }
}
export const effectivePrice = (modelId: string): Price | null => priceView(modelId).price

/** "+o<hash8>": an override's mark in prompt_version, so traces and /metrics tell an overridden prompt from the code's. */
export const overrideMark = (text: string) => `+o${createHash('sha256').update(text).digest('hex').slice(0, 8)}`

// ---------- Saving (site admins only) ----------
export interface SettingsActor { id: string, email: string }
function write(key: string, action: 'set' | 'reset' | 'restore', next: unknown, actor: SettingsActor) {
  const db = useDb()
  const old = stored().has(key) ? JSON.stringify(stored().get(key)) : null
  const nextJson = next === undefined ? null : JSON.stringify(next)
  if (old === nextJson) return { changed: false }
  const at = now()
  db.exec('begin')
  try {
    if (nextJson === null) db.prepare('delete from site_settings where key = ?').run(key)
    else db.prepare(`insert into site_settings (key, value, updated_by, updated_at) values (?, ?, ?, ?)
      on conflict(key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(key, nextJson, actor.id, at)
    db.prepare(`insert into site_settings_log (id, key, action, old_value, new_value, actor_id, actor_email, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(newId('set'), key, action, old, nextJson, actor.id, actor.email, at)
    db.exec('commit')
  } catch (e) {
    db.exec('rollback')
    throw e
  } finally {
    cache = undefined
  }
  return { changed: true }
}
export function saveSetting(key: string, value: unknown, actor: SettingsActor) {
  // An emptied optional price is no row at all (its default: not offered), as Reset would leave it.
  const v = validateSetting(key, value)
  return write(key, 'set', v === null ? undefined : v, actor)
}
export function resetSetting(key: string, actor: SettingsActor) {
  if (!settingKind(key)) throw fail(`Unknown setting: ${key}.`)
  return write(key, 'reset', undefined, actor)
}
export interface SettingsLogRow { id: string, key: string, action: string, old_value: string | null, new_value: string | null, actor_email: string, created_at: string }
/** Puts back the value a log entry replaced (its old value; none = the code default). The value is checked again first. */
export function restoreSetting(logId: string, actor: SettingsActor) {
  const row = useDb().prepare('select * from site_settings_log where id = ?').get(logId) as SettingsLogRow | undefined
  if (!row) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'That change is not in the log.' })
  if (!settingKind(row.key)) throw fail('That setting is retired: there is nothing to restore.')
  const value = row.old_value === null ? undefined : validateSetting(row.key, JSON.parse(row.old_value))
  return { key: row.key, ...write(row.key, 'restore', value, actor) }
}
export function settingsLog(limit = 200, before?: string) {
  const rows = useDb().prepare(`select id, key, action, old_value, new_value, actor_email, created_at from site_settings_log
    ${before ? 'where rowid < (select rowid from site_settings_log where id = ?)' : ''} order by rowid desc limit ?`)
    .all(...(before ? [before, limit + 1] : [limit + 1])) as unknown as SettingsLogRow[]
  const parse = (v: string | null) => (v === null ? null : JSON.parse(v) as SettingValue)
  // retired: a key no setting has any more (the log is append-only, so its history stays); it can't be restored.
  return { entries: rows.slice(0, limit).map(r => ({ ...r, old_value: parse(r.old_value), new_value: parse(r.new_value), retired: !settingKind(r.key) })), more: rows.length > limit }
}

// ---------- Who is a site admin ----------
// NUXT_SITE_ADMINS is a comma list of user ids (usr_ + 16 hex, shown on Settings → Profile). An e-mail or anything else is
// ignored, with a warning at start-up (server/plugins/site-admins.ts): anyone can sign up with an unclaimed e-mail, or change
// theirs to one, so an e-mail never grants admin. Sign up first, then list that account's id.
export const USER_ID = /^usr_[0-9a-f]{16}$/
export function siteAdminEntries() {
  const all = String(useRuntimeConfig().siteAdmins ?? '').split(',').map(s => s.trim()).filter(Boolean)
  return { ids: new Set(all.filter(e => USER_ID.test(e))), ignored: all.filter(e => !USER_ID.test(e)) }
}
/** The signed-in user if their id is in NUXT_SITE_ADMINS; else 404, so the admin area doesn't exist for anyone else. Never over MCP. */
export async function requireSiteAdmin(event: H3Event): Promise<SettingsActor> {
  const notFound = () => createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Page not found.' })
  if (event.context.mcpAccess) throw notFound()
  const session = await getUserSession(event)
  const user = session.user && useDb().prepare('select id, email from users where id = ? and disabled_at is null').get(session.user.id) as SettingsActor | undefined
  if (!user || !siteAdminEntries().ids.has(user.id)) throw notFound()
  return user
}
export async function isSiteAdmin(event: H3Event) {
  try { await requireSiteAdmin(event); return true } catch { return false }
}
/** For project routes only site admins may use (Metrics, Agent activity): 403 for anyone else, the project guard has already run. Never over MCP. */
export async function requireSiteAdminForbidden(event: H3Event, what = 'Metrics') {
  if (!(await isSiteAdmin(event)))
    throw createError({ statusCode: 403, statusMessage: 'FORBIDDEN', message: `${what} is available to site admins only.` })
}
