// The AI's calendar suggestion for a project (server/utils/calendar-suggest.ts): on a project's first import the AI reads the
// text and says which story calendar fits it (shared/utils/story-calendar.ts). Grounded, or nothing: the model returns the
// sentences that show it, each is checked word for word against the stored version (the server's verify callback:
// findQuotePassage, and the match must start and end on a word edge, quoteAtWordEdges, so "2 March 2031" cut out of
// "12 March 2031" or "moon" out of "Frostmoon" is refused), and every part of the suggestion must be read in a verified quote:
//   gregorian  D1's date (YYYY-MM-DD, the earliest story date the text states) parses as a real date and is written in a
//              verified quote ("12 March 2031", "March 12, 2031", "2031-03-12"; month names of English and the project's
//              language: Turkish, German, French or Spanish);
//   custom     each month name is in a verified quote (names that aren't are dropped; none left = no suggestion). A number
//              feeds a field only where it stands: a month's length with a day word next to that month's name ("Frostmoon of
//              40 days", "40 days of Frostmoon"), D1's year next to a year word or the era label ("Year 312", "312 AS"), D1's day
//              next to D1's month ("3rd of Frostmoon", "Frostmoon 3"); the sign must match and one number in the text feeds at
//              most one field. Anything not read that way is left empty: the panel says the text doesn't state it.
// Anything else (relative days, clock times only, a date with no year) is no suggestion: the project keeps story days.
// It is a suggestion only: nothing here changes a calendar. A person confirms it in Project settings or ignores it.
import { CALENDAR_LIMITS, checkCalendar, GREGORIAN_MONTHS, type StoryCalendar } from './story-calendar.ts'

export interface SuggestionQuote { quote: string, document_id: string, passage_id: string }
export interface SuggestedMonth { name: string, days: number | null }
export type CalendarSuggestion =
  | { kind: 'gregorian', start: string, quotes: SuggestionQuote[], document_id: string }
  | { kind: 'custom', months: SuggestedMonth[], year: number | null, month: number | null, day: number | null, era: string, quotes: SuggestionQuote[], document_id: string }
export type GroundedSuggestion = { suggestion: CalendarSuggestion, why: null } | { suggestion: null, why: string }

const MAX_QUOTES = 20
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u
/** A quote's match in a passage starts and ends on a word edge (no letter or digit just before or after it) somewhere. */
export function quoteAtWordEdges(passage: string, quote: string) {
  if (!quote) return false
  for (let i = passage.indexOf(quote); i >= 0; i = passage.indexOf(quote, i + 1)) {
    const before = i > 0 ? passage[i - 1]! : ''
    const after = passage[i + quote.length] ?? ''
    if (!LETTER_OR_DIGIT.test(before) && !LETTER_OR_DIGIT.test(after)) return true
  }
  return false
}

// Month names per language. English, German and Turkish write them capitalised (so "may" and "mart" as words don't count);
// French and Spanish in lower case (or capitalised at the start of a sentence).
const MONTHS: Record<string, { names: string[][], lower: boolean }> = {
  en: { names: [GREGORIAN_MONTHS, ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], ['', '', '', '', '', '', '', '', 'Sept', '', '', '']], lower: false },
  tr: { names: [['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık']], lower: false },
  de: { names: [['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'], ['Jänner', '', '', '', '', '', '', '', '', '', '', '']], lower: false },
  fr: { names: [['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']], lower: true },
  es: { names: [['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'], ['', '', '', '', '', '', '', '', 'setiembre', '', '', '']], lower: true },
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const NB = '(?<![\\p{L}\\p{N}])' // not after a letter or digit
const NA = '(?![\\p{L}\\p{N}])' // not before one
const ISO = /(?<![\p{N}-])(\d{4})-(\d{2})-(\d{2})(?![\p{N}]|-\p{N})/gu
const datePatterns = new Map<string, { monthOf: Map<string, number>, dayFirst: RegExp, monthFirst: RegExp }>()
function patternsFor(language: string | null | undefined) {
  const langs = ['en', ...(language && language !== 'en' && MONTHS[language] ? [language] : [])]
  const key = langs.join('+')
  let p = datePatterns.get(key)
  if (!p) {
    const monthOf = new Map<string, number>()
    for (const l of langs) {
      for (const list of MONTHS[l]!.names) {
        list.forEach((m, i) => {
          if (!m) return
          monthOf.set(m, i + 1)
          if (MONTHS[l]!.lower) monthOf.set(m.charAt(0).toUpperCase() + m.slice(1), i + 1)
        })
      }
    }
    const re = [...monthOf.keys()].sort((a, b) => b.length - a.length).map(escape).join('|')
    p = {
      monthOf,
      // "12 March 2031", "12th of March, 2031", "12. März 2031", "1er mars 2031", "12 de marzo de 2031", "12 Mart 2031'de"
      dayFirst: new RegExp(`${NB}(\\d{1,2})(?:st|nd|rd|th|er|\\.)?\\s+(?:of\\s+|de\\s+)?(${re})\\.?${NA},?\\s+(?:de\\s+)?(\\d{4})(?!\\p{N})`, 'gu'),
      // "March 12, 2031", "March 12th 2031"
      monthFirst: new RegExp(`${NB}(${re})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\p{N})`, 'gu'),
    }
    datePatterns.set(key, p)
  }
  return p
}

