// Self-check for the calendar suggestion's grounding (shared/utils/calendar-suggestion.ts): node scripts/calendar-suggestion-check.ts
// A model answer becomes a suggestion only as far as verified quotes show it: a quote cut inside a word or number is refused;
// a month length, D1's year and D1's day count only where their number stands (next to a day word and the month, a year word or
// the era, D1's month), with its sign, one number per field; real dates are read in English and the project's language only.
// The verify stub stands for the server's (calendar-suggest.ts): the quote is in the passage and on word edges there.
// Exits non-zero on a failure.
import assert from 'node:assert/strict'
import * as mod from '../shared/utils/calendar-suggestion.ts'

const { gregorianDatesIn, groundCalendarSuggestion, suggestedCalendar, suggestionGaps } = mod
// Before c145 attempt 2 there was no edge check: the stub then accepts any substring, as findQuotePassage does.
const edges = (mod as { quoteAtWordEdges?: (p: string, q: string) => boolean }).quoteAtWordEdges ?? ((p: string, q: string) => p.includes(q))
let checks = 0
const eq = (a: unknown, b: unknown, msg: string) => { assert.deepEqual(a, b, msg); checks++; console.log(`ok  ${msg}`) }
const verifier = (passage: string) => (q: string) => (passage.includes(q) && edges(passage, q) ? { quote: q, document_id: 'doc_1', passage_id: 'psg_1' } : null)
const NONE = { start: null, months: [], start_day: null, start_month: null, start_year: null, era: null }
const ground = (passage: string, raw: Record<string, unknown>, lang?: string | null) => groundCalendarSuggestion({ ...NONE, ...raw }, verifier(passage), lang)

// 1. Quotes cut inside a word or a number.
const LAUNCH = 'On 12 March 2031 the Halcyon left orbit with Mira aboard.'
eq(ground(LAUNCH, { kind: 'gregorian', quotes: ['2 March 2031 the Halcyon left orbit with Mira aboard.'], start: '2031-03-02' }).suggestion, null,
  'T1: "2 March 2031" cut out of "12 March 2031" is no quote, so no Day 1 of 2 March')
eq(ground(LAUNCH, { kind: 'gregorian', quotes: [LAUNCH], start: '2031-03-12' }).suggestion?.kind, 'gregorian', 'the whole sentence grounds 12 March 2031')
const MONTHS = 'The year has four months: Frostmoon of 40 days, Thawmoon of 30 days, Sunmoon of 50 days and Ashmoon.'
eq(ground(MONTHS, { kind: 'custom', quotes: ['moon of 40 days, Thawmoon of 30 days'], months: [{ name: 'moon', days: 40 }] }).suggestion, null,
  'T4: "moon of 40 days" cut out of "Frostmoon of 40 days" is no quote, so no month "moon"')
eq(mod.quoteAtWordEdges?.('Frostmoon of 40 days', 'Frostmoon of 40 days'), true, 'a whole phrase is on word edges')

// 2. Numbers only where they stand.
const KAELA = 'On the 28th of Frostmoon, Year 312 of the Second Moon, Kaela crossed the ice.'
const t2 = ground(KAELA, { kind: 'custom', quotes: [KAELA], months: [{ name: 'Frostmoon', days: 312 }], start_day: 28, start_month: 'Frostmoon', start_year: 28, era: 'of the Second Moon' }).suggestion
eq(t2 && t2.kind === 'custom' ? [t2.months, t2.year, t2.day, t2.era] : t2, [[{ name: 'Frostmoon', days: null }], null, 28, 'of the Second Moon'],
  'T2: no length (312 is the year, with no day word), no year 28 (28 is the day): only the day is read')
eq(suggestionGaps(t2), ['how many days Frostmoon has', 'the year of Day 1'], '…so the panel says the text doesn\'t state the length or the year')
eq(suggestedCalendar(t2), null, '…and shows no preview')
const t3 = ground(KAELA, { kind: 'custom', quotes: [KAELA], months: [{ name: 'Frostmoon', days: null }], start_day: 28, start_month: 'Frostmoon', start_year: -312, era: 'of the Second Moon' }).suggestion
eq(t3 && t3.kind === 'custom' ? t3.year : t3, null, 'T3: year -312 against "Year 312": the sign must match')
const t3b = ground(KAELA, { kind: 'custom', quotes: [KAELA], months: [{ name: 'Frostmoon', days: null }], start_day: 28, start_month: 'Frostmoon', start_year: 312, era: 'of the Second Moon' }).suggestion
eq(t3b && t3b.kind === 'custom' ? [t3b.year, t3b.day] : t3b, [312, 28], 'Year 312 and the 28th of Frostmoon are read')
const BOTH = `${MONTHS} On the 3rd of Frostmoon, Year 312 of the Second Moon, Kaela crossed the ice.`
const full = ground(BOTH, { kind: 'custom', quotes: [MONTHS, 'On the 3rd of Frostmoon, Year 312 of the Second Moon, Kaela crossed the ice.'],
  months: [{ name: 'Frostmoon', days: 40 }, { name: 'Thawmoon', days: 30 }, { name: 'Sunmoon', days: 50 }, { name: 'Ashmoon', days: 45 }, { name: 'Embermoon', days: 30 }],
  start_day: 3, start_month: 'Frostmoon', start_year: 312, era: 'of the Second Moon' }).suggestion
