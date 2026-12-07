<script setup lang="ts">
// Site settings for whoever runs this CanonTracker server (NUXT_SITE_ADMINS), not a studio setting: the model and effort per
// AI purpose, system prompt overrides, cost-basis prices, plan values. Each row saves on its own and every save is in the
// change log below, with a one-click restore. Anyone else gets the 404 page (the API answers 404 too).
useHead({ title: 'Site settings · CanonTracker' })
const { data, error, refresh } = await useFetch('/api/admin/settings')
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Page not found', fatal: true })

type View = NonNullable<typeof data.value>
type LogEntry = View['log']['entries'][number]
type Tab = 'models' | 'prompts' | 'prices' | 'plans' | 'wallets' | 'waitlist' | 'log'
const route = useRoute()
const TABS: Tab[] = ['models', 'prompts', 'prices', 'plans', 'wallets', 'waitlist', 'log']
const tab = ref<Tab>(TABS.includes(route.query.tab as Tab) ? route.query.tab as Tab : 'models')
watch(tab, t => navigateTo({ query: { ...route.query, tab: t === 'models' ? undefined : t } }, { replace: true }))
const tabItems = computed(() => [
  { value: 'models' as const, label: 'Models' }, { value: 'prompts' as const, label: 'System prompts', count: data.value?.prompts.filter(p => p.override).length || undefined },
  { value: 'prices' as const, label: 'Prices' }, { value: 'plans' as const, label: 'Plans' }, { value: 'wallets' as const, label: 'Wallets' }, { value: 'waitlist' as const, label: 'Waitlist' }, { value: 'log' as const, label: 'Change log' },
])

// ---------- Drafts: what is typed, per setting key ----------
const PRICE_LABEL: Record<string, string> = { input_per_m: 'Input, per 1M tokens', cached_input_per_m: 'Cached input, per 1M tokens', output_per_m: 'Output, per 1M tokens', per_image: 'Per image', per_audio_min: 'Per audio minute' }
const drafts = reactive<Record<string, any>>({})
const numText = (v: unknown) => (v == null ? '' : String(v))
// Money always shows two decimals ($4.30); a finer price (0.125) keeps its extra digits, up to six.
const dec = (n: number) => n.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false })
const priceText = (v: unknown) => (v == null || v === '' ? '' : dec(Number(v)))
// After a save the page reloads every setting; a row someone is still editing keeps what they typed.
const loaded: Record<string, string> = {}
function set(key: string, value: unknown) {
  const was = loaded[key]
  loaded[key] = JSON.stringify(value)
  if (was === undefined || JSON.stringify(drafts[key]) === was) drafts[key] = value
}
function fill(v: View) {
  for (const m of v.models) {
    set(m.model.key, m.model.value)
    if (m.effort) set(m.effort.key, m.effort.value)
  }
  for (const p of v.prompts) set(p.key, p.override ?? '')
  for (const p of v.prices) set(p.key, Object.fromEntries(v.price_fields.map(f => [f, priceText(p.override?.[f])])))
  for (const p of v.plans) set(p.key, p.unit === 'bool' ? !!p.value : numText(p.value))
}
watch(data, v => v && fill(v), { immediate: true })

const errors = reactive<Record<string, string>>({})
const busy = ref('')
const saved = ref('')
async function call(key: string, fn: () => Promise<unknown>) {
  errors[key] = ''
  busy.value = key
  try {
    await fn()
    delete loaded[key] // the saved row shows what the server kept (trimmed, 1.50 → 1.5)
    await refresh()
    saved.value = key
    setTimeout(() => { if (saved.value === key) saved.value = '' }, 2000)
  } catch (e) {
    errors[key] = errorMessage(e)
  } finally {
    busy.value = ''
  }
}
const put = (key: string, value: unknown) => call(key, () => $fetch('/api/admin/settings', { method: 'PUT', body: { key, value } }))
const reset = (key: string) => call(key, () => $fetch('/api/admin/settings/reset', { method: 'POST', body: { key } }))
// Numbers go as typed; a field left blank or not a number is sent as is, so the server's message explains it.
const asNumber = (s: string) => (s.trim() === '' ? null : Number(s))

