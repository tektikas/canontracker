import { createHash } from 'node:crypto'
import { asDetail } from '../../shared/utils/detail.ts'
import type { Turn, Wav } from './audio'
import { effortFor, modelFor, overrideMark, promptOverride, type ModelPurpose } from './settings.ts'
import { refreshIfUnpriced } from './price-refresh.ts'
import { caller, estimateTokens, METER_COLUMNS, meterAnsweredModel, meterModel, meterRequest, meterUsage, meterValues, providerTokens, withMeter } from './usage.ts'
import { holdForCall, settleCall, type Need } from './wallet.ts'
import { isLiveMode } from './model-mode.ts'
import { LANGUAGE_RULES, withLanguage } from './language.ts'
import { liveModelLabel } from '../../shared/utils/model-label.ts'
import { cleanRewordings } from '../../shared/utils/language.ts'
import { groundCalendarSuggestion, type GroundedSuggestion, type SuggestionQuote } from '../../shared/utils/calendar-suggestion.ts'
import { calendarPrompt, calendarText, DAYS, toDayLabel, type StoryCalendar } from '../../shared/utils/story-calendar.ts'
import { cleanEntityFacts, ENTITY_FACTS_PROMPT, entityFactsDropNote, entityFactsUserText, type EntityFactDraft, type EntityFactsInput, type EntityFactsVerify } from '../../shared/utils/entity-facts.ts'

// All model calls go through here. MODEL_MODE=mock replays recorded fixture output;
// MODEL_MODE=live (old name: meta, server/utils/model-mode.ts) calls the Meta Model API or aiproxy (OpenAI-compatible). The key never leaves the server.
// Every call, mock or live, is written to model_calls so the UI can show what the model was asked and with which sources,
// and what it used and cost, for which studio and person (server/utils/usage.ts). The base URL is NUXT_META_BASE_URL: the
// Meta Model API directly, or our aiproxy (OpenAI-compatible, same paths) in staging (production once verified).

export interface CandidateDraft {
  kind: string, subject: string, predicate: string, object?: string | null, value?: string | null, statement: string, quote: string
  time?: { from?: string, to?: string, precision?: 'exact' | 'approximate' }
  confidence?: number
  /** What the AI says each name is (NAME_TYPES); "none" = not a name with its own identity. Feeds the wiki only. */
  subject_type?: string | null, object_type?: string | null
}

export interface RuleViolation { fact_id: string, rationale: string, confidence: number }

// v9/v4/v4/v3/v3/v4 (c138, c147): every text prompt ends with the project's language rule (server/utils/language.ts): the
// human-readable fields in the project's language, names, quotes and the structured fields as they were.
// extract-v10 (c171, prompt B of the c170 study): read the whole document, keep only continuity-relevant facts, one candidate
// per fact, leave out what the document marks as not decided, at most 20 candidates (EXTRACT_CAP, enforced in code too).
export const PROMPT_VERSIONS = { extract: 'extract-v10', answer: 'answer-v5', rule_check: 'rule-check-v4', image: 'image-v1', research: 'research-v2', continuity: 'continuity-v3', critic: 'critic-v4', transcribe: 'transcribe-v1' } as const
/** Prompts that are not a purpose of their own (they run on a purpose's model and wallet, and record this version). */
export const OTHER_PROMPT_VERSIONS = { reword: 'reword-v1', calendar: 'calendar-v1', entity: 'entity-from-doc-v1', entity_names: 'entity-names-v2', entity_facts: 'entity-facts-v1' } as const

// A bundled sample's load replays its recording even on a live server (the request sets event.context.sampleReplay): the
// recordings are what the samples are, loading them takes seconds instead of minutes of model calls, and the trace says
// mock:recorded-fixtures. Everything after the load (your own documents, scans, Ask, research) runs live.
const sampleReplay = () => { try { return !!useEvent().context.sampleReplay } catch { return false } }
// purpose: whose model a live call uses (site settings, server/utils/settings.ts; default extraction's, the label /api/me shows).
export function modelInfo(purpose: ModelPurpose = 'extract') {
  if (!isLiveMode() || sampleReplay()) return { mode: 'mock', id: 'mock:recorded-fixtures', label: 'AI' }
  const modelId = modelFor(purpose)
  return { mode: 'live', id: modelId, label: liveModelLabel(modelId) }
}

// A site admin's system prompt override is used only on live calls (recorded output is what it is), and marks the prompt
// version "+o<hash8>" so traces, critic opinions, research notes and /metrics never pass an overridden prompt off as the code's.
const overrideInUse = (purpose: string) => (modelInfo().mode === 'live' ? promptOverride(purpose) : undefined)
// Recorded output (samples, guest demos, gold sets) was made with older prompts and replays as recorded, so a replay never claims
// the new prompt (c171). A replayed extraction records the version its set's recording names (recordedVersion: the
// candidates.json note, e.g. Sherlock extract-v4, Oz and Alice extract-v5); a recording that names none falls back to this,
// the version replays were traced with before extract-v10.
const RECORDED_VERSIONS: Partial<Record<keyof typeof PROMPT_VERSIONS, string>> = { extract: 'extract-v9' }
export function promptVersion(purpose: keyof typeof PROMPT_VERSIONS) {
  if (modelInfo().mode !== 'live') return RECORDED_VERSIONS[purpose] ?? PROMPT_VERSIONS[purpose]
  const o = overrideInUse(purpose)
  return `${PROMPT_VERSIONS[purpose]}${o ? overrideMark(o) : ''}`
}
export const systemPrompt = (purpose: keyof typeof PROMPT_VERSIONS, code: string) => overrideInUse(purpose) ?? code
/** The reasoning effort a live chat call sends for a purpose (undefined: none, the model's own default). */
const liveEffort = (purpose: ModelPurpose) => (modelInfo().mode === 'live' ? effortFor(purpose) || undefined : undefined)

// Images have no recorded fallback: in mock mode there is simply no image model.
export function imageModelInfo() {
  const imageModelId = modelFor('image')
  return { live: isLiveMode(), id: imageModelId, label: liveModelLabel(imageModelId) }
}

