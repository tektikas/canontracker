// A project's story calendar: how story days read and are typed. Storage never changes: story time stays day numbers
// ("D<day> HH:MM" / "D<day>", minutes since Day 1 00:00, shared/utils/story-time.ts), and every rule, the timeline and impact
// work on those. The calendar only relabels them for people (and the AI), and turns a typed date back into a day number.
//   days       today's behaviour: D1, D2, D-3650 (the default; samples stay on it)
//   gregorian  real dates: D1 = `start` (YYYY-MM-DD); days before D1 count back. Proleptic, UTC date maths, no time zones.
//   custom     the world's own months (name + day count), D1 = day `day` of month `month` in year `year`, an optional era
//              label after the year ("Year 312 of the Second Moon"). No leap years and no weekdays.
// This is the one formatter/parser pair: every place that shows or reads a story time goes through it.
import { parseStoryRange } from './story-time.ts'

export interface CalendarMonth { name: string, days: number }
export type StoryCalendar =
  | { kind: 'days' }
  | { kind: 'gregorian', start: string }
  | { kind: 'custom', months: CalendarMonth[], year: number, month: number, day: number, era: string }
export const CALENDAR_KINDS = { days: 'Story days', gregorian: 'Real dates', custom: 'Your world’s calendar' } as const
export const DAYS: StoryCalendar = { kind: 'days' }

const DAY_MS = 86_400_000
export const GREGORIAN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const CALENDAR_LIMITS = { months: 60, monthDays: 1000, name: 30, era: 40, year: 1_000_000 }

// ---- validation ---------------------------------------------------------------------------------------------------------

const NAME_RE = /^[\p{L}][\p{L}'’ .-]*$/u
const squash = (s: string) => s.trim().replace(/\s+/g, ' ')
const key = (s: string) => squash(s).toLowerCase()

// A calendar as a person or an agent sent it → the stored form, or a message saying what is wrong.
export function checkCalendar(raw: unknown): { calendar: StoryCalendar } | { error: string } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (r.kind === 'days') return { calendar: DAYS }
  if (r.kind === 'gregorian') {
    const start = typeof r.start === 'string' ? r.start.trim() : ''
    const m = start.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!m || !validDate(+m[1]!, +m[2]!, +m[3]!) || +m[1]! < 1) return { error: 'Pick the date of Day 1, like 2031-03-12.' }
    return { calendar: { kind: 'gregorian', start } }
  }
  if (r.kind === 'custom') {
    const list = Array.isArray(r.months) ? r.months : []
    if (!list.length || list.length > CALENDAR_LIMITS.months) return { error: `A calendar has 1 to ${CALENDAR_LIMITS.months} months.` }
    const months: CalendarMonth[] = []
    for (const [i, x] of list.entries()) {
      const name = squash(typeof x?.name === 'string' ? x.name : '')
      const days = Number(x?.days)
      if (!name || name.length > CALENDAR_LIMITS.name || !NAME_RE.test(name)) return { error: `Month ${i + 1}: a name of letters, up to ${CALENDAR_LIMITS.name} characters (no digits).` }
      if (['year', 'day', 'of', 'the'].includes(name.toLowerCase())) return { error: `Month ${i + 1}: “${name}” can’t be a month name.` }
      if (months.some(m => key(m.name) === key(name))) return { error: `Two months are called “${name}”.` }
      if (!Number.isInteger(days) || days < 1 || days > CALENDAR_LIMITS.monthDays) return { error: `${name}: 1 to ${CALENDAR_LIMITS.monthDays} days.` }
      months.push({ name, days })
    }
    const year = Number(r.year)
    if (!Number.isInteger(year) || Math.abs(year) > CALENDAR_LIMITS.year) return { error: 'The year of Day 1 is a whole number, like 312.' }
    const month = r.month == null ? 1 : Number(r.month)
    const day = r.day == null ? 1 : Number(r.day)
    if (!Number.isInteger(month) || month < 1 || month > months.length) return { error: 'Pick the month of Day 1.' }
    if (!Number.isInteger(day) || day < 1 || day > months[month - 1]!.days) return { error: `${months[month - 1]!.name} has ${months[month - 1]!.days} days.` }
    const era = squash(typeof r.era === 'string' ? r.era : '')
    if (era.length > CALENDAR_LIMITS.era || /[\d:,–—]/.test(era)) return { error: `The era label has no digits, commas or colons, up to ${CALENDAR_LIMITS.era} characters.` }
    return { calendar: { kind: 'custom', months, year, month, day, era } }
  }
  return { error: 'Pick story days, real dates or your world’s calendar.' }
}