// A model row saves its model id and effort together (one log entry each); Reset puts both back.
type ModelRow = View['models'][number]
type Catalog = View['catalogs'][number]
type CatalogModel = Catalog['models'][number]
type PriceView = View['price_views'][string]
const modelDirty = (m: ModelRow) => [m.model, m.effort].filter(r => r && drafts[r.key] !== r.value).map(r => r!.key)
async function saveModel(m: ModelRow) {
  for (const key of modelDirty(m)) await put(key, drafts[key])
}
async function resetModel(m: ModelRow) {
  for (const r of [m.model, m.effort]) if (r?.overridden) await reset(r.key)
  otherOpen[m.model.key] = false
}

// ---------- The model picker: the purpose's connection's /models list, plus Other… ----------
const catalogOf = (m: ModelRow): Catalog | undefined => data.value?.catalogs.find(c => c.connection === m.connection)
const listedModel = (m: ModelRow, id: unknown): CatalogModel | undefined => catalogOf(m)?.models.find(x => x.id === id)
const OTHER = ' other' // never a model id: ids have no spaces
const otherOpen = reactive<Record<string, boolean>>({})
// The list shows when the connection has one; Other… (or an empty list) is today's free-text id.
const typing = (m: ModelRow) => !catalogOf(m)?.models.length || !!otherOpen[m.model.key]
const pickValue = (m: ModelRow) => (otherOpen[m.model.key] ? OTHER : drafts[m.model.key])
function pick(m: ModelRow, value: string) {
  if (value === OTHER) { otherOpen[m.model.key] = true; return }
  otherOpen[m.model.key] = false
  drafts[m.model.key] = value
}
// What a purpose needs from a model, matched against what the list says each model claims (when it says anything).
const WANTS: Record<string, string> = { image: 'image', transcribe: 'voice' }
function modelGroups(m: ModelRow) {
  const models = catalogOf(m)?.models ?? []
  const want = WANTS[m.purpose] ?? 'text'
  if (!models.some(x => x.claims)) return [{ label: '', models }]
  const fits = models.filter(x => x.claims?.includes(want as never))
  return [{ label: `Suited to ${m.label.toLowerCase()}`, models: fits }, { label: 'Other models', models: models.filter(x => !fits.includes(x)) }].filter(g => g.models.length)
}
// Effort: the model's own reasoning_efforts when the list gives them (on the purpose's existing kinds); agent runs keep their budgets.
function effortOptions(m: ModelRow) {
  const opts = m.effort?.options ?? []
  const efforts = listedModel(m, drafts[m.model.key])?.efforts
  if (!efforts || m.purpose === 'research' || m.purpose === 'continuity') return opts
  const out = opts.filter(o => o.value === '' || efforts.includes(o.value))
  const now = drafts[m.effort!.key]
  if (!out.some(o => o.value === now)) out.push({ value: now, label: `${opts.find(o => o.value === now)?.label ?? now} (not listed for this model)` })
  return out
}
const effortHint = (m: ModelRow) => {
  const efforts = listedModel(m, drafts[m.model.key])?.efforts
  return efforts && m.purpose !== 'research' && m.purpose !== 'continuity' ? `This model lists: ${efforts.join(', ')}` : `Default: ${effortLabel(m.effort!.key, String(m.effort!.default))}`
}

// Prices in force (an override field by field, else the connection's), as one line.
const priceView = (id: unknown): PriceView | undefined => data.value?.price_views[String(id)]
function priceLine(v: PriceView | undefined, purpose?: string) {
  const p = v?.price
  if (!p) return ''
  // Images and voice are costed per image and per audio minute: their token prices (often 0) would only be noise.
  if (purpose === 'image' && p.per_image != null) return `${money(p.per_image)} per image`
  if (purpose === 'transcribe' && p.per_audio_min != null) return `${money(p.per_audio_min)} per audio minute`
  const parts: string[] = []
  if (p.input_per_m != null || p.output_per_m != null)
    parts.push(`${p.input_per_m != null ? money(p.input_per_m) : '—'} in · ${p.output_per_m != null ? money(p.output_per_m) : '—'} out per 1M tokens`)
  if (p.per_image != null) parts.push(`${money(p.per_image)} per image`)
  if (p.per_audio_min != null) parts.push(`${money(p.per_audio_min)} per audio minute`)
  return parts.join(' · ') || `${money(p.cached_input_per_m ?? 0)} cached input per 1M tokens`
}
function priceSource(v: PriceView | undefined): '' | 'override' | 'connection' | 'both' {
  const s = Object.values(v?.source ?? {}).filter(Boolean)
  if (!s.length) return ''
  return s.every(x => x === 'override') ? 'override' : s.every(x => x === 'connection') ? 'connection' : 'both'
}
const SOURCE_LABEL = { override: 'override', connection: 'from the connection', both: 'override + connection' }

