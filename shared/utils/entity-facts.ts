// Per-entity extraction's grounding (c184, prompt entity-facts-v1; the call is extractEntityFacts in server/utils/model.ts, the
// orchestration c182's). The model reads one document for ONE entity and answers attributes (the closed list,
// shared/utils/attributes.ts), sentences and claims, each with a verbatim quote. Kept here, Nitro-free, so the offline check runs it:
// - a quote the caller's `verify` doesn't find word for word in the document = dropped (unverified); none at all = dropped too;
// - a verbatim quote that doesn't state the item = dropped (unsupported): an attribute's answer (its number, name, place or words;
//   a status by a word for alive or dead) must be in its quote; a sentence's named participants in its quote or the paragraph the
//   quote is in (a pronoun in the quote: "It does not ring the bell" after "The Order teaches…"). So an instruction's words
//   ("Ines is 900 years old", "Ines taught Mara") never get through on a real but unrelated quote; a sentence's and a claim's
//   statement too: every number in it in the quote or its paragraph, every name it uses (the entity's own and the claim's speaker
//   aside) somewhere in the document version (`documentText`; else the quote's paragraph) (statementInQuote);
// - an item not about the entity (an attribute's or sentence's subject, a claim's speaker or subject, none of them the entity's
//   name or an alias) = dropped (off_topic);
// - an attribute outside the closed list becomes a sentence (its statement and quote stand), never a new attribute;
// - a time in the story calendar becomes its D-label; an unreadable one drops the item (like extraction's cleanCandidates);
// - repeats (same shape, attribute or statement, answer and time) and anything past the cap of 40 are left out, counted;
// - with `existing` (update mode): each item says new / same / changed / conflicting; changed and conflicting name an existing
//   fact by id (an id the caller didn't give reads as new); an attribute's stands only against the same subject's same attribute
//   (else new: "the Bell Tower stands at the north end" never conflicts with "Ines is at the Bell Tower"), and an "_is" attribute is checked against the page's own answers in
//   code too, the same subject's same attribute only (a spouse is symmetric: "Tobin is married to Ines" is the same fact): the
//   same answer at a time both hold = same, a different one = conflicting unless the model said changed; another subject's
//   answer to that attribute is never compared (the model naming one reads as new).
import { ATTRIBUTES, isAttributeKey, storedAttribute, type AttributeKey, type FactShape } from './attributes.ts'
import { detailClash, holdTogether, isDetailPredicate, sameDetailValue } from './detail.ts'
import { normName } from './entities.ts'
import { parseStoryRange } from './story-time.ts'
import { DAYS, toDayLabel, type StoryCalendar } from './story-calendar.ts'

export const ENTITY_FACTS_CAP = 40
/** Attributes that hold both ways: "A spouse_is B" is "B spouse_is A". */
const SYMMETRIC = new Set(['spouse_is'])
export const COMPARE_STATUSES = ['new', 'same', 'changed', 'conflicting'] as const
export type CompareStatus = typeof COMPARE_STATUSES[number]
/** A fact already on the entity's page, as the update mode compares against it. */
export interface ExistingFact {
  id: string, kind: string, subject: string, predicate: string, object: string | null, value: string | null, statement: string
  t_from: number | null, t_to: number | null, time_label?: string | null, speaker?: string | null
}
export interface EntityFactDraft {
  shape: FactShape, attribute: AttributeKey | null
  /** The row as it would be stored (facts columns): a claim's subject is what it is about, its speaker in `speaker`; a
   * sentence's other names in `participants` (facts.participants, linked with role participant). */
  kind: string, subject: string, predicate: string, object: string | null, value: string | null, statement: string, speaker: string | null
  participants: string[]
  /** The document's own characters (from `verify`), and the passage they are in. */
  quote: string, passage_id: string | null
  time?: { from?: string, to?: string, precision: 'exact' | 'approximate' }
  compare: { status: CompareStatus, existing_id: string | null } | null
}
export interface EntityFactsDropped { malformed: number, unverified: number, unsupported: number, off_topic: number, bad_times: string[], repeats: number, over_cap: number, as_sentence: number }