// The stored column (JSON, null = days) → a calendar. Anything that no longer validates reads as days.
export function readCalendar(stored: unknown): StoryCalendar {
  if (stored == null || stored === '') return DAYS
  let raw: unknown = stored
  if (typeof stored === 'string') { try { raw = JSON.parse(stored) } catch { return DAYS } }
  const c = checkCalendar(raw)
  return 'calendar' in c ? c.calendar : DAYS
}
export const isDays = (cal?: StoryCalendar | null) => !cal || cal.kind === 'days'

// A fingerprint of a calendar setting ("cal_" + 14 hex digits of a 53-bit hash of its stored form). Returned wherever the
// calendar is read; a write carrying a time the client converted to "D<day>" sends the one it converted with, and the server
// refuses a mismatch (409 CALENDAR_CHANGED): a calendar changed in another tab never silently retimes an open form.
export function calendarVersion(cal: StoryCalendar = DAYS) {
  const c = readCalendar(cal) // the stored form, whatever key order it arrived in
  const s = JSON.stringify(c.kind === 'gregorian' ? { kind: c.kind, start: c.start }
    : c.kind === 'custom' ? { kind: c.kind, months: c.months.map(m => ({ name: m.name, days: m.days })), year: c.year, month: c.month, day: c.day, era: c.era }
      : { kind: 'days' })
  let h1 = 0xDEADBEEF, h2 = 0x41C6CE57
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `cal_${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')}`
}

// ---- day number ↔ date ----------------------------------------------------------------------------------------------------

const mod = (a: number, n: number) => ((a % n) + n) % n
function utc(y: number, m: number, d: number) {
  const t = new Date(0)
  t.setUTCFullYear(y, m - 1, d) // setUTCFullYear, not Date.UTC: Date.UTC reads years 0-99 as 1900-1999
  return t.getTime()
}
function validDate(y: number, m: number, d: number) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const t = new Date(utc(y, m, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}
const yearLength = (c: Extract<StoryCalendar, { kind: 'custom' }>) => c.months.reduce((n, m) => n + m.days, 0)
const before = (c: Extract<StoryCalendar, { kind: 'custom' }>, month: number) => c.months.slice(0, month - 1).reduce((n, m) => n + m.days, 0)

export interface CalendarDate { year: number, month: number, day: number }
// Story day (1 = D1, 0 = the day before) → year / month (1-based) / day. Null for the days calendar.
export function dayToDate(day: number, cal: StoryCalendar): CalendarDate | null {
  if (cal.kind === 'gregorian') {
    const [y, m, d] = cal.start.split('-').map(Number) as [number, number, number]
    const t = new Date(utc(y, m, d) + (day - 1) * DAY_MS)
    return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() }
  }
  if (cal.kind === 'custom') {
    const len = yearLength(cal)
    const abs = before(cal, cal.month) + cal.day - 1 + (day - 1) // days since the first day of cal.year
    const year = cal.year + Math.floor(abs / len)
    let rest = mod(abs, len)
    let month = 1
    for (const m of cal.months) {
      if (rest < m.days) break
      rest -= m.days
      month++
    }
    return { year, month, day: rest + 1 }
  }
  return null
}
// year / month / day → story day; null when the date doesn't exist in the calendar.
export function dateToDay(date: CalendarDate, cal: StoryCalendar): number | null {
  const { year, month, day } = date
  if (![year, month, day].every(Number.isInteger)) return null
  if (cal.kind === 'gregorian') {
    if (!validDate(year, month, day)) return null
    const [y, m, d] = cal.start.split('-').map(Number) as [number, number, number]
    return Math.round((utc(year, month, day) - utc(y, m, d)) / DAY_MS) + 1
  }
  if (cal.kind === 'custom') {
    if (month < 1 || month > cal.months.length || day < 1 || day > cal.months[month - 1]!.days) return null
    const abs = (year - cal.year) * yearLength(cal) + before(cal, month) + day - 1
    return abs - (before(cal, cal.month) + cal.day - 1) + 1
  }
  return null
}