// ---------- Refresh the model lists, test a purpose ----------
const refreshing = ref(false)
const refreshError = ref('')
async function refreshModels() {
  refreshing.value = true
  refreshError.value = ''
  try {
    await $fetch('/api/admin/models/refresh', { method: 'POST' })
    await refresh()
  } catch (e) {
    refreshError.value = errorMessage(e)
  } finally {
    refreshing.value = false
  }
}
const usedConnections = computed(() => (data.value?.catalogs ?? []).filter(c => data.value!.models.some(m => m.connection === c.connection)))
interface TestResult { ok: boolean, latency_ms?: number, reply?: string | null, error: string | null, cost_usd?: number | null, price_missing?: boolean, model?: string }
const tests = reactive<Record<string, TestResult>>({})
const testing = ref('')
async function testModel(m: ModelRow) {
  testing.value = m.purpose
  delete tests[m.purpose]
  try {
    tests[m.purpose] = await $fetch<TestResult>('/api/admin/models/test', { method: 'POST', body: { purpose: m.purpose } })
  } catch (e) {
    tests[m.purpose] = { ok: false, error: errorMessage(e) }
  } finally {
    testing.value = ''
  }
}
const costText = (r: TestResult) => (r.price_missing ? 'no price' : r.cost_usd != null ? `$${r.cost_usd.toLocaleString('en', { maximumSignificantDigits: 3 })}` : '')

const priceDraft = (key: string) => drafts[key] as Record<string, string>
const priceValue = (key: string) => Object.fromEntries(Object.entries(priceDraft(key)).map(([f, s]) => [f, asNumber(s)]))
const priceDirty = (p: View['prices'][number]) => data.value!.price_fields.some(f => (priceDraft(p.key)[f] ?? '') !== priceText(p.override?.[f]))
const newModel = ref('')
function addPriceRow() {
  const id = newModel.value.trim()
  if (!id || !data.value) return
  const key = `price.${id}`
  if (!data.value.prices.some(p => p.key === key)) {
    const blank = Object.fromEntries(data.value.price_fields.map(f => [f, null]))
    const known = data.value.price_views[id]
    data.value.prices.push({ ...(known ?? { model: id, key, override: null, catalog: null, catalog_connection: null, catalog_id: null, price: null, source: blank }), value: known?.override ?? null, used_by: [] } as View['prices'][number])
    drafts[key] = Object.fromEntries(data.value.price_fields.map(f => [f, '']))
  }
  newModel.value = ''
}

const planDirty = (p: View['plans'][number]) => (p.unit === 'bool' ? drafts[p.key] !== !!p.value : drafts[p.key] !== numText(p.value))
const planValue = (p: View['plans'][number]) => (p.unit === 'bool' ? drafts[p.key] : asNumber(drafts[p.key]))
const UNIT: Record<string, string> = { usd: 'USD', usd_optional: 'USD a month (empty: not offered)', percent: '%', seats: 'seats' }

