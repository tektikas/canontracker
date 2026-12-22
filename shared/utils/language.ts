// A project's language: the language everything the AI writes for the project is in (candidate statements, critic notes,
// conflict explanations, answers, continuity findings, research answers). Names, quotes and the structured fields the
// deterministic engines read are never translated (server/utils/language.ts says which field is which, per prompt).
// Stored on projects.language as a code from LANGUAGES, or as the name a person typed under "Other" (free text the
// prompts take as it is). Null = not known yet: the project's first import detects it (detectLanguage); English until then.
// Plain data and pure functions: the settings page, the server and scripts/language-check.ts read the same code.

export const LANGUAGES = { en: 'English', tr: 'Turkish', de: 'German', fr: 'French', es: 'Spanish' } as const
export type LanguageCode = keyof typeof LANGUAGES
export const DEFAULT_LANGUAGE: LanguageCode = 'en'
export const isLanguageCode = (v: unknown): v is LanguageCode => typeof v === 'string' && Object.hasOwn(LANGUAGES, v)
/** The name a prompt and the page use: "Turkish" for tr, the typed name for Other, English for null. */
export const languageName = (stored: string | null | undefined) => (isLanguageCode(stored) ? LANGUAGES[stored] : stored?.trim() || LANGUAGES[DEFAULT_LANGUAGE])

// "Other": a language name a person types. Letters (any script), spaces, hyphens, apostrophes and brackets, 2–40 characters,
// so it reads as a name in a prompt and can't carry an instruction. A known language's name (any case) becomes its code.
export const OTHER_LANGUAGE = /^[\p{L}][\p{L}\p{M} '’()-]{1,39}$/u
export function cleanLanguage(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim().replace(/\s+/g, ' ')
  if (isLanguageCode(s)) return s
  const known = (Object.keys(LANGUAGES) as LanguageCode[]).find(k => LANGUAGES[k].toLowerCase() === s.toLowerCase())
  if (known) return known
  return OTHER_LANGUAGE.test(s) ? s : null
}

// --- Detection -----------------------------------------------------------------------------------------------------------
// Deterministic and cheap: common short words of each language, plus letters only one of them uses. A document is the
// language with the most hits; a mixed document goes to the one most of its words are in. Not a classifier: it only has to
// tell the languages above apart in a page of prose, and say "don't know" for a few words or a list of names.
export const STOP: Record<LanguageCode, Set<string>> = {
  en: new Set('the and of to in is are was were has have had he she it its his her they their them with for on at by from that this not be as who which after before into will would there what when been but or'.split(' ')),
  tr: new Set('ve bir her bu da ile için olarak gibi çok daha ama şu ki mı mu mü var yok sonra önce kadar onun olan diye değil ise veya şey ben sen biz onlar kendi iki artık hiç bile çünkü şimdi göre üzerine içinde değildi oldu olur'.split(' ')),
  de: new Set('der die das und ist nicht ein eine zu mit sich auf für von dem den auch im sie er wird aus bei nach wie noch sind hat einen oder aber'.split(' ')),
  fr: new Set('le les et est une des du dans que qui pour pas sur au avec il elle ce sont mais ou sa ses aux cette était nous vous'.split(' ')),
  es: new Set('el los las y es una que del por con para se su al lo como pero más está fue sus muy también entre'.split(' ')),
}
// Letters that mark one language among these five (ö, ü and ç are shared by two, so they mark none).
const MARK: Record<LanguageCode, RegExp | null> = { en: null, tr: /[ğşıİĞŞ]/u, de: /[ßä]/u, fr: /[èêàùœë]/u, es: /[ñ¿¡áíóú]/u }

const words = (text: string) => text.replace(/İ/g, 'i').normalize('NFC').match(/[\p{L}’']+/gu)?.map(w => w.toLowerCase().replace(/[’']+.*$/u, '')).filter(Boolean) ?? []

/** Hits per language: its common words, plus every word written with a letter only it uses. With `own` (judging a sentence
 * against the project's language), a word that is also one of that language's common words counts for it alone: "her" is
 * English and Turkish ("every"), "que" French and Spanish, and neither makes a correct sentence read as mixed. */
