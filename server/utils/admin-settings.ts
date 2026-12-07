// What /admin/settings shows: every setting with its value in force, the code's default and whether it is overridden.
// Kept apart from settings.ts because it reads the code's prompts from model.ts, research.ts and continuity.ts.
import type { ModelPurpose, PriceView } from './settings.ts'
import type { Usage } from './usage.ts'
import { answeredModel } from './usage.ts'

const CODE_PROMPTS: Record<PromptPurpose, () => string> = {
  extract: () => EXTRACT_PROMPT, answer: () => ANSWER_PROMPT, rule_check: () => RULE_CHECK_PROMPT, critic: () => CRITIC_PROMPT,
  research: () => RESEARCH_INSTRUCTIONS, continuity: () => CONTINUITY_INSTRUCTIONS,
}
export const codePrompt = (purpose: PromptPurpose) => CODE_PROMPTS[purpose]()

export function adminSettingsView() {
  const stored = allStored()
  const row = (key: string) => ({ key, value: getSetting(key), default: settingDefault(key), overridden: stored.has(key) })
  const models = MODEL_PURPOSES.map(purpose => ({
    purpose, label: PURPOSE_LABEL[purpose], model: row(`model.${purpose}`), connection: purposeConnection(purpose).name, testable: TESTABLE.has(purpose),
    effort: EFFORT_OPTIONS[purpose] ? { ...row(`effort.${purpose}`), options: EFFORT_OPTIONS[purpose] } : null,
  }))
  const prompts = PROMPT_PURPOSES.map((purpose) => {
    const override = stored.get(`prompt.${purpose}`) as string | undefined
    return {
      purpose, label: PURPOSE_LABEL[purpose], key: `prompt.${purpose}`, version: PROMPT_VERSIONS[purpose],
      override_version: override ? `${PROMPT_VERSIONS[purpose]}${overrideMark(override)}` : null, default: codePrompt(purpose), override: override ?? null,
    }
  })
  // A price row for every model a purpose uses now or by default, and for every model someone priced before. Each row is the
  // model's priceView (settings.ts): the override, the connection's price beside it, and what is in force field by field.
  const ids = new Set<string>()
  for (const m of models) { ids.add(String(m.model.value)); ids.add(String(m.model.default)) }
  for (const k of stored.keys()) if (k.startsWith('price.')) ids.add(k.slice(6))
  const usedBy = (id: string) => models.filter(m => m.model.value === id).map(m => m.label)
  // value: the stored override, as this row has always said (null = none); override is the same, beside the connection's price.
  const prices = [...ids].sort().map((id) => { const v = priceView(id); return { ...v, value: v.override, used_by: usedBy(id) } })
  // The model lists of the AI connections (model-catalog.ts), and the price in force of every model they list, for the picker.
  const catalogs = catalogViews()
  const price_views: Record<string, PriceView> = {}
  for (const id of [...ids, ...catalogs.flatMap(c => c.models.map(m => m.id))]) price_views[id] ??= priceView(id)
  const plans = PLAN_KEYS.map(p => ({ ...row(p.key), label: p.label, unit: p.unit }))
  return { models, prompts, prices, price_views, catalogs, plans, price_fields: PRICE_FIELDS, live: useRuntimeConfig().modelMode === 'meta' }
}

// ---------- Test a purpose's model (site admins) ----------
// One tiny live Chat Completions call on the purpose's connection and model (at most 5 output tokens), recorded in model_calls
// like any call, cost included: purpose = the purpose, prompt_version model-test-v1, target model_test/<purpose>, project_id ''
// (a site admin's test belongs to no project, so no trace view lists it), studio and person null (no studio pays for it).
// Images and voice have no test (a test image or clip would cost a real generation). The provider's own error text is
// shown: this is the operator's page.
const TESTABLE = new Set<ModelPurpose>(['extract', 'answer', 'rule_check', 'critic', 'research', 'continuity'])
const TEST_PROMPT = 'Reply with the word OK.'
export interface ModelTestResult { ok: boolean, purpose: ModelPurpose, model: string, connection: string, latency_ms: number, reply: string | null, error: string | null, cost_usd: number | null, price_missing: boolean }
export async function testPurposeModel(purpose: ModelPurpose): Promise<ModelTestResult> {
  if (!TESTABLE.has(purpose))
    throw createError({ statusCode: 400, statusMessage: 'NO_TEST', message: 'Images and voice have no test call: a test would make a real image or transcription.' })
  if (useRuntimeConfig().modelMode !== 'meta')
    throw createError({ statusCode: 409, statusMessage: 'MODEL_OFFLINE', message: 'This server runs on recorded AI output (NUXT_MODEL_MODE=mock): there is no live connection to test.' })
  const conn = purposeConnection(purpose)
  const model = modelFor(purpose)
  const started = Date.now()
  let reply: string | null = null, error: string | null = null, usage: Usage = NO_USAGE
  let reportedModel: string | null = null
  try {
    if (!conn.key) throw Object.assign(new Error('No key is set for this connection.'), { plain: true })
    const res = await $fetch<{ model?: unknown, choices?: { message?: { content?: string | null }, finish_reason?: string }[], usage?: unknown }>(`${conn.base}/chat/completions`, {
      method: 'POST', timeout: 30_000, headers: { Authorization: `Bearer ${conn.key}` },
      body: { model, messages: [{ role: 'user', content: TEST_PROMPT }], max_completion_tokens: 5 },
    })
    reportedModel = answeredModel(res.model)
    const choice = res.choices?.[0]
    reply = (choice?.message?.content ?? '').trim().slice(0, 200)
    if (!reply && choice?.finish_reason) reply = `(no text: finish reason ${choice.finish_reason})`
    const t = providerTokens(res.usage)
    const tokens = t ?? { input_tokens: estimateTokens(TEST_PROMPT.length), output_tokens: estimateTokens(reply.length) }
    usage = { ...tokens, units: tokens.input_tokens + tokens.output_tokens, unit_kind: 'tokens', source: t ? 'provider' : 'estimate', missing: !t }
  } catch (e) {
    const err = e as { plain?: boolean, statusCode?: number, data?: { error?: { message?: string, code?: string }, detail?: string }, message: string, name?: string }
    const detail = err.data?.error?.message ?? err.data?.detail
    error = err.plain ? err.message
      : err.statusCode ? `The connection answered ${err.statusCode}${err.data?.error?.code ? ` ${err.data.error.code}` : ''}${detail ? `: ${String(detail).replace(/\.$/, '').slice(0, 300)}` : ''}.`
      : err.name === 'TimeoutError' || /timeout|aborted/i.test(err.message) ? 'The connection did not answer in time.'
      : `Could not reach the connection (${err.message}).`
  }
  const latency = Date.now() - started
  const meter = meterValues(model, usage)
  useDb().prepare(`insert into model_calls (id, purpose, model_id, answered_model, prompt_version, target_type, target_id, input_refs, input, status,
    latency_ms, output_summary, error, created_at, project_id, effort, tokens, ${METER_COLUMNS}) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(newId('mc'), purpose, model, reportedModel, 'model-test-v1', 'model_test', purpose, '[]', TEST_PROMPT, error ? 'failed' : 'ok', latency, reply, error, now(), '', null,
      usage.input_tokens != null ? usage.input_tokens + (usage.output_tokens ?? 0) : null, ...meter)
  return { ok: !error, purpose, model, connection: conn.name, latency_ms: latency, reply, error, cost_usd: meter[6], price_missing: meter[9] === 1 }
}
