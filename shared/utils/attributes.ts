// The fact shape (v1.1.0 C, c184): a fact is either an ATTRIBUTE from the short closed list below, a SENTENCE (kind 'sentence',
// a plain statement, no predicate shown) or a CLAIM (kind 'claim': what a character says or believes, its speaker linked with
// role 'speaker' in fact_entities and named in facts.speaker). Everything that is not one of these attributes is a sentence.
//
// Each attribute holds ONE answer for its subject at a time (single-valued): two different answers that hold at the same story
// time contradict each other. The answer is in `value` (location_at: the place, in `object`); when it holds is the fact's story
// time (t_from / t_to). Stored with the predicates the conflict rules already read (shared/utils/detail.ts): "<key>_is" details
// (ATTRIBUTE_MISMATCH; died_is is a death for ACTS_AFTER_DEATH, alive_is a state) and located_at for a place at a time (the
// overlap and travel rules). So an attribute fact needs no rule of its own, and an older fact with the same predicate reads as
// the same attribute.

export const ATTRIBUTE_KEYS = ['name', 'born', 'died', 'age_at', 'role', 'alive', 'location_at', 'spouse', 'employer', 'member_of', 'species', 'title'] as const
export type AttributeKey = typeof ATTRIBUTE_KEYS[number]

export interface AttributeDef {
  key: AttributeKey
  /** What a person reads: "Thomas's age at D3: 27". Lower case, it follows a possessive. */
  label: string
  /** The predicate it is stored under, and the fact kind it is stored with. */
  predicate: string
  kind: 'character' | 'event'
  /** Where the answer is stored: value (every "_is" detail) or object (a place). */
  answer: 'value' | 'object'
  /** One line for the model and for Help: what the answer is. */
  hint: string
}

export const ATTRIBUTES: Record<AttributeKey, AttributeDef> = {
  name: { key: 'name', label: 'full name', predicate: 'name_is', kind: 'character', answer: 'value', hint: 'the full name the text gives' },
  born: { key: 'born', label: 'birth', predicate: 'born_is', kind: 'character', answer: 'value', hint: 'when or where they were born, in the text\'s words' },
  died: { key: 'died', label: 'death', predicate: 'died_is', kind: 'character', answer: 'value', hint: 'when, where or how they died, in the text\'s words' },
  age_at: { key: 'age_at', label: 'age', predicate: 'age_is', kind: 'character', answer: 'value', hint: 'their age as a number or the text\'s words; give the time it holds' },
  role: { key: 'role', label: 'role', predicate: 'role_is', kind: 'character', answer: 'value', hint: 'their job, rank or part in the story (a doctor, the captain)' },
  alive: { key: 'alive', label: 'status', predicate: 'alive_is', kind: 'character', answer: 'value', hint: '"alive" or "dead"' },
  location_at: { key: 'location_at', label: 'location', predicate: 'located_at', kind: 'event', answer: 'object', hint: 'the place they are at; give the story time it holds' },
  spouse: { key: 'spouse', label: 'spouse', predicate: 'spouse_is', kind: 'character', answer: 'value', hint: 'who they are married to' },
  employer: { key: 'employer', label: 'employer', predicate: 'employer_is', kind: 'character', answer: 'value', hint: 'who they work for' },
  member_of: { key: 'member_of', label: 'group', predicate: 'member_of_is', kind: 'character', answer: 'value', hint: 'the group, order, crew or faction they belong to' },
  species: { key: 'species', label: 'species', predicate: 'species_is', kind: 'character', answer: 'value', hint: 'what kind of being they are (human, android, dragon)' },
  title: { key: 'title', label: 'title', predicate: 'title_is', kind: 'character', answer: 'value', hint: 'a title or honorific they hold (Dr., Lady, Captain of the Guard)' },
}

export const isAttributeKey = (k: unknown): k is AttributeKey => typeof k === 'string' && (ATTRIBUTE_KEYS as readonly string[]).includes(k)
const BY_PREDICATE = new Map(Object.values(ATTRIBUTES).map(a => [a.predicate, a]))
/** The attribute a stored fact is, by its predicate; null for a sentence, a claim or any other fact. */
export function attributeOf(f: { kind?: string | null, predicate: string }): AttributeDef | null {
  if (f.kind === 'claim' || f.kind === 'sentence') return null
  return BY_PREDICATE.get(f.predicate) ?? null
}
/** The answer an attribute fact gives (the place for location_at, else the value). */
export function attributeAnswer(f: { predicate: string, object: string | null, value?: string | null }) {
  const a = BY_PREDICATE.get(f.predicate)
  const raw = a?.answer === 'object' ? f.object : f.value
  return raw?.trim() || null
}

/** How an answer reads in plain language: "alive" / "dead" for status (yes, true, living → alive; no, false, deceased → dead), the
 * text's own words for everything else. */
export function readAnswer(key: AttributeKey, value: string): string {
  const v = value.trim()
  if (key === 'alive') {
    const w = v.toLowerCase().replace(/[^\p{L}\s]+/gu, '').trim()
    if (/^(?:yes|true|alive|living|lives)$/.test(w)) return 'alive'
    if (/^(?:no|false|dead|deceased|killed|slain|died|murdered)$/.test(w)) return 'dead'
  }
  return v
}

/** The stored row for an attribute answer: kind, predicate and where the answer goes. */
export function storedAttribute(key: AttributeKey, answer: string): { kind: string, predicate: string, object: string | null, value: string | null } {
  const a = ATTRIBUTES[key]
  return a.answer === 'object'
    ? { kind: a.kind, predicate: a.predicate, object: answer, value: null }
    : { kind: a.kind, predicate: a.predicate, object: null, value: key === 'alive' ? readAnswer('alive', answer) : answer }
}

/** The fact's shape: an attribute from the list, a claim, or a plain sentence (everything else, older facts included). */
export type FactShape = 'attribute' | 'claim' | 'sentence'
export const factShape = (f: { kind?: string | null, predicate: string }): FactShape =>
  f.kind === 'claim' ? 'claim' : attributeOf(f) ? 'attribute' : 'sentence'