export function languageScores(text: string, own?: LanguageCode): Record<LanguageCode, number> {
  const out = { en: 0, tr: 0, de: 0, fr: 0, es: 0 } as Record<LanguageCode, number>
  const raw = text.slice(0, 40_000).match(/[\p{L}’']+/gu) ?? []
  for (const w of words(text.slice(0, 40_000))) {
    if (own && STOP[own].has(w)) { out[own]++; continue }
    for (const k of Object.keys(STOP) as LanguageCode[]) if (STOP[k].has(w)) out[k]++
  }
  for (const w of raw) for (const k of Object.keys(MARK) as LanguageCode[]) if (MARK[k]?.test(w)) out[k]++
  // English possessive ('s) is English grammar even on a name from another language ("Futurian anne's").
  out.en += (text.match(/\p{L}['’]s(?![\p{L}])/gu) ?? []).length
  return out
}

/** The language of a document, or null when its text doesn't say (fewer than 3 hits, or two languages nearly tied). */
export function detectLanguage(text: string): LanguageCode | null {
  const s = Object.entries(languageScores(text)).sort((a, b) => b[1] - a[1]) as [LanguageCode, number][]
  const [best, second] = [s[0]!, s[1]!]
  return best[1] >= 3 && best[1] >= second[1] * 1.5 ? best[0] : null
}

// --- One statement ---------------------------------------------------------------------------------------------------------
// Is one short sentence (a fact statement) in the project's language? Decided by evidence, never by one word (c156: a Turkish
// sentence with Spanish "el" (hand) or a name cut out of "Alplerin" is Turkish). Names are taken out first, whole (a name with
// the ending written on it goes with it: "Alpler" takes "Alplerin", or "in" would read as English). Each language then scores
// weighted hits: a common word only that language has, a letter only it uses, or a Turkish ending (below) weigh 1. A word that
// is a common word of the project's language and of another is neutral (it proves nothing: "her", "que"). Then, like
// detectLanguage, one clear winner is required:
//   'yes'    the project's language has evidence and no other does, or it has at least 1.5x the best other's;
//   'no'     another language has at least 2 hits and at least 1.5x the project language's (so one stray foreign word in a
//            sentence of the project's language is no more than a loanword, while "İki çocuklu Futurian anne's child count is
//            two." (English 2, Turkish 1) and a plain English sentence in a Turkish project are);
//   'unsure' anything else: no signal (a few words, names only), or two languages nearly tied.
// Only the five known languages can be judged; any other language is always 'unsure'. Names and words in double quotes (titles,
// spoken lines: never translated) are left out first, so a Turkish sentence with an English title in it is Turkish.
// Turkish is agglutinative: its endings are evidence where a short sentence has no common word. Strong endings (a name's
// apostrophe ending: Futurian'lar, Mara'nın; present -iyor; -abilir; -mış) are matched on the word, "-dır/-dir/-dur/-dür" only
// on a word of 7+ letters; all endings together weigh 1 (Spanish and French verbs end in -dir, -tir, so endings never decide alone).
// A name's apostrophe ending counts only on a capitalised stem that isn't a French elision ("Quelqu'un", "L'un", "d'un" are French).
const TR_APOS = /^[\p{L}]+[’'](?:lar|ler|nın|nin|nun|nün|dır|dir|dur|dür|ın|in|un|ün|da|de|ta|te|dan|den|tan|ten|ya|ye|yı|yi|yu|yü|la|le|yla|yle|ydı|ydi)$/iu
const ELISION = /^(?:d|l|j|qu|n|s|c|m|t|quelqu|aujourd|lorsqu|puisqu|jusqu)$/iu
const TR_END = /^[\p{L}]{3,}(?:ıyor|iyor|uyor|üyor|abilir|ebilir|ılmış|ilmiş|mıştır|miştir|ması|mesi|lığı|liği|luğu|lüğü|ları|leri|larının|lerinin|ından|inden|ındaki|indeki)$/iu
const TR_COPULA = /^[\p{L}]{4,}(?:d[ıiuü]r)$/iu
const turkishEnding = (raw: string) => {
  if (TR_APOS.test(raw)) return /^\p{Lu}/u.test(raw) && !ELISION.test(raw.replace(/[’'].*$/u, ''))
  return TR_END.test(raw) || TR_COPULA.test(raw)
}

/** Weighted evidence per language for one sentence, names already taken out. */
function statementScores(text: string, own: LanguageCode): { score: Record<LanguageCode, number>, ending: number } {
  const out = { en: 0, tr: 0, de: 0, fr: 0, es: 0 } as Record<LanguageCode, number>
  const tokens = text.slice(0, 40_000).match(/[\p{L}’']+/gu) ?? []
  let endings = 0
  for (const raw of tokens) {
    const w = raw.replace(/İ/g, 'i').normalize('NFC').toLowerCase().replace(/[’']+.*$/u, '')
    if (!w) continue
    const stop = (Object.keys(STOP) as LanguageCode[]).filter(k => STOP[k].has(w))
    // Common in the project's language and another: neutral. Otherwise every language that has it.
    if (!(stop.includes(own) && stop.length > 1)) for (const k of stop) out[k]++
    for (const k of Object.keys(MARK) as LanguageCode[]) if (MARK[k]?.test(raw)) out[k]++
    if (turkishEnding(raw)) endings++
  }
  // Endings alone are weak evidence (a Spanish or French word can end like one): all of them together weigh 1, never the 2 hits a 'no' needs.
  const ending = Math.min(endings, 1)
  out.tr += ending
  // English possessive ('s) is English grammar even on a name from another language ("Futurian anne's").
  out.en += (text.match(/\p{L}['’]s(?![\p{L}])/gu) ?? []).length
  return { score: out, ending }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The text without its names. A name goes whole: with the letters and apostrophe ending written on it, from a word's start. */
export function withoutNames(statement: string, names: (string | null | undefined)[]): string {
  let text = statement
  for (const n of names.filter((n): n is string => !!n?.trim()).map(n => n.trim()).filter(n => n.length >= 2).sort((a, b) => b.length - a.length)) {
    // A one- or two-letter name only as a word of its own (with an ending after an apostrophe); longer ones take any ending.
    const tail = n.length >= 3 ? '[\\p{L}]*(?:[’\']\\p{L}+)?' : '(?:[’\']\\p{L}+)?'
    // English possessive stays: "Futurian anne's child" is English grammar on a name (the name's own letters go).
    text = text.replace(new RegExp(`(?<![\\p{L}])${esc(n).replace(/\s+/g, '\\s+')}${tail}(?![\\p{L}])`, 'giu'), m => /\p{L}[’']s$/iu.test(m) ? ' N’s' : ' ')
  }
  return text
}

/** Words in double quotes (a title, a line a character says) are never translated, so they say nothing about the sentence. */
const withoutQuoted = (text: string) => text.replace(/"[^"]*"|“[^”]*”|«[^»]*»|„[^“”]*[“”]/gu, ' ')

export function statementLanguage(statement: string, language: string | null | undefined, names: (string | null | undefined)[] = []): 'yes' | 'no' | 'unsure' {
  const code = isLanguageCode(language) ? language : language == null ? DEFAULT_LANGUAGE : null
  if (!code) return 'unsure'
  const { score: s, ending } = statementScores(withoutQuoted(withoutNames(statement, names)), code)
  const mine = s[code]
  const rivals = (Object.keys(s) as LanguageCode[]).filter(k => k !== code)
  const other = rivals.reduce((n, k) => Math.max(n, s[k]), 0)
  // The same without a Turkish ending's point: an ending alone (Spanish "decidir") is never proof of a foreign sentence.
  const otherWords = rivals.reduce((n, k) => Math.max(n, k === 'tr' ? s[k] - ending : s[k]), 0)
  if (other >= 2 && other >= mine * 1.5) return 'no'
  // Another language's word and nothing of the project's own: a plain sentence in that language ("Holmes is a consulting detective.").
  if (otherWords >= 1 && mine === 0) return 'no'
  if (mine >= 1 && (other === 0 || mine >= other * 1.5)) return 'yes'
  return 'unsure'
}

// --- Rewording output (server/utils/model.ts rewordStatements) ---------------------------------------------------------
// Model output → the statements we may store. One per asked id; dropped (with why, for the model_calls trace): an id nobody
// asked about or answered twice, an empty or over-long statement, a statement over one line, or one that loses a name: every
// name of the fact (subject, object) the old statement spells out must still be there, letter for letter (case aside), so a
// rewording can't translate or respell a name. Grammatical endings after a name are fine ("Mara" → "Mara'nın").
const fold = (s: string) => s.toLocaleLowerCase('tr').normalize('NFC')
export function cleanRewordings(raw: unknown, asked: { id: string, statement: string, subject: string, object: string | null }[]) {
  const byId = new Map(asked.map(a => [a.id, a]))
  const statements = new Map<string, string>()
  const why: string[] = []
  for (const o of Array.isArray(raw) ? raw : []) {
    const id = typeof o?.id === 'string' ? o.id.trim() : ''
    const a = byId.get(id)
    if (!a) { why.push('not asked'); continue }
    if (statements.has(id)) { why.push('second statement'); continue }
    const s = typeof o?.statement === 'string' ? o.statement.trim() : ''
    if (!s || s.length > 500) { why.push('empty or too long'); continue }
    if (/[\r\n]/.test(s)) { why.push('more than one line'); continue }
    const lost = [a.subject, a.object].filter((n): n is string => !!n?.trim()).find(n => fold(a.statement).includes(fold(n)) && !fold(s).includes(fold(n)))
    if (lost) { why.push('changed a name'); continue }
    statements.set(id, s.replace(/\s+/g, ' '))
  }
  return { statements, why }
}