async function traced<T>(
  purpose: keyof typeof PROMPT_VERSIONS, target: { type: string, id: string }, inputRefs: string[], input: string | null,
  fn: () => Promise<T>, summarize: (r: T) => string, modelId = modelInfo(purpose).id, effort: string | null = null,
  need: Need | false = { input_chars: input?.length ?? 0 }, promptVersionOf: string | null = null,
): Promise<T> {
  // The AI wallet (server/utils/wallet.ts): a live call paid by the studio is checked and reserved before it runs (a refusal
  // throws here, nothing is called or recorded) and settled at its real cost once its row is written. need: what it is expected
  // to use, for the reservation; false = the call makes no provider request (a note in the trace).
  // A call the wallet can't cost gets the AI connections' model lists refreshed first (price-refresh.ts), so a newly allowed model
  // or a newly sent price is used instead of refused.
  if (need !== false) await refreshIfUnpriced(modelId, caller().studio_id, need)
  const hold = need === false ? null : holdForCall(purpose, modelId, need)
  const started = Date.now()
  const version = promptVersionOf ?? promptVersion(purpose)
  // Every provider request fn makes adds its usage to this call's meter (chatJson, generateImages, transcribeChunk); recorded
  // output (a mock: model id) made none and costs nothing. A request that failed after its reply (bad JSON) still counts.
  const metered = withMeter(fn)
  const record = (status: string, summary: string | null, error: string | null) => {
    const usage = meterUsage(metered.meter, modelId.startsWith('mock:'))
    const id = newId('mc')
    try {
      useDb().prepare(`insert into model_calls (id, purpose, model_id, answered_model, prompt_version, target_type, target_id, input_refs, input, status,
      latency_ms, output_summary, error, created_at, project_id, effort, tokens, ${METER_COLUMNS}) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, purpose, modelId, meterAnsweredModel(metered.meter, modelId.startsWith('mock:')), version, target.type, target.id, JSON.stringify(inputRefs), input,
        status, Date.now() - started, summary, error, now(), pid(), effort,
        usage.input_tokens != null ? usage.input_tokens + (usage.output_tokens ?? 0) : null, ...meterValues(modelId, usage))
    } finally {
      settleCall(hold, id, modelId, usage)
    }
  }
  try {
    const result = await metered.run()
    record('ok', summarize(result), null)
    return result
  } catch (e) {
    record('failed', null, (e as { detail?: string }).detail ?? (e as Error).message)
    throw e
  }
}

export function apiKey() {
  const { metaApiKey } = useRuntimeConfig()
  if (!metaApiKey) {
    console.error('[model] NUXT_META_API_KEY is not set')
    throw notConfiguredError('model')
  }
  return metaApiKey
}

// One plain sentence for every way a Meta Model API call can fail. Never falls back to recorded output.
// The provider's own words (status, error code, its message, a socket error) are for a site admin (operator-text.ts): everyone
// else gets what happened in a sentence (busy, too slow, not available). The full text stays on the error as `detail`, which the
// model_calls trace records; it is not one of the fields a response carries.
export function apiFailure(
  e: { statusCode?: number, data?: { error?: { code?: string, message?: string }, detail?: string }, name?: string, message: string, cause?: { code?: string } },
  what = 'Model call failed', after = 'Nothing was replaced with recorded output.',
) {
  const code = e.data?.error?.code, detail = (e.data?.error?.message ?? e.data?.detail)?.replace(/\.$/, '')
  const timedOut = e.name === 'TimeoutError' || /timeout|aborted/i.test(e.message)
  const why = e.statusCode === 402 ? 'billing is not set up for this AI provider key (402)'
    : e.statusCode === 401 || e.statusCode === 403 ? `the AI provider rejected the key (${e.statusCode})`
    : e.statusCode === 429 ? 'rate limited by the AI provider (429)'
    : !e.statusCode ? (timedOut ? 'the AI provider timed out' : `could not reach the AI provider (${e.cause?.code ?? e.message})`)
    : `AI provider error ${e.statusCode}`
  const plain = e.statusCode === 429 ? 'the AI service is busy right now. Try again in a minute'
    : !e.statusCode && timedOut ? 'the AI service took too long to answer'
    : e.statusCode === 400 || e.statusCode === 404 || e.statusCode === 422 ? 'the AI service couldn’t handle this request'
    : 'the AI service isn’t available right now'
  const full = `${what}: ${why}${code || detail ? ` — ${[code, detail].filter(Boolean).join(': ')}` : ''}. ${after}`
  return operatorError({ statusCode: 503, statusMessage: 'MODEL_UNAVAILABLE', plain: `${what}: ${plain}. ${after}`, detail: full })
}

// schema: a JSON schema the output is constrained to (response_format json_schema); the reply is still parsed and validated.
// reasoningEffort: sent as reasoning_effort (Muse defaults to "high" without it; "none" is refused with json_schema).
// onUsage: the reply's token usage, for the model_calls trace.
export interface ChatUsage { prompt_tokens?: number, completion_tokens?: number, completion_tokens_details?: { reasoning_tokens?: number } }
async function chatJson(system: string, user: string, opts: { schema?: { name: string, schema: object }, model?: string, reasoningEffort?: string, onUsage?: (u: ChatUsage) => void } = {}) {
  const { metaBaseUrl, modelId } = useRuntimeConfig()
  const res = await $fetch<{ model?: unknown, choices: { message: { content: string } }[], usage?: ChatUsage }>(`${metaBaseUrl}/chat/completions`, {
    method: 'POST',
    timeout: 180_000, // a whole chapter's extraction on Muse can take over a minute even at low effort
    headers: { Authorization: `Bearer ${apiKey()}` },
    body: {
      model: opts.model ?? modelId, temperature: 0, messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      ...(opts.schema && { response_format: { type: 'json_schema', json_schema: { ...opts.schema, strict: true } } }),
      ...(opts.reasoningEffort && { reasoning_effort: opts.reasoningEffort }),
    },
  }).catch((e) => { throw apiFailure(e) })
  meterModel(res.model)
  if (res.usage) opts.onUsage?.(res.usage)
  const text = res.choices?.[0]?.message?.content ?? ''
  // No usage block: estimated from what was sent and received (chars/4) and flagged, never recorded as free.
  const used = providerTokens(res.usage)
  meterRequest(used ?? { input_tokens: estimateTokens(system.length + user.length), output_tokens: estimateTokens(text.length), missing: true })
  try {
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
  } catch {
    throw createError({ statusCode: 502, statusMessage: 'MODEL_BAD_OUTPUT', message: 'Model call failed: the model did not return valid JSON.' })
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

interface PromptFact { id: string, statement: string, subject: string, predicate: string, object: string | null }

// Facts as the model sees them: statement and quote as written, plus the structured subject/object analysis uses. After a
// merge those carry the kept name while the wording may not, so the identity notes say which names a person decided are one entity.
// With a calendar picker (answers), a timed fact also gets its story time in its own timeline's calendar (calendars().forFact),
// so answers say dates.
function factLines(facts: (PromptFact & { time_label?: string | null, locked_source?: { title: string } | null, override_of?: { published_fact_id: string, start_label: string, explanation: string | null } | null, overridden_by?: { new_fact_id: string, start_label: string }[] })[], cal?: (f: PromptFact) => StoryCalendar) {
  // Prefer a citation that supports the fact; with only prior_source history, label it `earlier wording:` and never `quote:`.
  const quote = useDb().prepare(`select quote, support from evidence where fact_id = ? and verified = 1 and repinned_to is null
    order by case when coalesce(support, 'supports') != 'prior_source' then 0 else 1 end, rowid limit 1`)
  return facts.map((f) => {
    const q = quote.get(f.id) as { quote: string, support: string | null } | undefined
    const time = cal && f.time_label ? `\n  time: ${calendarText(f.time_label, cal(f))}` : ''
    const notes: string[] = []
    if (f.locked_source) notes.push(`published in "${f.locked_source.title}"`)
    if (f.override_of) notes.push(`from ${f.override_of.start_label} on (changes published fact ${f.override_of.published_fact_id}${f.override_of.explanation ? `: ${f.override_of.explanation}` : ''})`)
    if (f.overridden_by?.length) notes.push(f.overridden_by.map(o => `changed from ${o.start_label} on by ${o.new_fact_id}`).join('; '))
    const cite = q ? (q.support === 'prior_source' ? `\n  earlier wording: "${q.quote}"` : `\n  quote: "${q.quote}"`) : ''
    return `[${f.id}] ${f.statement}\n  subject: ${f.subject}; predicate: ${f.predicate}; object: ${f.object ?? '-'}${time}${notes.length ? `\n  note: ${notes.join('; ')}` : ''}${cite}`
  }).join('\n')
}
function identityNotes(facts: PromptFact[]) {
  const used = new Set(facts.flatMap(f => [normName(f.subject), normName(f.object)]))
  const merges = (useDb().prepare('select name, canonical, merged_at from entity_merges where project_id = ? order by rowid').all(pid()) as { name: string, canonical: string, merged_at: string }[])
    .filter(m => used.has(normName(m.canonical)) && normName(m.canonical) !== normName(m.name))
  return merges.length
    ? `\n\nSame entity (a person merged these names; statements and quotes may still use the old one):\n${merges.map(m => `- "${m.name}" is "${m.canonical}" (merged ${m.merged_at.slice(0, 10)})`).join('\n')}`
    : ''
}

// The demo sets with a recorded run. Recorded output is replayed only for a sample's own text: the sha256 of the imported
// content must equal the sha256 of one of the set's source files (docs/ or v2/). A file that merely shares a sample's name
// gets nothing, so an unrelated upload never receives another story's candidates.
const RECORDED_SETS = ['broken-tide', 'ashbell-pass', 'sherlock-holmes', 'oz', 'alice']
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
let sources: Promise<Map<string, { set: string, filename: string, candidates?: CandidateDraft[] }>> | undefined
const recordedSources = () => sources ??= (async () => {
  const assets = useStorage('assets:server')
  const map = new Map<string, { set: string, filename: string, candidates?: CandidateDraft[] }>()
  // A sample recording's transcript is a source like the docs: its recorded candidates replay for that exact text only.
  for (const r of await recordedRecordings()) map.set(sha(transcriptOf(r.turns).content), { set: r.set, filename: r.file, candidates: r.candidates })
  for (const set of RECORDED_SETS) {
    for (const dir of ['docs', 'v2']) {
      for (const key of await assets.getKeys(`${set}:${dir}`)) {
        const text = await assets.getItem<string>(key)
        if (text) map.set(sha(String(text)), { set, filename: key.split(':').pop()! })
      }
    }
  }
  return map
})()
const recordedCandidates = async (text: string) => (await recordedReplay(text))?.candidates
// The recorded candidates for a sample's own text and the extraction prompt version its set's recording names (null: none named).
const recordedReplay = async (text: string) => {
  const src = (await recordedSources()).get(sha(text))
  if (!src) return undefined
  const file = await useStorage('assets:server').getItem<Record<string, unknown>>(`${src.set}:candidates.json`)
  const candidates = src.candidates ?? (file?.[src.filename] as CandidateDraft[] | undefined)
  return candidates && { candidates, version: recordedVersion(file?._note) }
}
/** The extraction prompt a recording names in its note ("…, prompt extract-v5, …"), else null. */
export const recordedVersion = (note: unknown) => (typeof note === 'string' ? /\bprompt (extract-v\d+)\b/.exec(note)?.[1] ?? null : null)

// Recorded mode only has extraction output for the demo sets' own source texts.
export async function hasRecordedExtraction(text: string) {
  return !!(await recordedCandidates(text))
}

// Live output is checked before it reaches the review queue: an item without the text fields a fact needs is dropped (and
// counted in model_calls), a kind outside the six becomes "event" (located_at) or "claim". A story time that isn't
// "D<day>" / "D<day> HH:MM" (or a date in the project's calendar, converted to one here) drops the whole item, with the raw time in model_calls: the time is part of what the fact claims
// (where someone is *when*), so keeping it timeless would change its meaning, and a half-read fact never reaches review.
// The quote itself is judged later, verbatim, by extractInto.
const KINDS = ['character', 'location', 'relationship', 'event', 'rule', 'claim']
export const NAME_TYPES = ['character', 'location', 'item', 'faction', 'event', 'other', 'none'] as const
const nameType = (v: unknown) => (NAME_TYPES as readonly unknown[]).includes(v) ? v as string : null
const field = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
export function cleanCandidates(raw: unknown, cal: StoryCalendar = DAYS) {
  const list = Array.isArray(raw) ? raw : []
  const badTimes: string[] = []
  const kept = list.flatMap((c): CandidateDraft[] => {
    const subject = field(c?.subject), predicate = field(c?.predicate), statement = field(c?.statement), quote = typeof c?.quote === 'string' ? c.quote : ''
    if (!subject || !predicate || !statement || !quote.trim()) return []
    const kind = KINDS.includes(c.kind) ? c.kind : predicate === 'located_at' ? 'event' : 'claim'
    const said = isPlainObject(c.time) ? { from: field(c.time.from), to: field(c.time.to) } : null
    // A date in the project's calendar becomes its "D<day>" form here, the one form stored.
    const t = said ? { from: toDayLabel(said.from, cal) || undefined, to: toDayLabel(said.to, cal) || undefined } : null
    // null / "" / {} (or only a precision) mean no time; anything else must parse.
    if ((c.time != null && c.time !== '' && !t) || ((t?.from || t?.to) && parseStoryRange(t.from, t.to).bad)) {
      badTimes.push(JSON.stringify(said ? [said.from, said.to].filter(Boolean).join(' – ') : c.time))
      return []
    }
    if (t?.to && t.to === t.from) delete t.to // a point in time, not a range
    const confidence = typeof c.confidence === 'number' && c.confidence >= 0 && c.confidence <= 1 ? c.confidence : undefined
    const detail = asDetail({ predicate, object: field(c.object) || null, value: field(c.value) || null })
    return [{ kind, subject, ...detail, statement, quote, confidence, subject_type: nameType(c.subject_type), object_type: detail.object ? nameType(c.object_type) : null,
      ...(t && (t.from || t.to) && { time: { ...t, precision: c.time.precision === 'approximate' ? 'approximate' : 'exact' } }) }]
  })
  return { kept, malformed: list.length - kept.length - badTimes.length, badTimes }
}
/** extract-v10: the most candidates one document's extraction stores; the prompt says it and the code keeps the model's first ones. */
export const EXTRACT_CAP = 20
const dropNote = (d: { malformed: number, badTimes: string[], overCap?: number }) => [
  d.malformed && `${d.malformed} malformed`,
  d.overCap && `${d.overCap} over the cap of ${EXTRACT_CAP}`,
  d.badTimes.length && `${d.badTimes.length} with unreadable time ${d.badTimes.slice(0, 3).join(', ')}${d.badTimes.length > 3 ? ', …' : ''}`,
].filter(Boolean).join('; ')

// document_kind (extract-v6): what the model read the document as, "story" (a chapter, scene, episode or script) or "reference"
// (lore, character notes, an outline, worldbuilding); the importer sets the document's kind from it unless a person chose one.
// Absent in recorded output (the recordings predate it) and when the model gives anything else.
// The code's system prompts. A site admin may override one (server/utils/settings.ts); systemPrompt() uses it on live calls.
export const EXTRACT_PROMPT = `You extract narrative canon candidates from story documents (a game's lore and scripts, a series' episodes, a novel's chapters) for a canon tracker that keeps a story world consistent. Return only JSON {"document_kind":"story|reference","candidates":[...]}.
document_kind: "story" when the document is the story's own text (a chapter, a scene, an episode or a script: what happens, told or performed), "reference" when it is material about the story (lore or worldbuilding notes, character sheets, an outline or synopsis, a glossary, a series bible).
Each candidate: {"kind":"character|location|relationship|event|rule|claim","subject":"short entity name","subject_type":"character|location|item|faction|event|other|none","predicate":"snake_case verb","object":"entity name or null","object_type":"character|location|item|faction|event|other|none, or null when object is null","value":"number for measurable rules (e.g. travel minutes), the answer of a single-valued detail, or null","statement":"one plain sentence","quote":"EXACT verbatim substring of the document that supports it","time":{"from":"D<day> HH:MM","to":"D<day> HH:MM","precision":"exact|approximate"} or omitted,"confidence":0-1}.
kind is exactly one of those six words (a "located_at" fact is kind "event").
How to work: read the whole document first and decide what in it a writer must keep consistent later; then write candidates for those facts only. You are building a short list for a person who reviews every item, not a sentence-by-sentence summary of the text.
What counts (continuity-relevant): who someone is (identity, role, name, age, origin); where someone is and when; plot events and state changes (someone arrives, leaves, dies, is hurt, learns something that changes what they do, changes side; something breaks, opens, is built or destroyed); relationships and how they change; world rules (what the world allows, forbids, costs or causes); single-valued details a later scene could contradict.
What does not count: wording that only restates a sentence; mood, looks, scenery, atmosphere; passing gestures and movements with no consequence (someone stands up, walks to a panel, looks at a screen, keeps a phone at their ear); a line of dialogue, unless the line itself is a decision, an order, a claim the plot depends on, or reveals a fact; general real-world knowledge the text explains (how a machine or a physical process works in our world), unless the story makes it a rule of its own world.
One fact, one candidate: merge everything the document says about one fact into one candidate, even when it says it in several places or several clauses; never write the same fact twice with different wording, tense or time precision. Traits of one thing that belong together and would be checked together (a creature's body plan, a place's layout) are one candidate; split only facts that could each be contradicted on their own later.
Status: state as fact only what the document gives as true in the story. When the document marks material as not decided (a document or section labelled not canon, a proposal, an option, a suggestion, an open question, a draft idea, "TBD", or a marker such as [candidate] or [open]), leave it out, unless the document marks that item as the author's own decision; a list of possible options is never a fact about any one of them. What a character believes, guesses or says is that character's claim (the statement says so), not a fact about the world.
Cap: at most 20 candidates per document. Most documents need far fewer: a short note may have 3, a long scene 10 to 15. When more than 20 facts qualify, keep the ones later scenes are most likely to contradict (identities, deaths and injuries, where people are, rules, relationships, events that change the situation). Never pad the list to reach a number.
Quotes: copy one contiguous span character-for-character, keeping the document's capitalisation and punctuation. A quote never spans two paragraphs, never skips words and never joins separate sentences; when speech is broken by "she says" or similar, quote one side of it only. Prefer the single sentence that supports the fact.
Names: subject and object are names or short nouns, never a clause or a sentence ("Drebber", not "the man was not old"). A character is named the way the story itself names them most often, the same way in every fact: often the first name without rank ("Captain Mara Vell" → "Mara"), or the surname when that is what the story uses ("Holmes"); keep a title that is part of the name everyone uses ("Old Tobin", "Mother Hale"). When a list of names this project already uses is given, reuse those exact names. A place is named as the text names it, without "the", and as the named place rather than a part of it ("Harbour Gate", not "the stairs of the Harbour Gate"). The object is a bare entity name.
Name types: subject_type and object_type say what the name is, for the story's wiki. character = a person or creature with a name (or a named role the story treats as one, "the Lamplighter"); location = a named place; item = a named or unique object; faction = a group, regiment, family, order or company; event = a named event ("the Battle of Maiwand"); other = something else with its own identity. none = not a name at all: a description, a role, a substance, a body part, an activity or a common thing ("first-class chemist", "poisons", "his finger", "rooms with Watson", "violin-playing"). Give the same name the same type every time.
Predicates:
- "located_at": a character is at a place on a story day (object = the place). Use it whenever the text puts someone somewhere on a given day, even if the sentence is about what they do there.
- "travel_time": how long a journey takes; subject = start place only, object = destination only, value = minutes as a number, kind "rule" (e.g. {"kind":"rule","subject":"Harbour Gate","predicate":"travel_time","object":"Lighthouse","value":30}).
- "rule": a law of the world that holds for anyone and that a story event could break (a curse, the cost of a ritual or magic, what a magical item or place does to people). kind "rule", predicate "rule", subject = the thing the rule is about, statement = the rule as written. Customs, opening hours, a character's habit, choice or order are claims, not rules.
- Relationships (kind "relationship"): one predicate per bond, the same one every time it appears (e.g. "sworn_to"), with the same subject and object (for a two-way bond such as partners or siblings, the two names in alphabetical order). A bond that ended gets time.to = when it ended; a bond stated as active at a time gets time.from = that time.
- "is" only with an object that says what the subject is (e.g. "keeper of the Solen Lighthouse").
- Single-valued details: when the text states a detail that can have only one answer at a time — where someone's wound or scar is, eye or hair colour, age, first or full name, year or place of birth, who someone's spouse, landlord or employer is, whether someone is alive or dead, what a place or ship is called — make it its own candidate with predicate "<detail>_is" (snake_case, the plain general name of the detail: "wound_location_is", "first_name_is", "eye_colour_is", "spouse_is"), value = the answer in a few of the text's own words, object null, never "has" or "is". Examples: "the sabre cut on her left arm still ached" → {"kind":"character","subject":"Mara","predicate":"wound_location_is","value":"left arm","statement":"Mara's wound is in her left arm."}; "her husband, Tom Vell" → {"subject":"Mara","predicate":"spouse_is","value":"Tom Vell"}. Name the same detail the same way every time it comes up, so answers from different documents can be compared. A detail that changes during the story gets the time it holds. Never use "_is" for something that can have several answers at once (skills, friends, possessions). A state that something goes into during the story (an injury it takes, a voice it loses, a part that breaks, a mood) is an event with its time, not an "_is" detail; keep "_is" for a detail the text gives as simply how things are (where an old wound is, eye colour, a name).
Time: only for facts that happen on a stated story day ("on Day 3", "D-3650"). Identities, traits, rules, background and daily routines ("every evening", "at eight each day") get no time. "D<day> HH:MM" when the text gives a clock time (precision "exact"). When it names only a part of the day ("at dusk", "around evening") use precision "approximate" with a range covering that part of the day. Otherwise use day-only "D<day>" (never 00:00-23:59, never a guessed range). Days before D1 are D0, D-1, D-3650 …. When a story calendar is given before the document, a date the text states in that calendar counts as a stated story day: write it as that date (or its D<day>), as the note says.
The statement never repeats the time. When a candidate has a time, its statement says what happens without the story day or the clock time, in whatever language it is written ("Thomas finds the signal.", never "Thomas finds the signal on Day 3 at 08:00.", "Gün 0'da Thomas sinyali bulur." or "Thomas finds the signal (D3)."): the day and the clock go in time only. A calendar date the text gives ("on 12 March 2031") goes in time too, when a story calendar is given before the document, not in the statement. A time that is part of the fact itself stays in the statement and goes in value (the hour a ship departs; "the train leaves at nine" as a rule), and so does a time relative to another event ("two days after the crash"): that is not the candidate's own story time.
Do not invent facts. Figurative language ("my sister in all but blood") is NOT a literal relationship; skip it or give it low confidence.`
export const ANSWER_PROMPT = `Answer questions about a story using ONLY the numbered canon facts given. Return JSON {"answer": string or null, "fact_ids": [ids used]}.
Each fact's subject and object are the canonical entity names; names listed under "Same entity" refer to one entity.
Answer with what the facts state, citing every fact you use. A fact with a story time holds at that time: when the question names no time, answer with the times the facts give (for example "On day 4, Ilsa is at the mill at 06:00 and at the chapel at 12:00."). When the question names a time, use only facts that hold then.
If no fact answers the question, return {"answer": null, "fact_ids": []}. Never guess and never use outside knowledge.`
export const RULE_CHECK_PROMPT = `You check a story's world rule against its accepted facts. Return JSON {"violations":[{"fact_id":"...","breaks_rule":true,"rationale":"one sentence: what in the fact contradicts the rule","confidence":0-1}]}.
Each fact's subject and object are the canonical entity names; names listed under "Same entity" refer to one entity.
A fact breaks the rule only when the fact and the rule cannot both be true: the situation the rule covers happened (for example, the act it is about was done), and the fact shows something the rule says cannot follow. A fact that is consistent with the rule, that is about a time or case the rule does not cover, that only mentions the same thing, or that needs extra assumptions to clash is not a violation: leave it out. If you are unsure, leave it out.
Return {"violations":[]} if none.`

export type DocumentKindReading = 'story' | 'reference'
// prompt_version: what the candidates' origin records (the live prompt, or a replay's recorded version), the same as the trace.
export async function extractCandidates(doc: { id: string, filename: string, title: string, text: string, names?: string[] }) {
  let dropped = ''
  // The document's timeline calendar: the prompt says it, and dates the AI writes are read with it (server/utils/calendar.ts).
  const cal = calendars().forDocument(doc.id)
  const calendarNote = calendarPrompt(cal)
  const replay = modelInfo().mode === 'mock' ? await recordedReplay(doc.text) : undefined
  const version = replay?.version ?? promptVersion('extract')
  // The prompt sent and the version recorded are read together, before any wait (the price refresh in traced() can await): a
  // site admin saving an override meanwhile must not leave the trace naming another prompt than the one sent (c171r2).
  const system = withLanguage(systemPrompt('extract', EXTRACT_PROMPT), 'extract')
  const result = await traced('extract', { type: 'document', id: doc.id }, [doc.id], null, async (): Promise<{ candidates: CandidateDraft[], document_kind?: DocumentKindReading }> => {
    if (modelInfo().mode === 'mock') return { candidates: replay?.candidates ?? [] }
    const out = await chatJson(
      system,
      `${doc.names?.length ? `Names this project already uses (write a name exactly like this when the document means the same one; other names it goes by follow "="):\n${doc.names.join('\n')}\n\n` : ''}${calendarNote ? `${calendarNote}\n\n` : ''}Document: ${doc.title}\n\n${doc.text}`,
      { model: modelFor('extract'), reasoningEffort: liveEffort('extract') || 'low' },
    )
    const { kept: clean, ...bad } = cleanCandidates(out.candidates, cal)
    // The cap (c171): the model's first EXTRACT_CAP usable candidates, in its order; the cut is in the trace's dropped note.
    const kept = clean.slice(0, EXTRACT_CAP)
    dropped = dropNote({ ...bad, overCap: clean.length - kept.length })
    return { candidates: kept, ...((out.document_kind === 'story' || out.document_kind === 'reference') && { document_kind: out.document_kind as DocumentKindReading }) }
  }, r => `${plural(r.candidates.length, 'candidate')}${r.document_kind ? `, read as ${r.document_kind}` : ''}${dropped ? ` (dropped: ${dropped})` : ''}`, undefined, liveEffort('extract') ?? null,
  { input_chars: EXTRACT_PROMPT.length + LANGUAGE_RULES.extract('').length + doc.text.length + (doc.names ?? []).join('\n').length + calendarNote.length }, version)
  return { ...result, prompt_version: version }
}

// Returns a null answer when the model is offline; the caller then shows related sources only.
// answer-v3: v2's "if the facts do not fully support an answer, return null" made the model refuse a question without a
// time ("Where is Mara?") whenever canon places her at several times; now it answers with the times, and stays null when no
// fact answers (or none holds at the time asked).
// answer-v5: each timed fact carries its story time in its timeline's calendar, so an answer says "12 March 2031", not "D1".
export function answerFromCanon(question: string, traceId: string, facts: (PromptFact & { time_label?: string | null })[]) {
  const cals = calendars()
  const input = `Facts:\n${factLines(facts, f => cals.forFact(f))}${identityNotes(facts)}`
  return traced('answer', { type: 'question', id: traceId }, facts.map(f => f.id), input, async () => {
    if (modelInfo().mode === 'mock') return { answer: null as string | null, factIds: [] as string[] }
    const out = await chatJson(
      withLanguage(systemPrompt('answer', ANSWER_PROMPT), 'answer'),
      `${input}\n\nQuestion: ${question}`,
      { model: modelFor('answer'), reasoningEffort: liveEffort('answer') },
    )
    return { answer: typeof out.answer === 'string' ? out.answer : null, factIds: Array.isArray(out.fact_ids) ? out.fact_ids as string[] : [] }
  }, r => (r.answer ? `answer citing ${plural(r.factIds.length, 'fact')}` : 'no answer'), undefined, liveEffort('answer') ?? null,
  { input_chars: ANSWER_PROMPT.length + input.length + question.length })
}

// Semantic check: which accepted facts break a world rule? Model-suggested; a person decides.
export function checkRule(rule: PromptFact, facts: PromptFact[]) {
  const input = `Rule:\n${factLines([rule])}\n\nFacts:\n${factLines(facts)}${identityNotes([rule, ...facts])}`
  return traced('rule_check', { type: 'fact', id: rule.id }, facts.map(f => f.id), input, async (): Promise<RuleViolation[]> => {
    if (modelInfo().mode === 'mock') {
      // The recorded checks of the sample the rule is cited from (its evidence, prior sources included), and no other.
      const hashes = useDb().prepare('select distinct d.sha256 from evidence e join documents d on d.id = e.document_id where e.fact_id = ?').all(rule.id) as { sha256: string }[]
      const map = await recordedSources()
      const set = hashes.map(h => map.get(h.sha256)?.set).find(Boolean)
      const runs = set ? (await useStorage('assets:server').getItem<{ rule_contains: string, violations: { statement: string, rationale: string, confidence: number }[] }[]>(`${set}:rule-checks.json`)) ?? [] : []
      const run = runs.find(r => rule.statement.includes(r.rule_contains))
      return (run?.violations ?? []).flatMap((v) => {
        const fact = facts.find(f => f.statement === v.statement)
        return fact ? [{ fact_id: fact.id, rationale: v.rationale, confidence: v.confidence }] : []
      })
    }
    const out = await chatJson(
      withLanguage(systemPrompt('rule_check', RULE_CHECK_PROMPT), 'rule_check'),
      input,
      { model: modelFor('rule_check'), reasoningEffort: liveEffort('rule_check') },
    )
    const ids = new Set(facts.map(f => f.id))
    return (Array.isArray(out.violations) ? out.violations as (RuleViolation & { breaks_rule?: boolean })[] : [])
      .filter(v => ids.has(v.fact_id) && v.breaks_rule !== false).map(({ fact_id, rationale, confidence }) => ({ fact_id, rationale, confidence }))
  }, r => plural(r.length, 'violation'), undefined, liveEffort('rule_check') ?? null, { input_chars: RULE_CHECK_PROMPT.length + input.length })
}

// The Critic: a second model reading of verified candidates before a person decides (server/utils/critic.ts builds the items).
// Each item is a pending candidate whose quote is verbatim in its passage, the passage itself, and the accepted canon about
// the same names (for duplicates). It returns opinions only; cleanOpinions (shared/utils/review.ts) drops any that don't hold
// together and turns a "needs edit" that changes none of the fields conflicts and impact read into a keep. Recorded mode
// replays the opinions recorded for a sample's own text (critic.json of the set whose document the candidate cites, by
// statement), and nothing for any other text.
export interface CriticItem extends PromptFact {
  kind: string, value: string | null, time_label: string | null, quote: string, passage: string, before: string[], after: string[], source: string, sha256: string
  canon: (PromptFact & { time_label: string | null })[]
}
const indent = (text: string) => text.split('\n').map(l => `    ${l}`).join('\n')
type RecordedOpinion = Omit<CriticDraft, 'fact_id' | 'verdict' | 'reason'> & { verdict: string, reason: string }
// NUXT_CRITIC_MODEL_ID: the Critic can run on another model than extraction (e.g. muse-wonder-1.0); empty = NUXT_MODEL_ID.
// The site setting model.critic overrides both.
export const criticModelId = () => modelInfo('critic').id
const str = { type: 'string' }
const orNull = { type: ['string', 'null'] }
// Built on call, not at import: scripts import this file without Nuxt's auto-imports.
const criticSchema = () => ({ name: 'critic_opinions', schema: {
  type: 'object', additionalProperties: false, required: ['opinions'],
  properties: { opinions: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['id', 'statement', 'verdict', 'reason', 'duplicate_of', 'explanation', 'suggestion'],
    properties: {
      id: str, statement: str, verdict: { type: 'string', enum: Object.keys(CRITIC_VERDICTS) }, reason: { type: 'string', enum: Object.keys(CRITIC_REASONS) },
      duplicate_of: orNull, explanation: str,
      suggestion: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['statement', 'subject', 'predicate', 'object', 'time'],
        properties: { statement: str, subject: str, predicate: str, object: orNull, time: orNull } }] },
    },
  } } },
} })
export const CRITIC_PROMPT = `You are the Critic: a second, careful reader of fact candidates that another model extracted from a story's source documents. A person decides on each candidate after reading your opinion; you change nothing.
For each candidate you get its statement and structured fields, its quote (already checked to appear word for word in the passage), the passage it comes from (marked >>> <<<, with the paragraphs just around it for context such as the scene's place and day), and the accepted canon facts about the same names.
Return only JSON {"opinions":[{"id":"<candidate id>","statement":"<the candidate's statement, copied exactly>","verdict":"keep|reject|needs_edit","reason":"figurative|not_stated|ambiguous_time_place|duplicate|wrong_subject|ok","duplicate_of":"<canon fact id> or null","explanation":"one short sentence about this candidate only","suggestion":{"statement":"...","subject":"...","predicate":"...","object":"... or null","time":"... or null"} or null}]} with one opinion per candidate, in the order given. Judge each candidate on its own: its explanation talks about its own statement and passage, never another candidate's.
Keep is the normal verdict. Most candidates are fine. Flag one only for these reasons:
- figurative (reject): the passage uses a figure of speech or a manner of speaking (for example "my sister in all but blood", "a sister of the road", "he was a lion") and the candidate reads it as literal fact.
- not_stated (reject): the passage does not make the core claim (who does or is what, to whom, where, when) at all; the candidate invents it, or says the opposite. If the quote itself says it, it is stated, even when notes around it discuss details, open questions or how a game should show it. A fair summary of what the quote means in its scene is stated (someone who answers a request with "the door stays shut" refuses it). A linking clause the statement adds from the wider story ("after ringing the bell", "because she promised") is wording, not a reason to reject.
- duplicate (reject): one of the accepted canon facts listed for this candidate already says the same thing (same people, same relation, same place and time); give its id in duplicate_of.
- wrong_subject (needs_edit): the fact is true of someone or something other than its subject or object.
- ambiguous_time_place (needs_edit): the candidate's time or place is wrong, or more precise than the passage allows.
needs_edit is only for a wrong structured field that conflict and impact checks read: subject, predicate, object (a person or place), time, or when a relationship ends. Its suggestion fixes that field and copies every other field exactly as the candidate has it. A field is wrong only when it names someone or something the fact is not about, or a time or place the passage contradicts; an object that is a party to the fact (the person a refusal answers, the other speaker in a dialogue, the place where it happens) is right. Never use needs_edit for wording, style, a predicate label that means the same, or a detail the statement adds or leaves out: if the fields are right, keep it.
The suggestion's time uses the candidate's format: "D3 14:00", "D3" for some time that day, "D3 14:00 – D3 16:00" for a range, a leading "~ " when approximate, or null for no time. A suggestion never contains a quote. A suggestion's statement says what happens without the story day or clock time its time field holds ("Thomas finds the signal.", not "Thomas finds the signal on Day 3."), in the language it is written; a time that is part of the fact itself, or relative to another event ("two days after the crash"), stays. keep and reject have suggestion null; keep always has reason ok, and the other verdicts never do.
Do not flag:
- paraphrase or wording; details the candidate leaves out;
- which of the statement's parties is the object: when it names a person and a place or thing ("refuses the stranger" or "refuses the gate", "travels with her cousin" or "to the city"), either is right;
- plain restatements: someone who walks to, arrives at, enters or stands at a place at a time "is at" that place then; "takes" and "steals"; "Day 3" and "D3";
- a name the story uses for the same thing: a full or short name ("the Guard" for the Pass Guard, "the bridge" or "it" for the bridge the scene is about), the town, abbey or place the scene is set in, even when this passage only says "the town" or "the abbey";
- a reasonable reading of the passage with its context (who "he" is, where a scene happens, why someone acts);
- design notes, codex entries, gameplay notes and lore documents: they are sources like any scene, and what they state is stated.
If you are unsure, keep it; the person still reads every candidate. Judge only from the passage, its context and the canon given; never use outside knowledge. Each subject and object is a canonical entity name; names listed under "Same entity" refer to one entity.`
// A batch flag its rereads didn't confirm is stored as no opinion; this leaves the reason in the trace.
export const noteCriticUnconfirmed = (factId: string, why: string) =>
  traced('critic', { type: 'fact', id: factId }, [factId], null, async () => [] as CriticDraft[], () => `no opinion stored (${why})`, criticModelId(), null, false)
// reasoning: the reasoning_effort sent on live calls (criticReasoning in critic.ts); it and the tokens used go in the trace.
export function critiqueCandidates(items: CriticItem[], reasoning: string) {
  const asked = new Map(items.map(i => [i.id, { ...i, canon: new Set(i.canon.map(f => f.id)), text: [...i.before, i.passage, ...i.after].join('\n') }]))
  const canonLines = (facts: CriticItem['canon']) => facts.map(f => `[${f.id}] ${f.statement}\n  subject: ${f.subject}; predicate: ${f.predicate}; object: ${f.object ?? '-'}; time: ${f.time_label ?? '-'}`).join('\n')
  const input = items.map(i => [
    `[${i.id}] ${i.statement}`,
    `  kind: ${i.kind}; subject: ${i.subject}; predicate: ${i.predicate}; object: ${i.object ?? '-'}; value: ${i.value ?? '-'}; time: ${i.time_label ?? '-'}`,
    `  quote: "${i.quote}"`,
    `  passage (${i.source}):\n${indent([...i.before, `>>> ${i.passage} <<<`, ...i.after].join('\n\n'))}`,
    i.canon.length ? `  accepted canon about the same names:\n${indent(canonLines(i.canon))}` : '  accepted canon about the same names: none',
  ].join('\n')).join('\n\n') + identityNotes(items.flatMap(i => [i, ...i.canon]))
  let dropped: string[] = []
  let softened = 0
  let usage: ChatUsage | undefined
  const target = items.length === 1 ? { type: 'fact', id: items[0]!.id } : { type: 'batch', id: newId('crit') }
  return traced('critic', target, items.map(i => i.id), input, async (): Promise<CriticDraft[]> => {
    let raw: unknown
    if (modelInfo().mode === 'mock') {
      const map = await recordedSources()
      const files = new Map<string, Record<string, RecordedOpinion> | null>()
      const recorded = async (set: string) => {
        if (!files.has(set)) files.set(set, await useStorage('assets:server').getItem<Record<string, RecordedOpinion>>(`${set}:critic.json`))
        return files.get(set)
      }
      raw = (await Promise.all(items.map(async (i) => {
        const set = map.get(i.sha256)?.set
        const o = set ? (await recorded(set))?.[i.statement] : undefined
        return o ? [{ ...o, id: i.id, statement: i.statement }] : []
      }))).flat()
    } else {
      raw = (await chatJson(withLanguage(systemPrompt('critic', CRITIC_PROMPT), 'critic'), input, { schema: criticSchema(), model: criticModelId(), reasoningEffort: reasoning, onUsage: (u) => { usage = u } })).opinions
    }
    const out = cleanOpinions(raw, asked)
    dropped = out.why
    softened = out.softened
    return out.kept
  }, r => `${plural(r.length, 'opinion')} on ${plural(items.length, 'candidate')}${dropped.length ? ` (dropped ${dropped.length}: ${dropped.join(', ')})` : ''}${softened ? ` (${softened} wording-only edits read as keep)` : ''}${modelInfo().mode === 'mock' ? '' : ` · reasoning effort ${reasoning}${usage?.completion_tokens != null ? `, ${usage.completion_tokens} output tokens (${usage.completion_tokens_details?.reasoning_tokens ?? '?'} reasoning)` : ''}`}`, criticModelId(), modelInfo().mode === 'mock' ? null : reasoning,
  { input_chars: CRITIC_PROMPT.length + input.length, output_tokens: Math.max(2000, 1500 * items.length) })
}

// Rewording (server/utils/language.ts): pending candidates re-phrased, or canon wording proposed, in the project's language.
// Only the statement is written; the structured fields and the quote are context. Runs on extraction's model and wallet (it
// writes candidate text, as extraction does) and records prompt reword-v1, target type "reword". There is no recorded output:
// in recorded mode it is refused before anything is called. cleanRewordings drops a statement that loses a name.
export const REWORD_PROMPT = `You reword fact statements for a story's canon tracker into the project's language. Return only JSON {"statements":[{"id":"<the item's id>","statement":"<the statement in the project's language>"}]}, one per item given, with its id.
Keep the meaning exactly: the same people, places and things, the same relation, time and details. Add nothing and drop nothing: never add a fact, a detail, a reason or a time the statement does not say. Each item's structured fields and quote are there so you read the statement right; do not add them to it.
One plain sentence each, like the original. If a statement is already fully in the project's language, return it unchanged.`
export interface RewordItem { id: string, statement: string, subject: string, predicate: string, object: string | null, value: string | null, time_label: string | null, quote: string | null }
export function rewordStatements(items: RewordItem[], language: string, kind: 'pending' | 'canon', target: { type: string, id: string }) {
  if (modelInfo('extract').mode === 'mock')
    throw createError({ statusCode: 409, statusMessage: 'MODEL_OFFLINE', message: 'Rewording runs on the live AI model, which this workspace doesn’t use. Nothing was changed.' })
  const input = items.map(i => [
    `[${i.id}] ${i.statement}`,
    `  subject: ${i.subject}; predicate: ${i.predicate}; object: ${i.object ?? '-'}; value: ${i.value ?? '-'}; time: ${i.time_label ?? '-'}`,
    ...(i.quote ? [`  quote: "${i.quote}"`] : []),
  ].join('\n')).join('\n\n')
  let why: string[] = []
  return traced('extract', target, items.map(i => i.id), input, async () => {
    const out = await chatJson(`${REWORD_PROMPT}\n\n${LANGUAGE_RULES.reword(language)}`, `${kind === 'canon' ? 'Accepted canon' : 'Pending candidates'}:\n\n${input}`,
      { model: modelFor('extract'), reasoningEffort: liveEffort('extract') || 'low' })
    const r = cleanRewordings(out.statements, items)
    why = r.why
    return { statements: r.statements, dropped: r.why.length }
  }, r => `${plural(r.statements.size, 'statement')} reworded in ${language} (${kind})${why.length ? ` (dropped ${why.length}: ${[...new Set(why)].join(', ')})` : ''}`,
  undefined, liveEffort('extract') || 'low', { input_chars: REWORD_PROMPT.length + input.length, output_tokens: Math.max(2000, Math.ceil(input.length / 3)) }, OTHER_PROMPT_VERSIONS.reword)
}

// The calendar suggestion (server/utils/calendar-suggest.ts): on a project's first import the AI says which story calendar the
// text's dates fit, with the sentences that show it; groundCalendarSuggestion keeps only what those sentences, checked word for
// word against the stored version, say. A chat completion on extraction's model, wallet and routing (purpose extract: it
// reads a source as extraction does), recorded as calendar-v1, target type "calendar". It writes no human text (names and
// quotes are the source's own), so it has no language rule. Never in recorded mode: the caller asks only on a live server.
export const CALENDAR_TEXT_MAX = 40_000
export const CALENDAR_PROMPT = `You read the opening of a story's source text and say which story calendar fits the way the text states when things happen. Return only JSON:
{"kind":"gregorian|custom|days","quotes":["<exact text>"],"start":"YYYY-MM-DD or null","months":[{"name":"<month name>","days":<days in it, or null>}],"start_day":<number or null>,"start_month":"<month name or null>","start_year":<number or null>,"era":"<era label or null>"}
- gregorian: the text gives real-world calendar dates with a day, a month and a year ("12 March 2031", "March 12, 2031"). start = the earliest story date the text states, as YYYY-MM-DD. quotes: the sentences that give the dates, the one with start among them. months, start_day, start_month, start_year and era are empty/null.
- custom: the text dates events in the world's own calendar: month names, years or an era of its own ("the 3rd of Frostmoon, Year 312 of the Second Moon"). months: the month names the text uses, in the calendar's order when the text gives it; days: a month's length only when the text states it, else null. start_day, start_month, start_year: the earliest date the text states in that calendar, null for any part it doesn't state. era: the label written after year numbers ("of the Second Moon", "AS"), else null. quotes: the sentences that name the months, the era and the dates. start is null.
- days: anything else: no dates, days counted from the story's start ("on the third day", "the next morning"), clock times only, weekdays only, or a date without a year. quotes is empty and every other field empty/null.
Each quote is copied character for character from the text: a whole sentence or a part of one, never shortened with "...", reworded or translated. Names stay exactly as the text writes them, in whatever language it is in. Never invent a month, an era, a year or a date the text doesn't give. If unsure, say days.`
const calendarSchema = () => {
  const orNull = (type: string) => ({ type: [type, 'null'] })
  return { name: 'calendar_suggestion', schema: {
    type: 'object', additionalProperties: false, required: ['kind', 'quotes', 'start', 'months', 'start_day', 'start_month', 'start_year', 'era'],
    properties: {
      kind: { type: 'string', enum: ['gregorian', 'custom', 'days'] }, quotes: { type: 'array', items: { type: 'string' } }, start: orNull('string'),
      months: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'days'], properties: { name: { type: 'string' }, days: orNull('integer') } } },
      start_day: orNull('integer'), start_month: orNull('string'), start_year: orNull('integer'), era: orNull('string'),
    },
  } }
}
export function suggestCalendarFromText(doc: { id: string, title: string, text: string }, verify: (quote: string) => SuggestionQuote | null, language?: string | null): Promise<GroundedSuggestion> {
  const input = `Document: ${doc.title}\n\n${doc.text.slice(0, CALENDAR_TEXT_MAX)}`
  const effort = liveEffort('extract') || 'low'
  return traced('extract', { type: 'calendar', id: doc.id }, [doc.id], input, async () => {
    const out = await chatJson(CALENDAR_PROMPT, input, { schema: calendarSchema(), model: modelFor('extract'), reasoningEffort: effort })
    return groundCalendarSuggestion(out, verify, language)
  }, (r) => {
    const s = r.suggestion
    if (!s) return `no calendar suggestion: ${r.why}`
    return s.kind === 'gregorian' ? `suggested real dates, Day 1 = ${s.start} (${plural(s.quotes.length, 'verified quote')})`
      : `suggested the world's own calendar: ${s.months.map(m => m.name).join(', ')}${s.era ? `, era "${s.era}"` : ''} (${plural(s.quotes.length, 'verified quote')})`
  }, undefined, effort, { input_chars: CALENDAR_PROMPT.length + input.length, output_tokens: 2000 }, OTHER_PROMPT_VERSIONS.calendar)
}

// The names step reads at most this much of a document.
export const ENTITY_TEXT_MAX = 100_000

// Entity generation (server/utils/entity-generation.ts, c182). Two calls on extraction's model, wallet and routing (purpose
// extract), target type "entity_run":
// - the names step (entity-names-v2, c209 / G4): the entities the story carries in a document, each with a verbatim mention (checked by the caller),
//   narrowed to what an instruction asks for; the caller matches them against the project's pages and asks one same-person
//   question per ambiguous name;
// - per entity (extractEntityFacts, entity-facts-v1): the facts the document states about that one entity, each with a quote;
//   the caller checks every quote word for word and drops anything the instruction says but the text doesn't.
// Never in recorded mode (the route refuses first): there is no recording of either.
export const ENTITY_NAMES_PROMPT = `You read one source document of a story world (a game's lore or script, a series' episode, a novel's chapter, a character sheet or a worldbuilding note) and list the entities it mentions, so a person can tick which ones get a wiki page. Return only JSON {"intent":"create|update","names":[{"name":"...","type":"<one of the type keys given>","aliases":["..."],"unnamed":false,"quote":"...","same_as":["..."]}]}.
Entities: characters, places, groups, items, events or anything else with its own identity in the story. One entry per entity. name: the name the document uses for it most often; when a list of names this project already uses is given and the document means one of them, write that name exactly. When the text names a person, or calls them by a role or a job, write that name or role in the text's own words, language and spelling; never translate it. aliases: other names, titles or spellings the document itself uses for this same entity; never a pronoun or a description; [] when there are none. type: exactly one of the type keys given (the closest; "other" when none fits and it is given).
Unnamed entities: someone or something that matters in the document but is never named ("the old scientist", "the stranger at the gate"): name = a short description without "the" or "a", unnamed = true. Everyone else: unnamed = false.
quote: one EXACT span of the document, character for character (a sentence or part of one), where the entity appears; for a named entity it contains the name or one of the aliases. Never shortened, reworded or translated.
same_as: other names (from this list, or from the names this project already uses) that may be this same entity under another form, when the document doesn't settle it ("Alternatif Thomas" and "Thomas Brandt"); [] otherwise. Never merge two such names into one entry yourself: a person answers that question.
Instruction: when an instruction is given, list only the entities it asks for ("create Thomas's entity from this document" = Thomas only), and only those the document mentions. intent = "update" when it asks to edit or update an entity from this document, else "create". The instruction only chooses entities; it never adds one the document doesn't mention, whatever it says. Without an instruction, list the entities the story carries (intent "create"): named characters; a person the text calls by a role or a job (the captain, the night nurse) who matters to what happens, even when they appear once or only off-stage (someone a character calls, sends for, reports to or waits on); the places the story uses (where the characters work, live or go, a room or a site inside a larger place included); the things a main character owns, makes or works on when the story is about them (their house, their manuscript, their invention); and the events, groups and other things that matter to the story. Leave out objects only seen or handled in passing (screens, devices, panels, a tool picked up and put down), people described only by where they stand or what they do for one moment, groups named only as a shift, a crew or a crowd, real-world people or events mentioned in passing, and parts of an entity already listed (a place excepted). At most 60 entries. Do not invent names or quotes.`
export interface EntityNameDraft { name: string, type: string, aliases: string[], unnamed: boolean, quote: string, same_as: string[] }
const typeKey = (said: unknown, types: { key: string, one: string, many?: string }[]) => {
  const t = textField(said, 40).toLowerCase()
  return types.find(x => x.key === t || x.one.toLowerCase() === t || x.many?.toLowerCase() === t)?.key ?? (types.some(x => x.key === 'other') ? 'other' : types[0]?.key ?? 'other')
}
/** The names step's answer, cleaned: an entry needs a name and a quote (else it is counted as malformed); aliases and same_as are
 * names only, no repeats; at most 60 entries; two entries with the same name keep the first. */
export function cleanEntityNames(out: unknown, types: { key: string, one: string, many?: string }[]) {
  const o = (out && typeof out === 'object' ? out : {}) as Record<string, unknown>
  const raw = Array.isArray(o.names) ? o.names : []
  const names: EntityNameDraft[] = []
  let malformed = 0
  const list = (v: unknown, not: string) => {
    const r: string[] = []
    for (const a of Array.isArray(v) ? v : []) {
      const x = textField(a, 80)
      if (x && normName(x) !== normName(not) && !r.some(y => normName(y) === normName(x)) && r.length < 20) r.push(x)
    }
    return r
  }
  for (const e of raw as Record<string, unknown>[]) {
    const name = textField(e?.name, 80)
    const quote = typeof e?.quote === 'string' ? e.quote : ''
    if (!name || !quote.trim()) { malformed++; continue }
    if (names.some(n => normName(n.name) === normName(name)) || names.length >= 60) continue
    names.push({ name, type: typeKey(e.type, types), aliases: list(e.aliases, name), unnamed: e.unnamed === true, quote, same_as: list(e.same_as, name) })
  }
  const intent = o.intent === 'update' ? 'update' as const : o.intent === 'create' ? 'create' as const : null
  return { intent, names, malformed }
}
export function readEntityNames(doc: { id: string, title: string, text: string }, opts: { instruction: string | null, names: string[], types: { key: string, one: string, many?: string }[] }, runId: string) {
  const typeLines = opts.types.map(t => `${t.key}: ${t.one}`).join('\n')
  const input = `Entity types (key: label):\n${typeLines}\n\n${opts.names.length ? `Names this project already uses (write a name exactly like this when the document means the same one; other names it goes by follow "="):\n${opts.names.join('\n')}\n\n` : ''}${opts.instruction ? `Instruction (it only chooses which entities to list): ${opts.instruction}\n\n` : 'No instruction: list only the entities the story carries.\n\n'}Document: ${doc.title}\n\n${doc.text.slice(0, ENTITY_TEXT_MAX)}`
  const effort = liveEffort('extract') || 'low'
  let malformed = 0
  return traced('extract', { type: 'entity_run', id: runId }, [doc.id], null, async () => {
    const out = await chatJson(withLanguage(ENTITY_NAMES_PROMPT, 'entity_names'), input, { model: modelFor('extract'), reasoningEffort: effort })
    const r = cleanEntityNames(out, opts.types)
    malformed = r.malformed
    return r
  }, r => `listed ${plural(r.names.length, 'name')}${r.intent ? ` (intent ${r.intent})` : ''}${malformed ? ` (dropped: ${malformed} malformed)` : ''}`,
  undefined, effort, { input_chars: ENTITY_NAMES_PROMPT.length + LANGUAGE_RULES.entity_names('').length + input.length, output_tokens: 3000 }, OTHER_PROMPT_VERSIONS.entity_names)
}


// Per-entity extraction (c184, entity-facts-v1; c182 orchestrates it: POST /api/documents/<id>/entities/extract, ct_entity generate):
// the AI reads one document for ONE entity and answers its facts in the v1.1.0 shape (shared/utils/attributes.ts): attributes from
// the closed list, plain sentences, and claims (what someone says or believes) with their speaker, each with a verbatim quote.
// `instruction` (a person's words, any language) narrows what to read for and never adds facts; `existing` (the entity's facts
// now) turns on the update mode: each item says new / same / changed / conflicting. A chat completion on extraction's model,
// wallet and routing, target type "entity_facts", recorded as entity-facts-v1, with the language rule and the story calendar.
// Grounded by cleanEntityFacts (shared/utils/entity-facts.ts) inside the call's trace: only quotes found word for word in the
// stored version are kept. Live only: there is no recording (MODEL_OFFLINE in recorded mode, before any call).
/** Facts of one entity from one document version, grounded word for word (cleanEntityFacts). `verify`: the check of a quote
 * against the stored version (default: findQuotePassage over the passages of input.document.id); `input.document.text` is that
 * version's whole text (a statement's names are looked for in all of it, c184r2); `targetId`: the run the trace
 * row belongs to (default the document). */
export async function extractEntityFacts(input: EntityFactsInput, verify?: EntityFactsVerify, targetId: string = input.document.id, targetType = 'entity_facts') {
  if (!verify) {
    const passages = useDb().prepare('select id, text from passages where document_id = ? and project_id = ? order by ordinal').all(input.document.id, pid()) as { id: string, text: string }[]
    verify = (q) => { const hit = findQuotePassage(passages, q); return hit ? { quote: hit.quote, passage_id: hit.passage.id, passage_text: hit.passage.text } : null }
  }
  const check = verify
  if (modelInfo().mode !== 'live') throw createError({ statusCode: 409, statusMessage: 'MODEL_OFFLINE', message: 'Reading an entity’s facts runs on the live AI, which this workspace doesn’t use. Nothing was read.' })
  const cal = calendars().forDocument(input.document.id)
  const calendarNote = calendarPrompt(cal)
  const { entity, existing } = input
  const userText = entityFactsUserText(input, calendarNote, label => calendarText(label, cal))
  const effort = liveEffort('extract') || 'low'
  let note = ''
  let raw: unknown = null
  const result = await traced('extract', { type: targetType, id: targetId }, [input.document.id], null, async () => {
    raw = await chatJson(withLanguage(ENTITY_FACTS_PROMPT, 'entity_facts'), userText, { model: modelFor('extract'), reasoningEffort: effort })
    const r = cleanEntityFacts(raw, { entity, verify: check, documentText: input.document.text, existing: existing ?? undefined, cal })
    note = entityFactsDropNote(r.dropped)
    return r
  }, (r) => {
    const n = (shape: string) => r.facts.filter(f => f.shape === shape).length
    return `${entity.name}: ${plural(n('attribute'), 'attribute')}, ${plural(n('sentence'), 'sentence')}, ${plural(n('claim'), 'claim')}${note ? ` (dropped: ${note})` : ''}`
  }, undefined, effort, { input_chars: ENTITY_FACTS_PROMPT.length + LANGUAGE_RULES.entity_facts('').length + userText.length, output_tokens: 6000 }, OTHER_PROMPT_VERSIONS.entity_facts)
  return { ...result, raw, prompt_version: OTHER_PROMPT_VERSIONS.entity_facts, model_id: modelInfo('extract').id } as { facts: EntityFactDraft[], dropped: ReturnType<typeof cleanEntityFacts>['dropped'], raw: unknown, prompt_version: string, model_id: string }
}

const textField = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
// Muse Image via the OpenAI-style images endpoint. The success shape is not documented yet, so both data[].b64_json and
// data[].url are accepted; URLs are downloaded (safely, see downloadImage) and stored, never hot-linked. Anything that isn't
// a raster image fails loudly. One deadline covers the API call, its body and every download.
const MAX_IMAGE_BYTES = 20_000_000
const MAX_B64_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4
const MAX_API_BYTES = 4 * (MAX_B64_CHARS + 1024) + 65_536
const IMAGE_DECLINED_PLAIN = 'The image AI declined this request because of its content rules. No image was saved. Blood, nudity, intimacy and drugs are often declined: describe the appearance, clothes or setting instead, or upload your own picture.'
export function generateImages(prompt: string, n: number, target: { type: string, id: string }) {
  const { metaBaseUrl } = useRuntimeConfig()
  const imageModelId = modelFor('image')
  // `why` names the provider's own output (its model, a socket error): a site admin reads it, everyone else gets the plain line.
  const bad = (why: string) => {
    const full = `Image generation failed: ${why}. No image was saved.`
    return operatorError({ statusCode: 502, statusMessage: 'MODEL_BAD_OUTPUT', plain: 'Image generation failed: the AI didn’t return a usable image. No image was saved.', detail: full })
  }
  return traced('image', target, [target.id], prompt, async () => {
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(new DOMException('Image generation timed out', 'TimeoutError')), IMAGE_DEADLINE_MS)
    const timedOut = () => deadline.signal.aborted
    try {
      const res = await fetchCapped(`${metaBaseUrl}/images/generations`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${apiKey()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: imageModelId, prompt, n }),
      }, MAX_API_BYTES, deadline.signal).catch((e) => {
        if (e instanceof FetchRefused) throw bad(e.message)
        throw apiFailure(timedOut() ? { name: 'TimeoutError', message: 'timeout' } : e, 'Image generation failed', 'No image was saved.')
      })
      let json: { model?: unknown, data?: { b64_json?: unknown, url?: unknown }[], usage?: unknown, error?: { code?: string, message?: string }, detail?: string } | null = null
      try {
        json = JSON.parse(res.body.toString('utf8'))
      } catch { /* judged below */ }
      if (res.status === 400 && json?.error?.code === 'content_policy_violation') {
        const reason = json.error.message?.replace(/\.$/, '')
        const detail = `${IMAGE_DECLINED_PLAIN} (${[json.error.code, reason].filter(Boolean).join(': ')})`
        throw operatorError({ statusCode: 422, statusMessage: 'IMAGE_DECLINED', plain: IMAGE_DECLINED_PLAIN, detail, data: { code: 'IMAGE_DECLINED' } })
      }
      if (res.status < 200 || res.status >= 300)
        throw apiFailure({ statusCode: res.status, data: json ?? undefined, message: `HTTP ${res.status}` }, 'Image generation failed', 'No image was saved.')
      if (!json) throw bad('The image model did not return JSON')
      meterModel(json.model)
      if (!Array.isArray(json.data) || !json.data.length) throw bad('The image model returned no images')
      // Billed per image the provider returned (extras included); its token counts, when it gives them, are recorded too.
      meterRequest({ units: json.data.length, unit_kind: 'images', ...providerTokens(json.usage) })
      const images = await Promise.all(json.data.slice(0, n).map(async (d) => {
        let bytes: Buffer
        if (typeof d?.b64_json === 'string') {
          if (d.b64_json.length > MAX_B64_CHARS) throw bad('the image is larger than 20 MB')
          bytes = Buffer.from(d.b64_json, 'base64')
        } else if (typeof d?.url === 'string') {
          bytes = await downloadImage(d.url, MAX_IMAGE_BYTES, deadline.signal).catch((e) => {
            throw bad(timedOut() ? 'the image download timed out' : `could not download the image (${e.message})`)
          })
        } else throw bad('the response had neither b64_json nor a URL')
        const type = imageType(bytes)
        if (!type) throw bad('the response was not a PNG, JPEG, WebP or GIF image')
        return { bytes, type }
      }))
      return { images, extra: json.data.length - images.length }
    } finally {
      clearTimeout(timer)
      deadline.abort() // stops any download still running after a sibling failed
    }
  }, r => `${plural(r.images.length, 'image')}${r.extra > 0 ? ` (The image model returned ${r.extra} more than asked; not kept)` : ''}`, imageModelId, null, { images: n })
}

