// "Possible duplicate" rule for two pending candidates (Review merge). Deterministic, no model, no Nitro:
// the server derives it on read (`dup_with` on pending rows) and scripts/duplicates-check.ts runs the same code.
// A suggestion only: nothing is merged, filtered or decided by it. Works across the project's languages (en, tr, de, fr, es):
// Unicode letters, Turkish-aware I/İ/ı folding (store-once.ts foldText), apostrophe case endings and short name endings,
// reusing language.ts STOP/withoutNames, store-once.ts foldText and stem.ts stem instead of a second word list.
//
// Two pending candidates are possible duplicates when:
//   0. spoken claims match only spoken claims by the same speaker (never a plain sentence, never another speaker),
//   1. negation matches on both sides ("is alive" vs "is not alive", "yaşıyor" vs "yaşamıyor", "hayatta" vs "hayatta değil"),
//   2. every name word of one (subject, object, value) appears in the other's statement or names (with short-ending support for
//      Turkish/German/etc. inflected names), and different subjects must both appear in both facts (never two people sharing a surname),
//   3. no value clash: same subject + predicate with incompatible object/value (or conflicting numbers),
//   4. story times do not differ (both timed and different = two facts), and
//   5. they are not one relation turned round ("The Red King was part of Alice's dream" / "Alice was part of the Red King's
//      dream"), unless the relation reads the same both ways (siblings, spouses, friends), and
//   6. the two sentences share most of their words (`likeness`, names included): 70%, or 60% with the same predicate, or 50% with
//      the same predicate and the same answer. The predicate alone is never enough: on the recorded books it paired "McMurdo
//      refuses to let his friends in" with "McMurdo admits Holmes and his friends", and about half of all pairs were wrong.
// Prefer missing a pair to offering a wrong one: an offered pair is left out of bulk accept.
import { isDetailPredicate, sameDetailValue, spokenClaim } from './detail.ts'
import { STOP, withoutNames } from './language.ts'
import { foldText } from './store-once.ts'
import { stemWord as stem } from './stem.ts'

export interface DupFact {
  id: string
  kind?: string
  subject: string
  predicate: string
  object: string | null
  value: string | null
  statement: string
  time_label: string | null
  t_from?: number | null
  t_to?: number | null
  speaker?: string | null
}

// Reused from shared/utils/language.ts (all five project languages, folded once) — no second stop-word list.
const ALL_STOP = new Set(Object.values(STOP).flatMap(set => [...set].map(w => foldText(w))).filter(Boolean))

// Relations that say the same whichever side comes first.
const MUTUAL = /sibling|sister|brother|twin|cousin|friend|partner|married|spouse|wife|husband|engaged|betrothed|ally|allied|rival|enem/