const iso = (y: string | number, m: number, d: string | number) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
const realDate = (s: string) => 'calendar' in checkCalendar({ kind: 'gregorian', start: s })
/** Every real calendar date written in a text, as YYYY-MM-DD (only dates with a day, a month and a four-digit year), reading
 * month names of English and `language` (the project's language code). */
export function gregorianDatesIn(text: string, language?: string | null): string[] {
  const p = patternsFor(language)
  const out = new Set<string>()
  for (const m of text.matchAll(ISO)) out.add(iso(m[1]!, Number(m[2]), m[3]!))
  for (const m of text.matchAll(p.dayFirst)) out.add(iso(m[3]!, p.monthOf.get(m[2]!)!, m[1]!))
  for (const m of text.matchAll(p.monthFirst)) out.add(iso(m[3]!, p.monthOf.get(m[1]!)!, m[2]!))
  return [...out].filter(realDate)
}

const squash = (s: string) => s.trim().replace(/\s+/g, ' ')
/** The words, as whole words, in a text (case folded). */
export const hasWords = (text: string, words: string) => !!words && new RegExp(`${NB}${escape(squash(words))}${NA}`, 'iu').test(text.replace(/\s+/g, ' '))

// ---- numbers where they stand -------------------------------------------------------------------------------------------
const DAY_WORDS = '(?:days?|gün|günlük|tage?n?|tag|jours?|días?|dias?)'
const YEAR_WORDS = '(?:year|yıl|yılı|yılında|jahr|jahres|année|an|año)'
const NUM = '(-?\\d{1,7})' // the number token, with its sign
const NUM_EDGE = '(?<![\\p{N}-])' // not inside a longer number
// One number token = the quote it is in and where it starts there.
type Token = string
interface Hit { token: Token, value: number }
function hits(quotes: string[], pattern: string): Hit[] {
  const out: Hit[] = []
  const re = new RegExp(pattern, 'giud')
  quotes.forEach((q, qi) => {
    for (const m of q.replace(/\s+/g, ' ').matchAll(re)) out.push({ token: `${qi}:${m.indices![1]![0]}`, value: Number(m[1]) })
  })
  return out
}
// The first hit with this value whose number token isn't already used by another field; marks it used.
function take(found: Hit[], value: number | null, used: Set<Token>) {
  if (value == null) return null
  const h = found.find(x => x.value === value && !used.has(x.token))
  if (!h) return null
  used.add(h.token)
  return value
}
const monthLengths = (quotes: string[], name: string) => {
  const m = escape(name)
  return [
    ...hits(quotes, `${NB}${m}${NA}[\\s,:(—–-]*(?:(?:of|has|have|had|with|is|lasts|lasting|counts)\\s+)?${NUM_EDGE}${NUM}\\s+${DAY_WORDS}${NA}`),
    ...hits(quotes, `${NUM_EDGE}${NUM}\\s+${DAY_WORDS}\\s+(?:of|in)\\s+${m}${NA}`),
  ]
}
const yearNumbers = (quotes: string[], era: string) => [
  ...hits(quotes, `${NB}${YEAR_WORDS}\\s+${NUM_EDGE}${NUM}(?!\\p{N})`),
  ...hits(quotes, `${NUM_EDGE}${NUM}\\.?\\s+(?:yıl|yılı|yılında)${NA}`),
  ...(era ? hits(quotes, `${NUM_EDGE}${NUM}\\s+${escape(era)}${NA}`) : []),
]
const dayNumbers = (quotes: string[], name: string) => {
  const m = escape(name)
  return [
    ...hits(quotes, `${NUM_EDGE}${NUM}(?:st|nd|rd|th|\\.)?\\s+(?:day\\s+)?(?:of\\s+)?${m}${NA}`),
    ...hits(quotes, `${NB}${m}\\s+${NUM_EDGE}${NUM}(?:st|nd|rd|th)?(?![\\p{N}])(?!\\s+${DAY_WORDS}${NA})`),
  ]
}

// A month name / era label the calendar setting accepts (checkCalendar's rules, so "Use this calendar" saves as it is).
const okMonthName = (name: string) => 'calendar' in checkCalendar({ kind: 'custom', months: [{ name, days: 1 }], year: 1 })
const okEra = (era: string) => 'calendar' in checkCalendar({ kind: 'custom', months: [{ name: 'Month', days: 1 }], year: 1, era })
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : null)
const text = (v: unknown) => (typeof v === 'string' ? squash(v) : '')