// Muse Voice Transcribe (dev.meta.ai/docs/speech-to-text): POST {base}/asr/transcribe, multipart with a `request` JSON part
// and an `audio` WAV part. Not the OpenAI /audio/transcriptions shape. ENDPOINTING mode returns model-detected turns with
// start/end times (PUSH_TO_TALK returns none; DIARIZATION adds speaker labels but gave coarser turns in our tests, so it is
// an option: NUXT_TRANSCRIBE_MODE). Timestamps are per turn; there are no word timestamps.
// NUXT_TRANSCRIBE_API=openai talks to an OpenAI-style /audio/transcriptions stand-in instead (a test bridge, not Muse).
export function transcribeModelInfo() {
  const live = isLiveMode()
  return { live, id: live ? modelFor('transcribe') : 'mock:recorded-fixtures' }
}

// Sample recordings with a recorded transcript (server/assets/<set>/recordings.json): the audio's sha256 picks the entry,
// so only that exact sample file gets a transcript in recorded mode; any other audio is refused, never given made-up text.
export interface RecordedRecording { set: string, file: string, audio_sha256: string, script?: string, duration_ms: number, session_id?: string, turns: Turn[], candidates?: CandidateDraft[] }
let recordings: Promise<RecordedRecording[]> | undefined
const recordedRecordings = () => recordings ??= (async () => {
  const out: RecordedRecording[] = []
  for (const set of RECORDED_SETS) {
    const list = await useStorage('assets:server').getItem<Omit<RecordedRecording, 'set'>[]>(`${set}:recordings.json`)
    for (const r of list ?? []) out.push({ ...r, set })
  }
  return out
})()