eq(full && full.kind === 'custom' ? [full.months, full.year, full.month, full.day] : full,
  [[{ name: 'Frostmoon', days: 40 }, { name: 'Thawmoon', days: 30 }, { name: 'Sunmoon', days: 50 }, { name: 'Ashmoon', days: null }], 312, 1, 3],
  'lengths next to a day word and the month; Ashmoon\'s isn\'t stated; Embermoon isn\'t in the text')
const WRONG = 'Frostmoon of 40 days and Thawmoon follows.'
const swap = ground(WRONG, { kind: 'custom', quotes: [WRONG], months: [{ name: 'Frostmoon', days: 40 }, { name: 'Thawmoon', days: 40 }] }).suggestion
eq(swap && swap.kind === 'custom' ? swap.months : swap, [{ name: 'Frostmoon', days: 40 }, { name: 'Thawmoon', days: null }], 'another month\'s length in the same sentence isn\'t this month\'s')
const ONE = 'In Year 40 of the Ash, Frostmoon of 40 days began.'
const once = ground(ONE, { kind: 'custom', quotes: [ONE], months: [{ name: 'Frostmoon', days: 40 }], start_year: 40, start_month: 'Frostmoon', start_day: 40, era: 'of the Ash' }).suggestion
eq(once && once.kind === 'custom' ? [once.months[0]!.days, once.year, once.day] : once, [40, 40, null], 'two 40s: one length, one year; no number left for the day')
const SAME = 'It was Year 3 Frostmoon, and snow fell.'
const same = ground(SAME, { kind: 'custom', quotes: [SAME], months: [{ name: 'Frostmoon', days: null }], start_year: 3, start_month: 'Frostmoon', start_day: 3 }).suggestion
eq(same && same.kind === 'custom' ? [same.year, same.day] : same, [3, null], 'one number feeds one field: "Year 3 Frostmoon" gives the year, not also the day')
const TR = 'Frostmoon 40 gün sürer. 312. yılında Frostmoon 3 günü Kaela buzu geçti.'
const tr = ground(TR, { kind: 'custom', quotes: ['Frostmoon 40 gün sürer.', '312. yılında Frostmoon 3 günü Kaela buzu geçti.'], months: [{ name: 'Frostmoon', days: 40 }], start_year: 312, start_month: 'Frostmoon', start_day: 3 }, 'tr').suggestion
eq(tr && tr.kind === 'custom' ? [tr.months[0]!.days, tr.year, tr.day] : tr, [40, 312, 3], 'Turkish: "Frostmoon 40 gün", "312. yılında", "Frostmoon 3"')

// 3. Real dates: English and the project's language only; no word that only looks like a month.
const dates = (t: string, lang?: string | null) => gregorianDatesIn(t, lang)
eq(dates('Sol 12 Mars 2157 was the day the dome failed.'), [], 'an English project doesn\'t read French "Mars"')
eq(dates('Sol 12 mars 2157 was the day the dome failed.', 'fr'), ['2157-03-12'], '…a French project does')
eq(dates('Squad 3 may 2031 hours report to the gate.'), [], '"may" in lower case is no English month')
eq(dates('Hangar 12 Mart 2031 numaralı kapı.'), [], 'an English project doesn\'t read Turkish "Mart"')
eq(dates('12 Mart 2031\'de gemi kalktı.', 'tr'), ['2031-03-12'], '…a Turkish project does')
eq(dates('Order 2031-03-12-77 shipped.'), [], 'an ISO date inside a longer code isn\'t a date')
eq(dates('On 2031-03-12 they left.'), ['2031-03-12'], 'a plain ISO date is')
eq(dates('March 12, 2031 and 15 March 2031').sort(), ['2031-03-12', '2031-03-15'], 'month-first and day-first')
eq(dates('Am 12. März 2031 begann es.', 'de'), ['2031-03-12'], 'German day-first with a dot')
eq(dates('El 12 de marzo de 2031 partieron.', 'es'), ['2031-03-12'], 'Spanish "12 de marzo de 2031"')
console.log(`calendar-suggestion-check: ${checks} checks passed`)