// ---------- Change log ----------
const labels = computed(() => {
  const out: Record<string, string> = {}
  for (const m of data.value?.models ?? []) {
    out[m.model.key] = `${m.label}: model`
    if (m.effort) out[m.effort.key] = `${m.label}: effort`
  }
  for (const p of data.value?.prompts ?? []) out[p.key] = `${p.label}: system prompt`
  for (const p of data.value?.plans ?? []) out[p.key] = p.label
  return out
})
// A key no setting has any more (retired with its feature) keeps its history here, under a neutral name and without Restore.
const keyLabel = (key: string) => labels.value[key] ?? (key.startsWith('price.') ? `Price: ${key.slice(6)}` : 'Retired setting')
const effortLabel = (key: string, v: string) => data.value?.models.find(m => m.effort?.key === key)?.effort?.options.find(o => o.value === v)?.label ?? v
// A price of 0 is a real price (a free model): it reads "$0" so it stands out from a missing one ("—").
const money = (n: number) => (n === 0 ? '$0' : `$${n.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`)
function show(key: string, v: unknown): string {
  if (v === null || v === undefined) {
    if (data.value?.plans.find(p => p.key === key)?.unit === 'usd_optional') return 'Not offered'
    return key.startsWith('prompt.') ? 'Code default' : key.startsWith('price.') ? 'Not set' : 'Default'
  }
  if (key.startsWith('effort.')) return effortLabel(key, String(v))
  if (key.startsWith('prompt.')) return `Override, ${String(v).length.toLocaleString('en')} characters`
  if (key.startsWith('price.')) {
    const p = v as Record<string, number | null>
    return Object.entries(p).filter(([, n]) => n != null).map(([f, n]) => `${PRICE_LABEL[f]?.toLowerCase()} ${money(n!)}`).join(' · ')
  }
  const unit = data.value?.plans.find(p => p.key === key)?.unit
  if (unit === 'usd' || unit === 'usd_optional') return money(Number(v))
  if (unit === 'percent') return `${v}%`
  if (unit === 'bool') return v ? 'On' : 'Off'
  return String(v)
}
const ACTION: Record<string, string> = { set: 'Saved', reset: 'Reset', restore: 'Restored' }
const older = ref<LogEntry[]>([])
const more = ref<boolean | null>(null)
const log = computed(() => [...(data.value?.log.entries ?? []), ...older.value])
const hasMore = computed(() => more.value ?? data.value?.log.more ?? false)
watch(() => data.value?.log, () => { older.value = []; more.value = null })
async function loadOlder() {
  const last = log.value.at(-1)
  if (!last) return
  const r = await $fetch('/api/admin/settings/log', { query: { before: last.id } })
  older.value.push(...r.entries)
  more.value = r.more
}
async function restore(e: LogEntry) {
  const ok = await askConfirm({ title: `Restore ${keyLabel(e.key)}?`, body: `It goes back to: ${show(e.key, e.old_value)}. The restore is logged like any change.`, confirm: 'Restore' })
  if (ok) await call(`log:${e.id}`, () => $fetch('/api/admin/settings/restore', { method: 'POST', body: { log_id: e.id } }).then(() => { delete loaded[e.key] }))
}
</script>