// ---- formatting -----------------------------------------------------------------------------------------------------------

const yearText = (y: number) => (y >= 1 ? String(y) : `${1 - y} BC`)
// One story day as the calendar writes it: "D3", "12 March 2031", "14 Frostmoon, Year 312 of the Second Moon".
export function formatDay(day: number, cal: StoryCalendar = DAYS) {
  const d = dayToDate(day, cal)
  if (!d) return `D${day}`
  if (cal.kind === 'gregorian') return `${d.day} ${GREGORIAN_MONTHS[d.month - 1]} ${yearText(d.year)}`
  const c = cal as Extract<StoryCalendar, { kind: 'custom' }>
  return `${d.day} ${c.months[d.month - 1]!.name}, Year ${d.year}${c.era ? ` ${c.era}` : ''}`
}
const clockSep = (cal: StoryCalendar) => (cal.kind === 'custom' ? ', ' : ' ')
// A story day with an optional "HH:MM" clock in the calendar's words.
export const formatDayTime = (day: number, clock: string | null, cal: StoryCalendar = DAYS) =>
  isDays(cal) ? (clock ? `D${day} ${clock}` : `D${day}`) : `${formatDay(day, cal)}${clock ? `${clockSep(cal)}${clock}` : ''}`

// Every "D<day>" / "D<day> HH:MM" in a stored label or a sentence the app wrote (a time label "~ D3 14:00 – D3 16:00",
// "until D4", a conflict rationale) rewritten in the calendar. Days: unchanged. Never use it on a person's or the AI's own
// prose (a statement may say "D1" and mean something else).
const TOKEN = /(?<![\p{L}\p{N}_-])D(-?\d{1,7})(?: ([01]\d|2[0-3]):([0-5]\d))?(?![\p{L}\p{N}_:])/gu
// A range within one day says the date once: "D3 21:30 – D3 22:30" → "14 March 2031 21:30 – 22:30".
const SAME_DAY = /(?<![\p{L}\p{N}_-])D(-?\d{1,7}) ([01]\d|2[0-3]):([0-5]\d) – D\1 ([01]\d|2[0-3]):([0-5]\d)(?![\p{L}\p{N}_:])/gu
export function calendarText<T extends string | null | undefined>(text: T, cal?: StoryCalendar | null): T {
  if (!text || isDays(cal)) return text
  return text.replace(SAME_DAY, (_, day: string, h1: string, m1: string, h2: string, m2: string) => `${formatDayTime(Number(day), `${h1}:${m1}`, cal!)} – ${h2}:${m2}`).replace(TOKEN, (_, day: string, h?: string, m?: string) => formatDayTime(Number(day), h ? `${h}:${m}` : null, cal!)) as T
}
// The stored time label of a fact, as people read it.
export const calendarLabel = calendarText

// ---- parsing --------------------------------------------------------------------------------------------------------------