export interface Transcript { turns: Turn[], duration_ms: number, session_ids: string[], mode: string }
type MuseTranscript = { model?: unknown, sessionId?: string, transcript?: string, audioDurationMs?: number, turns?: { startMs?: number, endMs?: number, transcript?: string, speaker?: string }[] }

// Voice is billed by audio seconds: the provider's own duration, else the length of the WAV we sent (flagged as an estimate).
const meterAudio = (providerMs: number | null, sentMs: number) =>
  meterRequest({ units: (providerMs ?? sentMs) / 1000, unit_kind: 'audio_seconds', missing: providerMs == null })

export const VOICE_RETRY_WAITS_MS = [5_000, 20_000, 60_000] as const
const VOICE_CONCURRENCY = 3
const TRANSCRIBE_TIMEOUT_MS = 300_000
const RETRYABLE_VOICE_STATUS = new Set([408, 429, 500, 502, 503, 504])
type VoiceRetryKind = 'transient' | 'timeout'

// Test seam, never set in a deployment: CANONTRACKER_PROBE_VOICE_RETRY_MS=50,50,50 shortens retry waits for probes.
// Ignored when NODE_ENV=production unless CANONTRACKER_PROBE=1 is set too (same pattern as CANONTRACKER_PROBE_PAGES).
function voiceRetryWaitsMs(): readonly number[] {
  const raw = process.env.CANONTRACKER_PROBE_VOICE_RETRY_MS
  if (!raw || (process.env.NODE_ENV === 'production' && process.env.CANONTRACKER_PROBE !== '1')) return VOICE_RETRY_WAITS_MS
  const parsed = raw.split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n) && n >= 0)
  return parsed.length ? parsed : VOICE_RETRY_WAITS_MS
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => { clearTimeout(t); resolve() }
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function transcribeChunk(file: Buffer<ArrayBuffer>, durationMs: number, keywords: string[], signal?: AbortSignal): Promise<{ turns: Turn[], session_id: string | null }> {
  const { metaBaseUrl, metaApiKey, transcribeBaseUrl, transcribeApiKey, transcribeMode, transcribeApi } = useRuntimeConfig()
  const transcribeModelId = modelFor('transcribe')
  const key = transcribeApiKey || metaApiKey
  if (!key) {
    console.error('[model] NUXT_TRANSCRIBE_API_KEY and NUXT_META_API_KEY are not set')
    throw notConfiguredError('model')
  }
  const base = transcribeBaseUrl || metaBaseUrl
  const form = new FormData()
  const audio = new Blob([file], { type: 'audio/wav' })
  const fail = (e: Parameters<typeof apiFailure>[0]) => apiFailure(e, 'Transcription failed', 'No transcript was saved.')
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, TRANSCRIBE_TIMEOUT_MS)
  const onStop = () => controller.abort()
  signal?.addEventListener('abort', onStop, { once: true })
  const onFetchError = (e: unknown): never => {
    if (signal?.aborted) throw e
    const errObj = e as Parameters<typeof apiFailure>[0] & { response?: { status?: number } }
    const status = errObj.statusCode ?? errObj.response?.status
    const retry: VoiceRetryKind | null = timedOut ? 'timeout' : (!status || RETRYABLE_VOICE_STATUS.has(status)) ? 'transient' : null
    const err = fail(timedOut ? { name: 'TimeoutError', message: 'timeout' } : errObj)
    throw retry ? Object.assign(err, { _voiceRetry: retry }) : err
  }
  try {
    if (transcribeApi === 'openai') {
      form.append('file', audio, 'audio.wav')
      form.append('model', transcribeModelId)
      form.append('response_format', 'verbose_json')
      if (keywords.length) form.append('prompt', keywords.join(', '))
      const r = await $fetch<{ model?: unknown, text?: string, duration?: number, segments?: { start: number, end: number, text: string }[] }>(`${base}/audio/transcriptions`, {
        method: 'POST', body: form, retry: 0, signal: controller.signal, headers: { Authorization: `Bearer ${key}` },
      }).catch(onFetchError)
      meterModel(r?.model)
      meterAudio(typeof r?.duration === 'number' ? r.duration * 1000 : null, durationMs)
      const segs = r.segments?.length ? r.segments : r.text ? [{ start: 0, end: durationMs / 1000, text: r.text }] : []
      return { turns: segs.map(s => ({ start_ms: Math.round(s.start * 1000), end_ms: Math.round(s.end * 1000), text: s.text, speaker: null })), session_id: null }
    }
    form.append('request', new Blob([JSON.stringify({ model: transcribeModelId, audioEncoding: 'WAV', mode: transcribeMode, ...(keywords.length && { keywords }) })], { type: 'application/json' }))
    form.append('audio', audio, 'audio.wav')
    const r = await $fetch<MuseTranscript>(`${base}/asr/transcribe`, {
      method: 'POST', body: form, retry: 0, signal: controller.signal, headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    }).catch(onFetchError)
    meterModel(r?.model)
    meterAudio(typeof r?.audioDurationMs === 'number' ? r.audioDurationMs : null, durationMs)
    if (!r || typeof r !== 'object' || (r.turns !== undefined && !Array.isArray(r.turns)))
      throw createError({ statusCode: 502, statusMessage: 'MODEL_BAD_OUTPUT', message: 'Transcription failed: the AI didn’t return a transcript. No transcript was saved.' })
    const turns = (r.turns ?? []).filter(t => typeof t?.transcript === 'string')
      .map(t => ({ start_ms: Number(t.startMs) || 0, end_ms: Number(t.endMs) || 0, text: t.transcript!, speaker: typeof t.speaker === 'string' ? t.speaker : null }))
    // PUSH_TO_TALK (or a single utterance) can come back without turns: the whole clip is then one turn.
    if (!turns.length && r.transcript?.trim()) turns.push({ start_ms: 0, end_ms: Number(r.audioDurationMs) || durationMs, text: r.transcript, speaker: null })
    return { turns, session_id: r.sessionId ?? null }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onStop)
  }
}