<template>
  <UiPageHeader title="Site settings" description="Models, system prompts, prices and plans for everyone on this server. Each change applies at once and is kept in the change log." />
  <div v-if="data" class="stack admin" style="gap: var(--s-5)">
    <UiTabs v-model="tab" :items="tabItems" />

    <UiPanel v-if="tab === 'models'" title="Models" description="The model each AI feature calls, and how hard it reasons. Takes effect on the next call.">
      <template #actions>
        <UiButton size="sm" icon="refresh" :loading="refreshing" :disabled="!data.live" @click="refreshModels">Refresh list</UiButton>
      </template>
      <div class="catalogs small" role="status">
        <p v-if="!data.live" class="notice model-note">This server runs on recorded AI output, so there is no live connection to list models from. Type a model id below.</p>
        <template v-else>
          <p v-for="c in usedConnections" :key="c.connection" class="catalog-line">
            <b>{{ c.label }}</b>
            <span v-if="c.fetched_at" class="muted"> · {{ c.models.length }} {{ c.models.length === 1 ? 'model' : 'models' }}, listed {{ dateTime(c.fetched_at) }}</span>
            <span v-else class="muted"> · no model list yet</span>
            <span v-if="c.error" class="catalog-error"> · Last refresh failed{{ c.error_at ? ` (${dateTime(c.error_at)})` : '' }}: {{ c.error }}{{ c.fetched_at ? ' Showing the last list.' : '' }}</span>
          </p>
        </template>
        <p v-if="refreshError" class="field-error" role="alert">{{ refreshError }}</p>
      </div>
      <p class="notice warn model-note" role="note">Pick a model from the connection’s list, or choose Other… to type an id. A typed id is only checked for its shape: if the connection doesn’t serve it, every call for that feature fails until you restore it (Change log → Restore).</p>
      <ul class="rows">
        <li v-for="m in data.models" :key="m.purpose" class="setting">
          <div class="setting-name">
            <b>{{ m.label }}</b>
            <UiBadge v-if="m.model.overridden || m.effort?.overridden" tone="warn">Changed</UiBadge>
          </div>
          <div class="setting-fields">
            <div class="model-field">
              <UiField v-if="catalogOf(m)?.models.length" label="Model" :hint="`Default: ${m.model.default}`">
                <select :value="pickValue(m)" class="mono" @change="pick(m, ($event.target as HTMLSelectElement).value)">
                  <option v-if="!listedModel(m, drafts[m.model.key])" :value="drafts[m.model.key]">{{ drafts[m.model.key] }} (not in this connection’s list)</option>
                  <template v-for="g in modelGroups(m)" :key="g.label">
                    <optgroup v-if="g.label" :label="g.label">
                      <option v-for="x in g.models" :key="x.id" :value="x.id">{{ x.id }}</option>
                    </optgroup>
                    <template v-else>
                      <option v-for="x in g.models" :key="x.id" :value="x.id">{{ x.id }}</option>
                    </template>
                  </template>
                  <option :value="OTHER">Other…</option>
                </select>
              </UiField>
              <UiField v-if="typing(m)" :label="catalogOf(m)?.models.length ? 'Other model id' : 'Model id'" :hint="catalogOf(m)?.models.length ? 'Any id the connection serves.' : `Default: ${m.model.default}`">
                <input v-model="drafts[m.model.key]" type="text" class="mono" maxlength="200" spellcheck="false" autocomplete="off">
              </UiField>
              <p class="small price-line">
                <template v-if="priceLine(priceView(drafts[m.model.key]), m.purpose)">
                  <span>{{ priceLine(priceView(drafts[m.model.key]), m.purpose) }}</span>
                  <UiBadge :tone="priceSource(priceView(drafts[m.model.key])) === 'connection' ? 'neutral' : 'accent'">{{ SOURCE_LABEL[priceSource(priceView(drafts[m.model.key])) || 'connection'] }}</UiBadge>
                </template>
                <template v-else>
                  <UiBadge tone="pencil">Not priced</UiBadge>
                  <span class="muted">Neither the connection nor Prices has a price for this model.</span>
                </template>
                <span v-if="catalogOf(m)?.models.length && typing(m) && drafts[m.model.key] && !listedModel(m, drafts[m.model.key])" class="muted">Not in this connection’s list.</span>
              </p>
            </div>
            <UiField v-if="m.effort" label="Effort" :hint="effortHint(m)">
              <select v-model="drafts[m.effort.key]">
                <option v-for="o in effortOptions(m)" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </UiField>
          </div>
          <div class="setting-actions">
            <UiButton size="sm" variant="primary" :loading="busy === m.model.key || busy === m.effort?.key" :disabled="!modelDirty(m).length" @click="saveModel(m)">Save</UiButton>
            <UiButton v-if="m.model.overridden || m.effort?.overridden" size="sm" variant="ghost" @click="resetModel(m)">Reset</UiButton>
            <UiButton v-if="m.testable" size="sm" :loading="testing === m.purpose" :disabled="!data.live || !!modelDirty(m).length" :title="modelDirty(m).length ? 'Save first: Test calls the saved model.' : undefined" @click="testModel(m)">Test</UiButton>
            <span v-else class="small faint">No test for {{ m.purpose === 'image' ? 'images' : 'voice' }}</span>
            <span v-if="saved === m.model.key || saved === m.effort?.key" class="small ok" role="status">Saved</span>
          </div>
          <p v-if="tests[m.purpose]" class="small test-result" :class="tests[m.purpose]!.ok ? 'ok' : 'field-error'" role="status">
            <template v-if="tests[m.purpose]!.ok">Test passed: {{ tests[m.purpose]!.model }} answered in {{ tests[m.purpose]!.latency_ms }} ms{{ costText(tests[m.purpose]!) ? `, ${costText(tests[m.purpose]!)}` : '' }}.</template>
            <template v-else>Test failed: {{ tests[m.purpose]!.error }}</template>
          </p>
          <p v-for="k in [m.model.key, m.effort?.key].filter(k => k && errors[k!])" :key="k" class="small field-error" role="alert">{{ errors[k!] }}</p>
        </li>
      </ul>
    </UiPanel>

    <template v-else-if="tab === 'prompts'">
      <p class="muted intro">The code’s prompt is the default. An override replaces it on every live AI call for that feature, and Agent activity shows its prompt version with <code>+o</code> and a short hash, so runs on an override are never mistaken for the default. Each project’s language rule (write the readable text in the project’s language, keep names and quotes as written) is added after the prompt, override or not.</p>
      <UiPanel v-for="p in data.prompts" :key="p.purpose" :title="p.label">
        <template #actions>
          <span class="mono small faint">{{ p.override_version ?? p.version }}</span>
          <UiBadge :tone="p.override ? 'warn' : 'neutral'">{{ p.override ? 'Override' : 'Code default' }}</UiBadge>
        </template>
        <div class="prompts">
          <div class="prompt-col">
            <div class="prompt-head small"><b>Code default</b><span class="faint">{{ p.default.length.toLocaleString('en') }} characters</span></div>
            <pre class="prompt mono" tabindex="0">{{ p.default }}</pre>
          </div>
          <div class="prompt-col">
            <div class="prompt-head small"><b>Override</b><span class="faint">{{ drafts[p.key]?.length ? `${drafts[p.key].length.toLocaleString('en')} characters` : 'none' }}</span></div>
            <textarea v-model="drafts[p.key]" class="prompt mono" spellcheck="false" :aria-label="`${p.label} prompt override`" placeholder="No override: the code default is used." />
          </div>
        </div>
        <div class="setting-actions">
          <UiButton size="sm" variant="primary" :loading="busy === p.key" :disabled="drafts[p.key] === (p.override ?? '') || !drafts[p.key]?.trim()" @click="put(p.key, drafts[p.key])">Save override</UiButton>
          <UiButton v-if="!drafts[p.key]" size="sm" @click="drafts[p.key] = p.default">Start from the default</UiButton>
          <UiButton v-if="p.override" size="sm" variant="ghost" @click="reset(p.key)">Reset to default</UiButton>
          <span v-if="saved === p.key" class="small ok" role="status">Saved</span>
        </div>
        <p v-if="errors[p.key]" class="small field-error" role="alert">{{ errors[p.key] }}</p>
      </UiPanel>
    </template>

    <UiPanel v-else-if="tab === 'prices'" title="Prices" description="What each model costs us, in USD. Prices come from the AI connection’s model list; a value typed here overrides that one field. Clear the override to go back to the connection’s price. An aiproxy combo is priced like the model behind it; the connection lists that model's price.">
      <p class="small muted wallet-note">With the AI wallet on, a model with no price from either is refused: every text model must be priced before the wallet can be turned on; images and voice stay refused until they have a price.</p>
      <ul class="rows">
        <li v-for="p in data.prices" :key="p.key" class="setting price-row">
          <div class="setting-name">
            <b class="mono">{{ p.model }}</b>
            <span v-if="p.used_by.length" class="small muted">Used by {{ p.used_by.join(', ') }}</span>
            <UiBadge v-if="!p.price" tone="pencil">Not priced</UiBadge>
            <UiBadge v-else-if="priceSource(p) === 'connection'">From the connection</UiBadge>
            <UiBadge v-else-if="priceSource(p) === 'override'" tone="accent">Override</UiBadge>
            <UiBadge v-else tone="accent">Override + connection</UiBadge>
          </div>
          <div class="setting-fields prices">
            <UiField v-for="f in data.price_fields" :key="f" :label="PRICE_LABEL[f]!" :hint="`Connection: ${p.catalog?.[f] != null ? money(p.catalog[f]!) : '—'}`">
              <input v-model="priceDraft(p.key)[f]" type="text" inputmode="decimal" placeholder="—" autocomplete="off" :aria-label="`${p.model}: ${PRICE_LABEL[f]} override`">
            </UiField>
          </div>
          <div class="setting-actions">
            <UiButton size="sm" variant="primary" :loading="busy === p.key" :disabled="!priceDirty(p)" @click="put(p.key, priceValue(p.key))">Save override</UiButton>
            <UiButton v-if="p.override" size="sm" variant="ghost" @click="reset(p.key)">Clear override</UiButton>
            <span v-if="saved === p.key" class="small ok" role="status">Saved</span>
          </div>
          <p v-if="errors[p.key]" class="small field-error" role="alert">{{ errors[p.key] }}</p>
        </li>
      </ul>
      <form class="add-model" @submit.prevent="addPriceRow">
        <UiField label="Price another model" hint="A model id, e.g. one you plan to switch to.">
          <input v-model="newModel" type="text" class="mono" maxlength="200" spellcheck="false" autocomplete="off">
        </UiField>
        <UiButton type="submit" size="sm" icon="plus" :disabled="!newModel.trim()">Add model</UiButton>
      </form>
    </UiPanel>

    <UiPanel v-else-if="tab === 'plans'" title="Plans" description="Monthly prices, what each plan includes (Free: model cost a month, renewed on each studio’s anniversary), Team’s 2x and 5x AI limit add-ons, and the margin credits bought earlier still convert at.">
      <ul class="rows">
        <li v-for="p in data.plans" :key="p.key" class="setting plan">
          <div class="setting-name">
            <b>{{ p.label }}</b>
            <UiBadge v-if="p.overridden" tone="warn">Changed</UiBadge>
          </div>
          <div class="setting-fields">
            <label v-if="p.unit === 'bool'" class="toggle">
              <input v-model="drafts[p.key]" type="checkbox" :aria-label="p.label">
              <span>{{ drafts[p.key] ? 'On' : 'Off' }}</span>
              <span class="small faint">Default: {{ show(p.key, p.default) }}</span>
              <span v-if="p.key === 'wallet.enforced'" class="small muted wallet-hint">Off: AI use is recorded but never blocked. On: a studio’s AI stops when its balance runs out.</span>
            </label>
            <UiField v-else :label="UNIT[p.unit]!" :hint="`Default: ${show(p.key, p.default)}`">
              <input v-model="drafts[p.key]" type="text" inputmode="decimal" autocomplete="off" :aria-label="`${p.label}, ${UNIT[p.unit]}`">
            </UiField>
          </div>
          <div class="setting-actions">
            <UiButton size="sm" variant="primary" :loading="busy === p.key" :disabled="!planDirty(p)" @click="put(p.key, planValue(p))">Save</UiButton>
            <UiButton v-if="p.overridden" size="sm" variant="ghost" @click="reset(p.key)">Reset</UiButton>
            <span v-if="saved === p.key" class="small ok" role="status">Saved</span>
          </div>
          <p v-if="errors[p.key]" class="small field-error" role="alert">{{ errors[p.key] }}</p>
        </li>
      </ul>
    </UiPanel>

    <AdminWallets v-else-if="tab === 'wallets'" />

    <AdminWaitlist v-else-if="tab === 'waitlist'" />

    <UiPanel v-else title="Change log" description="Every save, reset and restore, newest first. Restore puts back the value a change replaced." flush>
      <ul v-if="log.length" class="log">
        <li v-for="e in log" :key="e.id" class="log-row">
          <div class="log-main">
            <UiBadge :tone="e.action === 'set' ? 'accent' : 'neutral'">{{ ACTION[e.action] ?? e.action }}</UiBadge>
            <b>{{ keyLabel(e.key) }}</b>
            <span class="small muted">{{ e.actor_email }} · <time :datetime="e.created_at" :title="e.created_at">{{ dateTime(e.created_at) }}</time></span>
          </div>
          <div class="log-change small">
            <span class="old">{{ show(e.key, e.old_value) }}</span>
            <UiIcon name="arrow" :size="14" />
            <span>{{ show(e.key, e.new_value) }}</span>
          </div>
          <details v-if="e.key.startsWith('prompt.')" class="small">
            <summary class="muted">Show the texts</summary>
            <div class="prompts">
              <pre class="prompt mono">{{ e.old_value ?? 'Code default' }}</pre>
              <pre class="prompt mono">{{ e.new_value ?? 'Code default' }}</pre>
            </div>
          </details>
          <div class="log-actions">
            <UiButton v-if="!e.retired" size="sm" variant="ghost" icon="history" :loading="busy === `log:${e.id}`" @click="restore(e)">Restore…</UiButton>
            <p v-if="errors[`log:${e.id}`]" class="small field-error" role="alert">{{ errors[`log:${e.id}`] }}</p>
          </div>
        </li>
      </ul>
      <p v-else class="small faint empty">No changes yet. Every setting is at its default.</p>
      <div v-if="hasMore" class="log-more"><UiButton size="sm" @click="loadOlder">Show older changes</UiButton></div>
    </UiPanel>
  </div>