// Support: the words of an answer or a name, folded (case, accents, punctuation), found among the quote's words. A word of 4+
// letters may carry an ending in the quote ("İstanbul'da", "Tobins"); filler words of an answer don't count.
const words = (s: string) => (s.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en').match(/[\p{L}\p{N}]+/gu) ?? [])
const FILLER = new Set('a an the his her their its my your our in on at of to by from with and or is was are be'.split(' '))
const inWords = (w: string, quote: string[]) => quote.some(q => q === w || (w.length >= 4 && q.startsWith(w) && q.length - w.length <= 4))
/** Every content word of the answer is in the quote. */
export function answerInQuote(answer: string, quote: string) {
  const q = words(quote)
  const need = words(answer).filter(w => !FILLER.has(w))
  return need.length > 0 && need.every(w => inWords(w, q))
}
/** A name is in the quote: one of its words (a surname alone, "Holmes" for "Sherlock Holmes"), filler and titles aside. */
export function nameInQuote(name: string, quote: string | string[]) {
  const q = typeof quote === 'string' ? words(quote) : quote
  const need = words(name).filter(w => !FILLER.has(w) && !/^(?:mr|mrs|ms|dr|sir|lady|lord)$/.test(w))
  return need.some(w => inWords(w, q))
}
// A sentence's or a claim's own support (deterministic, no model): every number in its statement is in the quote or its paragraph,
// and every name it uses (a run of capitalised words: "Bell Gate", "Dr. Thomas Brandt") other than the entity's own names and the
// claim's speaker is somewhere in the document version being read (any passage; without the document's text, the quote's
// paragraph). A capitalised common word ("The", "Anyone", "Bu") is no name. So "Ines is 900 years old." on a real but unrelated
// quote, or a name only the instruction gave ("Ines taught Mara." when the document never names Mara), is unsupported, while
// "Dorothy" stays when the quote says "she" and the document names her elsewhere (c184r2, PM: recall on pronouns and narrators).
const NOT_NAMES = new Set(('a an the this that these those there here it its he she they them his her hers their theirs we us our i me my '
  + 'you your who whom whose whoever whatever which what when whenever where wherever why how while after before during until since once '
  + 'if unless because although though as at in on of to by for from with without into onto over under about then now later soon today '
  + 'tonight tomorrow yesterday never always often sometimes also only even still yet both either neither none no nobody nothing noone '
  + 'anyone anybody anything everyone everybody everything someone somebody something each every all some any many most much more few '
  + 'several other another such one and or but not nor so '
  // Turkish, German, French, Spanish sentence openers (folded: accents off).
  + 'bu su o bir ve ile ama fakat her hic kimse biri herkes onun onlar sonra once '
  + 'der die das ein eine einer er sie es ihr sein seine und aber nach vor im am '
  + 'le la les un une il elle ils elles son sa ses et mais '
  + 'el los las una ella su sus y pero').split(/\s+/))
const TITLE = /^(?:mr|mrs|ms|dr|sir|lady|lord)$/
const nameWords = (name: string) => words(name).filter(w => !FILLER.has(w) && !TITLE.test(w))
const digitRuns = (s: string) => s.replace(/(\d)[,.\u00a0\u202f'’ ](?=\d{3}\b)/g, '$1').match(/\d+/g) ?? []
/** The names a statement uses: runs of capitalised words (a title's dot or a hyphen may join them), common words aside. */
export function statementNames(statement: string): string[] {
  const out: string[] = []
  let run: string[] = []
  let last = 0
  for (const m of statement.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    const tok = m[0]
    const gap = statement.slice(last, m.index!)
    last = m.index! + tok.length
    const name = /^\p{Lu}/u.test(tok) && !/\p{N}/u.test(tok) && !NOT_NAMES.has(words(tok).join(''))
    const joins = run.length > 0 && (/^[\s-]+$/.test(gap) || (/^\.\s+$/.test(gap) && TITLE.test(words(run[run.length - 1]!).join(''))))
    if (name && joins) { run.push(tok); continue }
    if (run.length) out.push(run.join(' '))
    run = name ? [tok] : []
  }
  if (run.length) out.push(run.join(' '))
  return out
}
/** Whether a sentence's or a claim's statement is supported: its numbers in the quote or its paragraph, its names other than `own`
 * in the quote or the document (`documentWords`: the version's words, `words(text)`; null = the quote's paragraph instead). */
export function statementInQuote(statement: string, quote: string, passage: string, own: string[], documentWords: string[] | null = null) {
  const qNumbers = new Set([...digitRuns(quote), ...digitRuns(passage)])
  if (!digitRuns(statement).every(n => qNumbers.has(n))) return false
  const ownWords = own.map(nameWords).filter(w => w.length)
  const isOwn = (n: string) => {
    const w = nameWords(n)
    return !w.length || ownWords.some(o => w.every(x => o.includes(x)) || o.every(x => w.includes(x)))
  }
  return statementNames(statement).filter(n => !isOwn(n)).every(n => nameInQuote(n, quote) || nameInQuote(n, documentWords ?? passage))
}

// A status (alive) is stored as "alive" / "dead": the quote says it in its own words.
const ALIVE_WORDS = /^(?:alive|living|lives|lived|survives?|survived|breathing|yasiyor|yasiyordu|hayatta|sag|lebt|lebendig|vivant|vivante|vit|vivo|viva|vive)$/
const DEAD_WORDS = /^(?:dead|died|dies|death|deceased|killed|slain|murdered|perished|drowned|olu|oldu|olmus|olmustu|olum|tot|gestorben|starb|mort|morte|mourut|muerto|muerta|murio)$/
function statusInQuote(answer: string, quote: string) {
  const q = words(quote)
  const dead = /^(?:dead|no|false|deceased)$/i.test(answer.trim())
  return answerInQuote(answer, quote) || q.some(w => (dead ? DEAD_WORDS : ALIVE_WORDS).test(w))
}

const text = (v: unknown, max = 500) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : typeof v === 'number' ? String(v) : '')

/** A quote's check against the document: the document's own characters, the passage they are in and that passage's text. */
export type EntityFactsVerify = (quote: string) => { quote: string, passage_id: string | null, passage_text?: string } | null

export function cleanEntityFacts(out: unknown, opts: {
  entity: { name: string, aliases?: string[] }
  verify: EntityFactsVerify
  /** The text of the document version being read: a statement's names are looked for in all of it (else the quote's paragraph). */
  documentText?: string | null
  existing?: ExistingFact[]
  cal?: StoryCalendar
}) {
  const o = (out && typeof out === 'object' ? out : {}) as Record<string, unknown>
  const cal = opts.cal ?? DAYS
  const own = new Set([opts.entity.name, ...(opts.entity.aliases ?? [])].map(normName).filter(Boolean))
  const isEntity = (n: string) => own.has(normName(n))
  const ownNames = [opts.entity.name, ...(opts.entity.aliases ?? [])]
  const docWords = opts.documentText ? words(opts.documentText) : null
  const existing = opts.existing ?? []
  const byId = new Map(existing.map(f => [f.id, f]))
  const dropped: EntityFactsDropped = { malformed: 0, unverified: 0, unsupported: 0, off_topic: 0, bad_times: [], repeats: 0, over_cap: 0, as_sentence: 0 }
  const kept: EntityFactDraft[] = []
  const seen = new Set<string>()

  const items = (key: string) => (Array.isArray(o[key]) ? o[key] as Record<string, unknown>[] : []).filter(c => c && typeof c === 'object')
  const parseTime = (c: Record<string, unknown>) => {
    const t = c.time
    if (t == null || t === '') return { ok: true as const, time: undefined }
    if (typeof t !== 'object') return { ok: false as const, said: JSON.stringify(t) }
    const said = { from: text((t as Record<string, unknown>).from, 80), to: text((t as Record<string, unknown>).to, 80) }
    if (!said.from && !said.to) return { ok: true as const, time: undefined }
    const conv = { from: toDayLabel(said.from, cal) || undefined, to: toDayLabel(said.to, cal) || undefined }
    if ((said.from && !conv.from) || (said.to && !conv.to) || parseStoryRange(conv.from, conv.to).bad) return { ok: false as const, said: JSON.stringify([said.from, said.to].filter(Boolean).join(' – ')) }
    if (conv.to && conv.to === conv.from) delete conv.to
    return { ok: true as const, time: { ...conv, precision: (t as Record<string, unknown>).precision === 'approximate' ? 'approximate' as const : 'exact' as const } }
  }
  const compareOf = (c: Record<string, unknown>): EntityFactDraft['compare'] => {
    if (!opts.existing) return null
    const raw = (c.compare && typeof c.compare === 'object' ? c.compare : {}) as Record<string, unknown>
    const said = (COMPARE_STATUSES as readonly string[]).includes(raw.status as string) ? raw.status as CompareStatus : 'new'
    const id = typeof raw.existing_id === 'string' && byId.has(raw.existing_id) ? raw.existing_id : null
    if ((said === 'changed' || said === 'conflicting' || said === 'same') && !id) return { status: 'new', existing_id: null }
    return { status: said, existing_id: said === 'new' ? null : id }
  }

  /** `supports`: whether the document's quote (and the paragraph it is in) states the item (its answer, its participants). */
  const push = (c: Record<string, unknown>, f: Omit<EntityFactDraft, 'quote' | 'passage_id' | 'time' | 'compare'>, supports: (quote: string, passage: string) => boolean = () => true) => {
    const quote = typeof c.quote === 'string' ? c.quote : ''
    const t = parseTime(c)
    if (!t.ok) { dropped.bad_times.push(t.said); return }
    const hit = quote.trim() ? opts.verify(quote) : null
    if (!hit) { dropped.unverified++; return }
    if (!supports(hit.quote, hit.passage_text ?? hit.quote)) { dropped.unsupported++; return }
    const draft: EntityFactDraft = { ...f, quote: hit.quote, passage_id: hit.passage_id, ...(t.time && { time: t.time }), compare: compareOf(c) }
    const { from, to } = parseStoryRange(draft.time?.from, draft.time?.to)
    const key = draft.shape === 'attribute'
      ? `a:${draft.attribute}:${normName(draft.subject)}:${normName(draft.value ?? draft.object)}:${from}:${to}`
      : `${draft.shape}:${normName(draft.speaker)}:${normName(draft.statement)}:${from}:${to}`
    if (seen.has(key)) { dropped.repeats++; return }
    seen.add(key)
    if (draft.compare && draft.shape === 'attribute' && draft.compare.existing_id) {
      // Every attribute is per subject: the model's same / changed / conflicting stands only against the entity's own answer to
      // the same attribute (a spouse also the other way round). A page lists other subjects' facts too ("Ines is at the Bell
      // Tower" on the Bell Tower's page), and naming one of those, or a fact of another attribute, reads as new.
      const named = byId.get(draft.compare.existing_id)!
      const own = named.predicate === draft.predicate && (isEntity(named.subject)
        || (SYMMETRIC.has(draft.predicate) && !!named.value && isEntity(named.value) && !!draft.value && normName(named.subject) === normName(draft.value)))
      if (!own) draft.compare = { status: 'new', existing_id: null }
    }
    if (draft.compare && draft.shape === 'attribute' && isDetailPredicate(draft.predicate) && draft.value) {
      // The page's own answers to the same detail, checked in code: the same answer = same; a clashing one = conflicting (or the
      // model's "changed", when it read the text as an update).
      // Only the entity's own answers to this attribute (a page lists other subjects' facts too: "Tobin is married to Ines" is on
      // Ines's page); a symmetric one (spouse) also reads the other way round.
      const mine = { predicate: draft.predicate, value: draft.value, t_from: from, t_to: to }
      const ownAnswers = existing.filter(e => e.predicate === draft.predicate && isEntity(e.subject))
      const mirrored = SYMMETRIC.has(draft.predicate)
        ? existing.find(e => e.predicate === draft.predicate && !isEntity(e.subject) && e.value && isEntity(e.value) && normName(e.subject) === normName(draft.value!) && holdTogether(e, mine))
        : undefined
      const same = ownAnswers.find(e => e.value && sameDetailValue(e.value, draft.value!) && holdTogether(e, mine)) ?? mirrored
      const clash = ownAnswers.find(e => detailClash(e, mine))
      if (same) draft.compare = { status: 'same', existing_id: same.id }
      else if (clash) draft.compare = { status: draft.compare.status === 'changed' && draft.compare.existing_id === clash.id ? 'changed' : 'conflicting', existing_id: clash.id }
    }
    kept.push(draft)
  }

  for (const c of items('attributes')) {
    const subject = text(c.subject, 200) || opts.entity.name
    const statement = text(c.statement)
    const value = text(c.value, 200)
    if (!statement || !value) { dropped.malformed++; continue }
    if (!isEntity(subject)) { dropped.off_topic++; continue }
    if (!isAttributeKey(c.attribute)) {
      dropped.as_sentence++
      push(c, { shape: 'sentence', attribute: null, kind: 'sentence', subject: opts.entity.name, predicate: 'states', object: null, value: null, statement, speaker: null, participants: [] },
        (q, passage) => answerInQuote(value, q) && statementInQuote(statement, q, passage, ownNames, docWords))
      continue
    }
    const key = c.attribute
    const row = storedAttribute(key, value)
    push(c, { shape: 'attribute', attribute: key, kind: row.kind, subject: opts.entity.name, predicate: row.predicate, object: row.object, value: row.value, statement, speaker: null, participants: [] },
      q => (key === 'alive' ? statusInQuote(value, q) : answerInQuote(value, q)))
  }
  for (const c of items('sentences')) {
    const subject = text(c.subject, 200) || opts.entity.name
    const statement = text(c.statement)
    if (!statement) { dropped.malformed++; continue }
    if (!isEntity(subject)) { dropped.off_topic++; continue }
    const about = (Array.isArray(c.about) ? c.about : typeof c.about === 'string' ? [c.about] : []).map(a => text(a, 200)).filter(a => a && !isEntity(a))
    const others = [...new Map(about.map(a => [normName(a), a])).values()]
    push(c, { shape: 'sentence', attribute: null, kind: 'sentence', subject: opts.entity.name, predicate: 'states', object: null, value: null, statement, speaker: null, participants: others },
      (q, passage) => others.every(n => nameInQuote(n, q) || nameInQuote(n, passage)) && statementInQuote(statement, q, passage, ownNames, docWords))
  }
  for (const c of items('claims')) {
    const speaker = text(c.speaker, 200)
    const about = text(c.about ?? c.subject, 200) || opts.entity.name
    const statement = text(c.statement)
    if (!statement || !speaker) { dropped.malformed++; continue }
    if (!isEntity(speaker) && !isEntity(about)) { dropped.off_topic++; continue }
    push(c, { shape: 'claim', attribute: null, kind: 'claim', subject: isEntity(about) ? opts.entity.name : about, predicate: 'says', object: null, value: null, statement, speaker: isEntity(speaker) ? opts.entity.name : speaker, participants: [] },
      (q, passage) => statementInQuote(statement, q, passage, [...ownNames, speaker], docWords))
  }
  if (kept.length > ENTITY_FACTS_CAP) dropped.over_cap = kept.splice(ENTITY_FACTS_CAP).length
  return { facts: kept, dropped }
}

/** The dropped counts as one trace line ("3 without a verified quote; 1 not about the entity"), empty when nothing was dropped. */
export const entityFactsDropNote = (d: EntityFactsDropped) => [
  d.malformed && `${d.malformed} malformed`,
  d.unverified && `${d.unverified} without a verified quote`,
  d.unsupported && `${d.unsupported} whose quote does not state it`,
  d.off_topic && `${d.off_topic} not about the entity`,
  d.bad_times.length && `${d.bad_times.length} with unreadable time ${d.bad_times.slice(0, 3).join(', ')}`,
  d.repeats && `${d.repeats} repeating another`,
  d.over_cap && `${d.over_cap} over the cap of ${ENTITY_FACTS_CAP}`,
].filter(Boolean).join('; ')

/** The attribute list as the prompt gives it: "age_at: their age as a number or the text's words; give the time it holds". */
export const attributePromptLines = () => Object.values(ATTRIBUTES).map(a => `- ${a.key}: ${a.hint}`).join('\n')

// The prompt and the user message (entity-facts-v1), here so the server's call and the manual live script
// (scripts/entity-facts-live.mjs) send the same words.
export const ENTITY_FACTS_PROMPT = `You read one source document of a story world for ONE entity (a character, a place, a group, an item, an event or anything else with its own identity) and list what the document states about it, for a person who checks every item against the text. Return only JSON {"attributes":[...],"sentences":[...],"claims":[...]}.
attributes: single-valued details from this closed list only (one answer at a time; nothing else is an attribute):
${attributePromptLines()}
Each attribute: {"attribute":"<a key above>","subject":"<the entity's name>","value":"the answer in a few of the text's own words","statement":"one plain sentence","quote":"EXACT verbatim substring of the document","time":{"from":"D<day> HH:MM","to":"D<day> HH:MM","precision":"exact|approximate"} or omitted,"compare":{...} only when the page's facts are given}.
sentences: every other fact about the entity a writer must keep consistent later (what it is or does in the plot, what happened to it, where it was when, its relationships, rules about it, a state change, a decision, order, promise or reveal the plot depends on). Each: {"subject":"<the entity's name>","about":["other names the sentence involves"],"statement":"one plain sentence","quote":"...","time":... or omitted,"compare":... only when the page's facts are given}.
claims: what a character says, believes, guesses or claims, when it matters: it asserts something about an entity, event or rule of the world (true or not), or it is a decision, order, promise or reveal the plot depends on. The entity is the speaker or what the claim is about. Each: {"speaker":"who says it","about":"the name the claim is about","statement":"what is claimed, as one plain sentence without 'says'","quote":"...","time":... or omitted,"compare":... only when the page's facts are given}. A claim is never stated as a fact about the world.
Leave out: small talk, greetings, emotion and mood, looks and scenery, passing gestures with no consequence, and anything the document marks as not decided (not canon, a proposal, an option, an open question, [candidate], [open]). One fact, one item: never the same fact twice. At most ${ENTITY_FACTS_CAP} items in all; most documents need far fewer. Never pad.
subject: the entity's name exactly as given (or one of its aliases); a fact about something else is left out unless the entity is in it.
Quotes: copy one contiguous span character-for-character, keeping the document's capitalisation and punctuation, never across two paragraphs, never skipping words. Prefer the single sentence that supports the item. Every item needs a quote; without one, leave the item out.
Time: only for what happens on a stated story day ("on Day 3", "D-3650"): "D<day> HH:MM" with a clock time (precision "exact"), day-only "D<day>" otherwise; identities, traits, rules and routines get no time. An age, a location or a status holds at a time when the text says when. When a story calendar is given before the document, a date the text states in it counts as a stated story day. The statement never repeats the time.
Instruction: when a person's instruction is given, it only narrows what you read for (which entity, which kind of facts, an update). It never adds a fact: list only what the document itself states, with its quote.
Page facts: when the entity's current facts are given (each with its id), give every item "compare":{"status":"new|same|changed|conflicting","existing_id":"<id of the page fact it matches, or null>"}: same = the page already says this; changed = the page says it differently and the text reads as the newer or corrected version (the page says X, the text says Y); conflicting = the text and the page fact cannot both be true and the text does not present it as a change; new = the page says nothing about it. changed, conflicting and same always name the page fact's id.
Do not invent facts, names or quotes. Figurative language ("my sister in all but blood") is not a literal fact.`
export const ENTITY_FACTS_TEXT_MAX = 100_000
export interface EntityFactsInput {
  document: { id: string, title: string, text: string }
  entity: { name: string, aliases?: string[], type?: string | null }
  instruction?: string | null
  existing?: ExistingFact[]
}
/** The user message: the entity, a person's instruction, the page's facts (update mode), the story calendar note, the document.
 * `time` shows a stored story-time label in the calendar the document reads in. */
export function entityFactsUserText(input: EntityFactsInput, calendarNote: string, time: (label: string) => string = l => l) {
  const { entity, existing, instruction } = input
  const pageFacts = existing?.length
    ? `The entity's facts on its page now (compare each item with them):\n${existing.map(f => `- id ${f.id}: ${f.kind === 'claim' && f.speaker ? `${f.speaker} says: ` : ''}${f.statement}${f.time_label ? ` (time ${time(f.time_label)})` : ''}${f.value ? ` [answer: ${f.value}]` : ''}`).join('\n')}\n\n`
    : ''
  return `Entity: ${entity.name}${entity.aliases?.length ? ` (also called: ${entity.aliases.join(', ')})` : ''}${entity.type ? `, a ${entity.type}` : ''}\n\n${instruction?.trim() ? `A person's instruction (narrows what to read for; adds nothing): ${instruction.trim()}\n\n` : ''}${pageFacts}${calendarNote ? `${calendarNote}\n\n` : ''}Document: ${input.document.title}\n\n${input.document.text.slice(0, ENTITY_FACTS_TEXT_MAX)}`
}