/** The model's answer → a grounded suggestion, or why there is none. verify: a quote → where it is, word for word and on word
 * edges, in the stored version (the source's own characters), or null. language: the project's language code (month names). */
export function groundCalendarSuggestion(raw: unknown, verify: (quote: string) => SuggestionQuote | null, language?: string | null): GroundedSuggestion {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (r.kind !== 'gregorian' && r.kind !== 'custom') return { suggestion: null, why: r.kind === 'days' ? 'the AI kept story days' : 'no calendar kind' }
  const quotes: SuggestionQuote[] = []
  for (const q of (Array.isArray(r.quotes) ? r.quotes : []).slice(0, MAX_QUOTES)) {
    const hit = typeof q === 'string' ? verify(q) : null
    if (hit && !quotes.some(x => x.quote === hit.quote && x.passage_id === hit.passage_id)) quotes.push(hit)
  }
  if (!quotes.length) return { suggestion: null, why: 'no quote found word for word in the document' }
  const seen = quotes.map(q => q.quote)
  const document_id = quotes[0]!.document_id

  if (r.kind === 'gregorian') {
    const start = text(r.start)
    if (!realDate(start)) return { suggestion: null, why: `Day 1 "${start}" is not a real date` }
    if (!seen.some(q => gregorianDatesIn(q, language).includes(start))) return { suggestion: null, why: `Day 1 (${start}) is not written in a verified quote` }
    return { suggestion: { kind: 'gregorian', start, quotes, document_id }, why: null }
  }

  const used = new Set<Token>()
  const named: { name: string, days: number | null }[] = []
  for (const m of (Array.isArray(r.months) ? r.months : []).slice(0, CALENDAR_LIMITS.months)) {
    const name = text((m as { name?: unknown })?.name)
    if (!name || !okMonthName(name) || named.some(x => x.name.toLowerCase() === name.toLowerCase())) continue
    if (!seen.some(q => hasWords(q, name))) continue
    named.push({ name, days: int((m as { days?: unknown })?.days) })
  }
  if (!named.length) return { suggestion: null, why: 'no month name of the calendar is in a verified quote' }
  const months: SuggestedMonth[] = named.map(m => ({ name: m.name, days: m.days != null && m.days >= 1 && m.days <= CALENDAR_LIMITS.monthDays ? take(monthLengths(seen, m.name), m.days, used) : null }))
  const eraText = text(r.era)
  const era = eraText && okEra(eraText) && seen.some(q => hasWords(q, eraText)) ? eraText : ''
  const y = int(r.start_year)
  const year = y != null && Math.abs(y) <= CALENDAR_LIMITS.year ? take(yearNumbers(seen, era), y, used) : null
  const startMonth = text(r.start_month).toLowerCase()
  const mi = startMonth ? months.findIndex(m => m.name.toLowerCase() === startMonth) : -1
  const month = mi >= 0 ? mi + 1 : null
  const d = int(r.start_day)
  const max = month ? (months[month - 1]!.days ?? CALENDAR_LIMITS.monthDays) : 0
  const day = month && d != null && d >= 1 && d <= max ? take(dayNumbers(seen, months[month - 1]!.name), d, used) : null
  return { suggestion: { kind: 'custom', months, year, month, day, era, quotes, document_id }, why: null }
}

/** The calendar a suggestion proposes, when the text gave every part the setting needs (custom: each month's length and D1's
 * year; D1's month and day default to the first day of the first month, as a new calendar in the setting does). Null when the
 * person still has to fill something in. */
export function suggestedCalendar(s: CalendarSuggestion | null | undefined): StoryCalendar | null {
  if (!s) return null
  const c = s.kind === 'gregorian' ? checkCalendar({ kind: 'gregorian', start: s.start })
    : s.year == null || s.months.some(m => m.days == null) ? null
      : checkCalendar({ kind: 'custom', months: s.months, year: s.year, month: s.month ?? 1, day: s.day ?? 1, era: s.era })
  return c && 'calendar' in c ? c.calendar : null
}

/** What the person still fills in before the suggested calendar can be saved (the text didn't say). */
export function suggestionGaps(s: CalendarSuggestion | null | undefined): string[] {
  if (!s || s.kind !== 'custom') return []
  const missing = s.months.filter(m => m.days == null).map(m => m.name)
  return [
    ...(missing.length ? [`how many days ${missing.length === 1 ? missing[0] : 'each month'} has${missing.length > 1 && missing.length < s.months.length ? ` (${missing.join(', ')})` : ''}`] : []),
    ...(s.year == null ? ['the year of Day 1'] : []),
  ]
}