</template>

<style scoped>
.intro { margin: 0; max-width: 72ch; }
.wallet-note { margin: 0 0 var(--s-4); max-width: 80ch; }
.model-note { margin: 0 0 var(--s-4); }
.catalogs { margin: 0 0 var(--s-4); display: grid; gap: var(--s-1); }
.catalogs p { margin: 0; }
.catalog-error { color: var(--bad); }
.model-field { display: grid; gap: var(--s-2); min-width: 0; }
.price-line { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; margin: 0; }
.setting > .test-result { grid-column: 2 / -1; margin: 0; }
/* A price row: the fields get the row's width (actions under them), inputs aligned at the bottom however their labels wrap. */
.setting.price-row { grid-template-columns: minmax(160px, 220px) minmax(0, 1fr); }
.price-row .setting-fields.prices { grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); align-items: end; }
.price-row .setting-actions { grid-column: 2; padding-top: 0; }
.rows { list-style: none; margin: 0; padding: 0; }
.setting { display: grid; grid-template-columns: minmax(160px, 220px) minmax(0, 1fr) auto; gap: var(--s-2) var(--s-4); align-items: start; padding: var(--s-4) 0; border-top: 1px solid var(--line); }
.setting:first-child { border-top: 0; padding-top: 0; }
.setting-name { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; padding-top: 6px; min-width: 0; }
.setting-name b { overflow-wrap: anywhere; }
.setting-fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(160px, 200px); gap: var(--s-3); min-width: 0; align-items: start; }
.setting-fields.prices { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.setting-fields.one { grid-template-columns: minmax(0, 420px); }
.plan { padding: var(--s-3) 0; }
.plan .setting-fields { grid-template-columns: minmax(0, 260px); }
.setting-actions { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; padding-top: 22px; }
.setting > .field-error { grid-column: 2 / -1; margin: 0; }
.ok { color: color-mix(in srgb, var(--good) 94%, var(--ink)); }
.toggle { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; padding-top: 6px; cursor: pointer; }
.wallet-hint { flex-basis: 100%; }
.toggle input { width: 18px; height: 18px; accent-color: var(--accent); }
.prompts { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--s-3); }
.prompt-col { display: grid; gap: var(--s-2); min-width: 0; grid-template-rows: auto 1fr; }
.prompt-head { display: flex; gap: var(--s-2); justify-content: space-between; }
.prompt { margin: 0; height: 320px; overflow: auto; padding: var(--s-3); border: 1px solid var(--line); border-radius: var(--r-md); background: var(--surface); font-size: var(--text-xs); line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
textarea.prompt { background: var(--raised); resize: vertical; }
.prompts + .setting-actions { padding-top: var(--s-3); }
.add-model { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: flex-end; margin-top: var(--s-4); padding-top: var(--s-4); border-top: 1px solid var(--line); }
.add-model :deep(.field) { flex: 1 1 260px; max-width: 420px; }
.log { list-style: none; margin: 0; padding: 0; }
.log-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--s-1) var(--s-4); padding: var(--s-3) var(--s-4); border-top: 1px solid var(--line); }
.log-row:first-child { border-top: 0; }
.log-main { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; min-width: 0; }
.log-change { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; grid-column: 1; overflow-wrap: anywhere; }
.log-change .old { color: var(--muted); text-decoration: line-through; text-decoration-color: var(--faint); }
.log-row details { grid-column: 1 / -1; }
.log-row details .prompts { margin-top: var(--s-2); }
.log-row details .prompt { height: 200px; }
.log-actions { grid-column: 2; grid-row: 1 / span 2; display: grid; justify-items: end; align-content: start; }
.log-actions p { margin: 0; }
.log-more { padding: var(--s-3) var(--s-4); border-top: 1px solid var(--line); }
.empty { margin: 0; padding: var(--s-4); }
@media (max-width: 1100px) {
  .setting { grid-template-columns: minmax(0, 1fr); }
  .setting-name { padding-top: 0; }
  .setting-actions { padding-top: 0; }
  .setting > .field-error, .setting > .test-result { grid-column: 1; }
  .setting.price-row { grid-template-columns: minmax(0, 1fr); }
  .price-row .setting-actions { grid-column: 1; }
}
@media (max-width: 720px) {
  .setting-fields, .setting-fields.prices, .prompts { grid-template-columns: minmax(0, 1fr); }
  .prompt { height: 220px; }
  .log-row { grid-template-columns: minmax(0, 1fr); }
  .log-actions { grid-column: 1; grid-row: auto; justify-items: start; }
}
</style>