// French elision prefixes (l'Observatoire → observatoire, n'est → n est) handled before apostrophe-ending stripping.
const FR_ELISION = /\b(?:d|l|j|qu|n|s|c|m|t)[’'](?=\p{L})/giu
const ASCII_ONLY = /^[\x00-\x7f]*$/

/** Fast path identical to store-once.ts foldText for ASCII (including smart apostrophes from withoutNames / prose);
 * delegates any other non-ASCII string (Turkish I/İ/ı, accents, umlauts) straight to foldText. */
function foldFast(s: string): string {
  const plain = s.includes('’') || s.includes('‘') ? s.replace(/[‘’]/g, '\'') : s
  if (ASCII_ONLY.test(plain)) {
    return plain.toLowerCase().replace(/\s*\(unnamed\)\s*$/, '').replace(/'[a-z]+/g, '').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(?:the|a|an) /, '')
  }
  return foldText(plain)
}

/** Folded tokens preserving Unicode letters, Turkish I/İ/ı, digits (any length) and apostrophe case endings stripped. */
function foldTokens(text: string | null | undefined): string[] {
  if (!text) return []
  // Keep French elided heads separated so "l'Observatoire" keeps "observatoire" and "n'est" keeps "est", while Turkish/English
  // apostrophe endings ("Çağrı'nın", "Drebber's", "Ankara'da") are stripped by foldText.
  const prepared = text.includes('\'') || text.includes('’') ? text.replace(FR_ELISION, ' ') : text
  const folded = foldFast(prepared)
  return folded ? folded.split(' ') : []
}

const DIGITS = /^\d+$/

/** Name words (subject / object / value / statement words): digits of any length or non-stop words of >= 3 letters. */
function toNameWords(text: string | null | undefined): string[] {
  return foldTokens(text).filter(w => DIGITS.test(w) || (w.length >= 3 && !ALL_STOP.has(w)))
}

/** Content stems for statement comparison: app's English stemmer + Turkish copula (-dır/-dir/-dur/-dür on 7+ letters, as in
 * language.ts) + store-once's 5-letter prefix for agglutinative/inflected languages. */
function stemsOf(tokens: string[]): string[] {
  const out: string[] = []
  for (const w of tokens) {
    if (DIGITS.test(w)) { out.push(w); continue }
    if (w.length < 3 || ALL_STOP.has(w)) continue
    let s = stem(w)
    if (s.length >= 7 && /d[iu]r$/.test(s)) s = s.slice(0, -3)
    out.push(s.length > 5 ? s.slice(0, 5) : s)
  }
  return out
}

/** Answer words for value-clash checks: digits of any length, or non-stop words passed through the English stemmer (not truncated). */
function toAnswerWords(text: string | null | undefined): string[] {
  return foldTokens(text).filter(w => DIGITS.test(w) || (w.length >= 2 && !ALL_STOP.has(w))).map(w => (DIGITS.test(w) ? w : stem(w)))
}

// Short-ending match (same rule as store-once.ts namedAt): exact, or a 4+-letter word with <= 4 trailing letters ("ankara" in "ankarada", "gozlemevi" in "gozlemevinde").
const wordFits = (hay: string, needle: string) =>
  hay === needle || (needle.length >= 4 && hay.startsWith(needle) && hay.length - needle.length <= 4)
const wordFitsEither = (a: string, b: string) => wordFits(a, b) || wordFits(b, a)

// Negation detection across en, tr, de, fr, es on the statement with names removed (so a surname like "Yılmaz" never triggers).
const NEG_WORDS = new Set([
  // en
  'not', 'no', 'never', 'none', 'nothing', 'neither', 'nor', 'without', 'cannot', 'cant', 'isnt', 'arent', 'wasnt', 'werent', 'doesnt', 'dont', 'didnt', 'hasnt', 'havent', 'hadnt', 'wont', 'wouldnt', 'couldnt', 'shouldnt',
  // tr
  'degil', 'degildi', 'degildir', 'degilse', 'yok', 'yoktur', 'yoktu', 'hic', 'asla', 'hayir', 'olmadan', 'olmayan',
  // de
  'nicht', 'kein', 'keine', 'keinen', 'keinem', 'keiner', 'keines', 'nie', 'niemals', 'niemand', 'nichts', 'ohne', 'weder',
  // fr
  'ne', 'pas', 'jamais', 'rien', 'aucun', 'aucune', 'personne', 'sans', 'non',
  // es
  'nunca', 'jamas', 'nada', 'nadie', 'ningun', 'ninguno', 'ninguna', 'tampoco', 'sin',
])
// English contractions ("isn't", "don't") and French "n'..." elision (only before vowel/h/y, never withoutNames's "N’s").
const NEG_CONTRACT = /(?<![\p{L}])(?:isn|aren|wasn|weren|doesn|don|didn|hasn|haven|hadn|won|wouldn|couldn|shouldn|can)[’']t(?![\p{L}])|(?<![\p{L}])n[’'](?=[aeiouyhàâäéèêëîïôöùûüœ])/iu
// Turkish negative verbal suffixes on a >= 2-letter verb stem ("yaşamıyor", "gitmedi", "gelmemiş", "yaşamaz", "gitmeyecek").
// Only Turkish verbal person/tense endings follow, so English words like "amazed" or "immediate" never match.
const TR_NEG_VERB = /^[\p{L}]{2,}(?:m[aıiuü]yor(?:um|sun|uz|sunuz|lar|du|dum|dun|duk|dular)?|m[ae]d[ıiuü](?:m|n|k|n[ıiuü]z|lar|ler)?|m[ae]m[ıiuü]ş(?:[ıiuü]m|s[ıiuü]n|[ıiuü]z|s[ıiuü]n[ıiuü]z|lar|ler|t[ıiuü]r|t[ıiuü])?|m[ae]y[ae]c[ae][kğ](?:[ıiuü]m|s[ıiuü]n|[ıiuü]z|ler|lar|t[ıiuü]r)?|m[ae]z(?:s[ıiuü]n|[ıiuü]z|ler|lar|d[ıiuü])?|m[ae]y[ae]n(?:ler|lar)?)$/iu
const TR_NEG_EXCEPT = new Set(['namaz', 'elmas', 'beyaz', 'kirmizi', 'ramazan'])
const VALUE_NEG = new Set(['no', 'not', 'never', 'hayir', 'degil', 'yok', 'nein', 'non', 'dead', 'deceased', 'olu', 'oldu', 'tot', 'mort', 'morte', 'muerto', 'muerta'])

function hasNegation(bare: string, bareTokens: string[], value: string | null): boolean {
  if ((bare.includes('\'') || bare.includes('’')) && NEG_CONTRACT.test(bare)) return true
  for (let i = 0; i < bareTokens.length; i++) if (NEG_WORDS.has(bareTokens[i]!)) return true
  // Turkish negative verbs rely on original Turkish vowels (ı/ş/ğ/ö/ü), so check raw tokens only when a token could carry -m...
  if (bare.includes('m') || bare.includes('M')) {
    const plain = bare.includes('’') || bare.includes('‘') ? bare.replace(/[‘’]/g, '\'') : bare
    const ascii = ASCII_ONLY.test(plain)
    const rawTokens = ascii ? plain.toLowerCase().split(/[^a-z]+/) : (plain.normalize('NFKC').toLocaleLowerCase('tr').match(/[\p{L}]+/gu) ?? [])
    for (let i = 0; i < rawTokens.length; i++) {
      const raw = rawTokens[i]!
      if (raw.length >= 5 && raw.includes('m') && TR_NEG_VERB.test(raw) && !TR_NEG_EXCEPT.has(foldFast(raw))) return true
    }
  }
  if (value) {
    const vt = foldTokens(value)
    for (let i = 0; i < vt.length; i++) if (VALUE_NEG.has(vt[i]!)) return true
  }
  return false
}

/** What the rule needs of one candidate, tokenised once. */
export interface DupProfile {
  fact: DupFact
  spoken: boolean
  speaker: string
  negated: boolean
  subjectWords: string[]
  /** words of the statement plus the names: what the other side's names must be found in */
  all: Set<string>
  /** `all` plus 1–4 letter stripped prefixes (down to length 4) for O(1) short-ending fit checks */
  allFit: Set<string>
  /** name words from subject, object, value */
  names: Set<string>
  namesList: string[]
  /** the statement's stems, names included: what `likeness` compares */
  whole: Set<string>
  /** object + value words, for value clash */
  answer: Set<string>
  answerList: string[]
  /** standalone numbers in the statement/value, to catch numeric contradictions */
  digits: Set<string>
}

// Bounded cache of tokenised profile fields keyed on every input field dupProfile reads (pure & deterministic; mirrors
// recheck.ts's bounded cache so repeated Review refreshes over 859+ waiting rows don't re-tokenise unchanged statements).
const PROFILE_CACHE_MAX = 4000
const profileCache = new Map<string, Omit<DupProfile, 'fact'>>()

export function dupProfile(f: DupFact): DupProfile {
  const key = `${f.kind ?? ''}\0${f.subject}\0${f.predicate}\0${f.object ?? ''}\0${f.value ?? ''}\0${f.statement}\0${f.time_label ?? ''}\0${f.t_from ?? ''}\0${f.t_to ?? ''}\0${f.speaker ?? ''}`
  const hit = profileCache.get(key)
  if (hit) return { ...hit, fact: f }
  const subjectWords = [...new Set(toNameWords(f.subject))]
  const objWords = f.object ? toNameWords(f.object) : []
  const valWords = f.value ? toNameWords(f.value) : []
  const names = new Set([...subjectWords, ...objWords, ...valWords])
  const namesList = [...names]
  const stmtWords = toNameWords(f.statement)
  const all = new Set([...stmtWords, ...namesList])
  const allFit = new Set<string>(all)
  for (const w of all) {
    for (let k = 1; k <= 4 && w.length - k >= 4; k++) allFit.add(w.slice(0, w.length - k))
  }
  const without = withoutNames(f.statement, [f.subject, f.object, f.value, f.speaker])
  const withoutTokens = foldTokens(without)
  const whole = new Set(stemsOf(foldTokens(f.statement)))
  const answerList = f.object || f.value ? [...new Set(toAnswerWords(f.object && f.value ? `${f.object} ${f.value}` : (f.object ?? f.value)))] : []
  const digits = new Set<string>()
  for (const w of all) if (DIGITS.test(w)) digits.add(w)
  const built: Omit<DupProfile, 'fact'> = {
    spoken: spokenClaim(f),
    speaker: spokenClaim(f) ? foldFast(f.speaker ?? '') : '',
    negated: hasNegation(without, withoutTokens, f.value),
    subjectWords,
    all,
    allFit,
    names,
    namesList,
    whole,
    answer: new Set(answerList),
    answerList,
    digits,
  }
  if (profileCache.size >= PROFILE_CACHE_MAX) profileCache.delete(profileCache.keys().next().value!)
  profileCache.set(key, built)
  return { ...built, fact: f }
}

const covers = (a: DupProfile, b: DupProfile) => {
  if (!a.namesList.length) return false
  for (let i = 0; i < a.namesList.length; i++) if (!b.allFit.has(a.namesList[i]!)) return false
  return true
}

/** Same subject when one side's subject words all fit inside the other's ("Holmes" ⊂ "Sherlock Holmes", "Lucy" ⊂ "Lucy Ferrier").
 * Two people sharing only a surname ("Çağrı Işık" vs "Selin Işık") have non-overlapping given names → false. */
const sameSubject = (a: DupProfile, b: DupProfile) => {
  if (!a.subjectWords.length || !b.subjectWords.length) return false
  if (a.fact.subject === b.fact.subject) return true
  const aInB = a.subjectWords.every(w => b.subjectWords.some(x => wordFitsEither(w, x)))
  if (aInB) return true
  return b.subjectWords.every(w => a.subjectWords.some(x => wordFitsEither(w, x)))
}

/** When subjects differ ("Lucy Ferrier" vs "John Ferrier"), both subjects must be named in both facts (an inverse relation).
 * Prevents "Selin Işık, sister of Çağrı Işık, works at X" from matching "Çağrı Işık works at X" (a doesn't name Selin). */
const subjectsCompatible = (a: DupProfile, b: DupProfile) => {
  if (sameSubject(a, b)) return true
  if (!a.subjectWords.length || !b.subjectWords.length) return false
  for (let i = 0; i < a.subjectWords.length; i++) if (!b.allFit.has(a.subjectWords[i]!)) return false
  for (let i = 0; i < b.subjectWords.length; i++) if (!a.allFit.has(b.subjectWords[i]!)) return false
  return true
}

const answersOverlap = (a: DupProfile, b: DupProfile) =>
  a.answerList.some(w => b.answer.has(w) || b.answerList.some(x => wordFitsEither(w, x)))

const clash = (a: DupProfile, b: DupProfile) => {
  // Disjoint standalone numbers (e.g. "30" vs "40") when both sides state a number → never duplicates.
  if (a.digits.size > 0 && b.digits.size > 0 && ![...a.digits].some(d => b.digits.has(d))) return true
  if (a.fact.predicate !== b.fact.predicate || !sameSubject(a, b)) return false
  if (isDetailPredicate(a.fact.predicate) && a.fact.value?.trim() && b.fact.value?.trim()) {
    if (!sameDetailValue(foldFast(a.fact.value), foldFast(b.fact.value))) return true
  }
  return a.answer.size > 0 && b.answer.size > 0 && !answersOverlap(a, b)
}

const timeDiffers = (a: DupProfile, b: DupProfile) => {
  if (a.fact.time_label && b.fact.time_label && a.fact.time_label !== b.fact.time_label) return true
  if (a.fact.t_from != null && b.fact.t_from != null && (a.fact.t_from !== b.fact.t_from || (a.fact.t_to ?? null) !== (b.fact.t_to ?? null))) return true
  return false
}

/** How much of the two sentences is the same words: 2 × shared ÷ both (0–1), so a long sentence that merely contains a short one
 * is not alike. */
const likeness = (a: DupProfile, b: DupProfile) => {
  if (!a.whole.size || !b.whole.size) return 0
  const [small, big] = a.whole.size <= b.whole.size ? [a.whole, b.whole] : [b.whole, a.whole]
  let n = 0
  for (const w of small) if (big.has(w)) n++
  return 2 * n / (a.whole.size + b.whole.size)
}

/** One relation with its sides changed over: the same predicate, and each one's subject is the other's object. */
const turnedRound = (a: DupProfile, b: DupProfile) =>
  a.fact.predicate === b.fact.predicate && !sameSubject(a, b) && !MUTUAL.test(a.fact.predicate.toLowerCase())

/** The same answer: every answer word of the shorter one is in the other's. */
const sameAnswer = (a: DupProfile, b: DupProfile) => {
  const [small, big] = a.answerList.length <= b.answerList.length ? [a, b] : [b, a]
  return small.answerList.length > 0 && small.answerList.every(w => big.answer.has(w) || big.answerList.some(x => wordFitsEither(w, x)))
}

/** The rule on two profiles. */
export function possibleDuplicateOf(a: DupProfile, b: DupProfile) {
  if (a.fact.id === b.fact.id) return false
  if (a.spoken !== b.spoken || a.negated !== b.negated) return false
  if (a.spoken && a.speaker !== b.speaker) return false
  if (timeDiffers(a, b)) return false
  if (!(covers(a, b) || covers(b, a))) return false
  if (!subjectsCompatible(a, b) || clash(a, b)) return false
  if (turnedRound(a, b)) return false
  const need = a.fact.predicate !== b.fact.predicate ? 0.7 : sameAnswer(a, b) ? 0.5 : 0.6
  return likeness(a, b) >= need
}
export const possibleDuplicate = (a: DupFact, b: DupFact) => possibleDuplicateOf(dupProfile(a), dupProfile(b))

/** Every possible-duplicate pair among `facts` (a pair once, as ids in input order). Tokenises each fact once and indexes
 * `allFit` (words + 1–4 letter stripped prefixes down to length 4) so short-ending matches are O(1). `allowed(a, b)`: extra
 * filter per pair (same timeline, not dismissed). */
export function duplicatePairs(facts: DupFact[], allowed: (a: DupFact, b: DupFact) => boolean = () => true): [string, string][] {
  const n = facts.length
  const profiles = facts.map(dupProfile)
  const byWord = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    for (const w of profiles[i]!.allFit) {
      let list = byWord.get(w)
      if (!list) byWord.set(w, list = [])
      list.push(i)
    }
  }
  const seen = new Set<number>()
  const pairs: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const p = profiles[i]!
    if (!p.namesList.length) continue
    // A candidate b that p covers (every name word of p is in b.allFit) appears in the bucket of p's rarest name word.
    let rarest = p.namesList[0]!
    let bestLen = byWord.get(rarest)?.length ?? 0
    for (let k = 1; k < p.namesList.length; k++) {
      const w = p.namesList[k]!
      const len = byWord.get(w)?.length ?? 0
      if (len < bestLen) { bestLen = len; rarest = w }
    }
    const bucket = byWord.get(rarest)
    if (!bucket) continue
    for (let m = 0; m < bucket.length; m++) {
      const j = bucket[m]!
      if (j === i) continue
      const lo = i < j ? i : j
      const hi = i < j ? j : i
      const key = lo * n + hi
      if (seen.has(key)) continue
      seen.add(key)
      if (possibleDuplicateOf(profiles[lo]!, profiles[hi]!) && allowed(profiles[lo]!.fact, profiles[hi]!.fact)) pairs.push([lo, hi])
    }
  }
  return pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([i, j]) => [facts[i]!.id, facts[j]!.id])
}

/** id → ids of the other candidates it may duplicate (empty array when none), for every fact given. */
export function duplicatesOf(facts: DupFact[], allowed?: (a: DupFact, b: DupFact) => boolean) {
  const out = new Map<string, string[]>(facts.map(f => [f.id, []]))
  for (const [a, b] of duplicatePairs(facts, allowed)) { out.get(a)!.push(b); out.get(b)!.push(a) }
  return out
}