const D_LABEL = /^D(-?\d+)(?:\s+(\d{1,2}):(\d{2}))?$/i
const CLOCK = /(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g
const pad = (h: string) => h.padStart(2, '0')
const MONTH_WORDS: [string, number][] = GREGORIAN_MONTHS.flatMap((m, i) => [[m.toLowerCase(), i + 1], [m.slice(0, 3).toLowerCase(), i + 1]] as [string, number][])
  .concat([['sept', 9]])
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// A typed story time ("12 March 2031 14:30", "14:30, 3 Frostmoon, Year 312", "D3 14:30") → its day and clock, or null.
// D-labels are always understood, whatever the calendar, so agents and older clients keep working.
export function parseCalendarTime(input: string | null | undefined, cal: StoryCalendar = DAYS): { day: number, clock: string | null } | null {
  const text = squash(input ?? '')
  if (!text) return null
  const d = text.match(D_LABEL)
  if (d) {
    if (d[2] != null && (Number(d[2]) > 23 || Number(d[3]) > 59)) return null
    return { day: Number(d[1]), clock: d[2] != null ? `${pad(d[2])}:${d[3]}` : null }
  }
  if (isDays(cal)) return null
  const clocks = [...text.matchAll(CLOCK)]
  if (clocks.length > 1) return null
  const clock = clocks[0] ? `${pad(clocks[0][1]!)}:${clocks[0][2]}` : null
  let rest = clocks[0] ? text.slice(0, clocks[0].index) + ' ' + text.slice(clocks[0].index! + clocks[0][0].length) : text
  rest = rest.replace(/\b(?:at|on)\b/gi, ' ')
  const date = cal.kind === 'gregorian' ? parseGregorian(rest) : parseCustom(rest, cal as Extract<StoryCalendar, { kind: 'custom' }>)
  if (!date) return null
  const day = dateToDay(date, cal)
  return day == null || Math.abs(day) > 1e6 ? null : { day, clock }
}

function parseGregorian(text: string): CalendarDate | null {
  const iso = text.trim().replace(/[,\s]+$/, '').match(/^(-?\d{1,6})-(\d{1,2})-(\d{1,2})$/)
  if (iso) return { year: +iso[1]!, month: +iso[2]!, day: +iso[3]! }
  let bc = false
  const words = text.toLowerCase().replace(/,/g, ' ').split(/\s+/).filter(Boolean).filter((w) => {
    if (w === 'bc' || w === 'bce' || w === 'b.c.') { bc = true; return false }
    return !['ad', 'ce', 'a.d.', 'the', 'of'].includes(w)
  })
  let month = 0
  const nums: number[] = []
  for (const w of words) {
    const n = w.match(/^(\d+)(?:st|nd|rd|th)?$/)
    if (n) { nums.push(Number(n[1])); continue }
    const m = MONTH_WORDS.find(([name]) => name === w.replace(/\.$/, ''))
    if (!m || month) return null
    month = m[1]
  }
  if (!month || nums.length !== 2) return null
  const [day, year] = nums as [number, number]
  return { year: bc ? 1 - year : year, month, day }
}

function parseCustom(text: string, cal: Extract<StoryCalendar, { kind: 'custom' }>): CalendarDate | null {
  let s = ` ${text.toLowerCase().replace(/,/g, ' ')} `
  if (cal.era) s = s.replace(new RegExp(`\\s${escape(key(cal.era))}(?=\\s)`, 'g'), ' ')
  // The month: the longest name that appears as whole words ("Mayfall" before "May").
  const found = cal.months.map((m, i) => ({ i, at: s.search(new RegExp(`\\s${escape(key(m.name))}(?=\\s)`)), len: m.name.length }))
    .filter(m => m.at >= 0).sort((a, b) => b.len - a.len)[0]
  if (!found) return null
  s = s.slice(0, found.at) + ' ' + s.slice(found.at + 1 + key(cal.months[found.i]!.name).length)
  let year: number | undefined
  s = s.replace(/\byear\s+(-?\d+)\b/, (_, y: string) => { year = Number(y); return ' ' })
  const words = s.split(/\s+/).filter(Boolean).filter(w => !['the', 'of'].includes(w))
  const nums: number[] = []
  for (const w of words) {
    const n = w.match(/^(-?\d+)(?:st|nd|rd|th)?$/)
    if (!n) return null
    nums.push(Number(n[1]))
  }
  if (year != null ? nums.length !== 1 : nums.length !== 2) return null
  return { year: year ?? nums[1]!, month: found.i + 1, day: nums[0]! }
}

// A typed time → the "D<day>" / "D<day> HH:MM" form story-time.ts parses. Empty stays empty; text that isn't a time comes back
// unchanged, so parseStoryRange refuses it exactly as it refuses an unreadable D-label.
export function toDayLabel(input: string | null | undefined, cal: StoryCalendar = DAYS): string {
  const text = (input ?? '').trim()
  if (!text || isDays(cal)) return text // days: exactly as before (story-time.ts reads it)
  const t = parseCalendarTime(text, cal)
  return t ? (t.clock ? `D${t.day} ${t.clock}` : `D${t.day}`) : text
}
// parseStoryRange for typed From / Until in the project's calendar.
export const parseCalendarRange = (from: string | null | undefined, to: string | null | undefined, cal: StoryCalendar = DAYS) =>
  parseStoryRange(toDayLabel(from, cal), toDayLabel(to, cal))

// ---- words for people, prompts and agents ---------------------------------------------------------------------------------

// An example time (D2 14:30) in the calendar, for placeholders and hints.
export const calendarExample = (cal: StoryCalendar = DAYS, clock = true) => formatDayTime(2, clock ? '14:30' : null, cal)
export const calendarTimeHint = (cal: StoryCalendar = DAYS) => isDays(cal)
  ? 'Use a day, like D3, or a day and time, like D2 14:30.'
  : `Use a date, like ${calendarExample(cal, false)}, or a date and time, like ${calendarExample(cal)}.`
// One line saying what the calendar is: settings, MCP, prompts.
export function calendarSummary(cal: StoryCalendar = DAYS) {
  if (cal.kind === 'gregorian') return `Real dates: D1 is ${formatDay(1, cal)}.`
  if (cal.kind === 'custom') return `The world’s own calendar (${cal.months.length} month${cal.months.length === 1 ? '' : 's'}: ${cal.months.map(m => `${m.name} ${m.days}`).join(', ')}; ${yearLength(cal)} days a year): D1 is ${formatDay(1, cal)}.`
  return 'Story days: D1, D2 …; days before the story are D0, D-1 ….'
}
// The line under a timeline (the app's axis, the share page, the Markdown and EPUB bible).
export const calendarTimelineNote = (cal: StoryCalendar = DAYS) => isDays(cal)
  ? 'Day 1 starts at 00:00; earlier days are D0, D-1 and so on.'
  : `The story starts on ${formatDay(1, cal)}; each day starts at 00:00.`
// For the extraction prompt (the user message, so a site admin's prompt override still gets it).
export function calendarPrompt(cal: StoryCalendar = DAYS) {
  if (isDays(cal)) return ''
  return `Story calendar: ${calendarSummary(cal)} When the text gives a date in this calendar, time.from / time.to may be that date as the text states it in calendar terms, with the clock time after it ("${calendarExample(cal)}", or "${calendarExample(cal, false)}" for the whole day), or the story day as "D<day>" / "D<day> HH:MM". Never guess a date the text doesn't give.`
}
// The refusal for a story time that doesn't read (routes answer it with 400 BAD_TIME).
export const badTimeMessage = (cal: StoryCalendar = DAYS) => isDays(cal)
  ? 'Story time must be like D2 14:30, or a whole day like D-3650.'
  : `Story time must be a date like ${calendarExample(cal)}, or a whole day like ${calendarExample(cal, false)} (D2 14:30 works too).`