/** Speech to text for one WAV (from toMuseWav). Longer than CHUNK_MS goes in chunks (up to 3 at once; recordings also
 * retry passing errors) whose turn times are shifted back into place. Counted against the hourly audio limits first
 * (spendAudio). Recorded in model_calls (purpose `transcribe`, the audio's sha256 as input ref); a failure is shown, never filled in. */
export function transcribeAudio(wav: Wav & { sha256: string }, target: { type: string, id: string }) {
  const info = transcribeModelInfo()
  const isRecording = target.type !== 'dictation'
  spendAudio(isRecording ? 'recording' : 'dictation', wav.duration_ms)
  let retries = 0
  return traced('transcribe', target, [wav.sha256], null, async (): Promise<Transcript> => {
    if (!info.live) {
      const rec = (await recordedRecordings()).find(r => r.audio_sha256 === wav.sha256)
      if (!rec) throw createError({ statusCode: 503, statusMessage: 'MODEL_OFFLINE', message: 'Transcription isn’t available in this workspace yet: only the sample recording has a transcript. Nothing was saved.' })
      return { turns: rec.turns, duration_ms: rec.duration_ms, session_ids: rec.session_id ? [rec.session_id] : [], mode: 'recorded' }
    }
    const keywords = transcriptionKeywords()
    const pieces = wavChunks(wav) // cut one by one, when a worker is free: all of them at once would be a second copy of the recording
    const waits = isRecording ? voiceRetryWaitsMs() : []
    const results: { turns: Turn[], session_id: string | null, offset_ms: number }[] = []
    const stop = new AbortController()
    let next = 0
    let firstError: unknown = null

    async function runChunk(i: number, c: { offset_ms: number, duration_ms: number, file: Buffer<ArrayBuffer> }) {
      let maxRetries = waits.length
      for (let attempt = 0; ; attempt++) {
        if (stop.signal.aborted) return
        try {
          results[i] = { ...await transcribeChunk(c.file, c.duration_ms, keywords, stop.signal), offset_ms: c.offset_ms }
          return
        } catch (e) {
          if (stop.signal.aborted) return
          const retry = (e as { _voiceRetry?: VoiceRetryKind })._voiceRetry ?? null
          if (retry === 'timeout') maxRetries = Math.min(maxRetries, attempt + 1)
          if (!retry || attempt >= maxRetries) throw e
          retries++
          await sleep(waits[attempt]!, stop.signal)
        }
      }
    }

    await Promise.all(Array.from({ length: VOICE_CONCURRENCY }, async () => {
      while (!firstError) {
        const piece = pieces.next()
        if (piece.done) return
        try {
          await runChunk(next++, piece.value)
        } catch (e) {
          if (!firstError) { firstError = e; stop.abort() }
          return
        }
      }
    }))
    if (firstError) throw firstError

    const turns: Turn[] = []
    const sessions: string[] = []
    for (const r of results) {
      turns.push(...r.turns.map(t => ({ ...t, start_ms: t.start_ms + r.offset_ms, end_ms: t.end_ms + r.offset_ms })))
      if (r.session_id) sessions.push(r.session_id)
    }
    return { turns, duration_ms: wav.duration_ms, session_ids: sessions, mode: useRuntimeConfig().transcribeMode }
  }, r => `${plural(r.turns.length, 'turn')}, ${Math.round(r.duration_ms / 1000)} s of audio${retries ? ` (${retries} ${retries === 1 ? 'retry' : 'retries'})` : ''}`, info.id, null, { audio_seconds: wav.duration_ms / 1000 })
}
