// Self-check for project story calendars (shared/utils/story-calendar.ts): node scripts/story-calendar-check.ts
// Day number ↔ date round-trips exactly for every day in a wide range (negative days included), month boundaries, leap years,
// custom calendars with odd month counts, labels and typed input. Exits non-zero on a failure.
import assert from 'node:assert/strict'
import { calendarText, calendarVersion, checkCalendar, dateToDay, dayToDate, formatDay, formatDayTime, parseCalendarRange, parseCalendarTime, readCalendar, toDayLabel, type StoryCalendar } from '../shared/utils/story-calendar.ts'
import { parseStoryRange, timeLabel } from '../shared/utils/story-time.ts'

let checks = 0
function leap(y: number) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 }
function monthCount(c: StoryCalendar) { return c.kind === 'custom' ? c.months.length : 12 }
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); checks++ }
const eq = (a: unknown, b: unknown, msg: string) => { assert.deepEqual(a, b, msg); checks++ }
const cal = (raw: unknown) => { const c = checkCalendar(raw); assert.ok('calendar' in c, JSON.stringify(c)); return (c as { calendar: StoryCalendar }).calendar }

const days = cal({ kind: 'days' })
const greg = cal({ kind: 'gregorian', start: '2031-03-12' })
const leapStart = cal({ kind: 'gregorian', start: '2000-02-28' })
const ancient = cal({ kind: 'gregorian', start: '0001-01-03' })
const moons = cal({ kind: 'custom', year: 312, era: 'of the Second Moon', months: [
  { name: 'Frostmoon', days: 29 }, { name: 'Thaw', days: 31 }, { name: 'Long Light', days: 40 }, { name: 'Ember', days: 17 }, { name: 'Mayfall', days: 33 }, { name: 'May', days: 1 }, { name: 'Ashen', days: 30 },
] })
const midYear = cal({ kind: 'custom', year: -4, month: 3, day: 12, era: '', months: [{ name: 'Aun', days: 13 }, { name: 'Brel', days: 7 }, { name: 'Cor', days: 19 }] })
const oneMonth = cal({ kind: 'custom', year: 0, months: [{ name: 'Cycle', days: 1000 }] })
const oneDay = cal({ kind: 'custom', year: 1, months: [{ name: 'Turn', days: 1 }] })

// ---- round trip: every day in a wide range, each calendar ----
const RANGE = 120_000
for (const c of [greg, leapStart, ancient, moons, midYear, oneMonth, oneDay]) {
  let prev: { year: number, month: number, day: number } | null = null
  for (let d = -RANGE; d <= RANGE; d++) {
    const date = dayToDate(d, c)!
    assert.equal(dateToDay(date, c), d, `${c.kind} ${JSON.stringify(date)} → ${d}`)
    if (prev) { // consecutive days: the next date in calendar order, never a skip or a repeat
      const next = prev.day + 1 <= monthLen(c, prev) ? { ...prev, day: prev.day + 1 }
        : prev.month < monthCount(c) ? { year: prev.year, month: prev.month + 1, day: 1 } : { year: prev.year + 1, month: 1, day: 1 }
      assert.deepEqual(date, next, `${c.kind} day after ${JSON.stringify(prev)}`)
    }
    prev = date
  }
  checks += 2 * (2 * RANGE + 1)
  // formatted and parsed back, with and without a clock, on a sample of the range
  for (let d = -RANGE; d <= RANGE; d += 97) {
    eq(parseCalendarTime(formatDay(d, c), c), { day: d, clock: null }, `${c.kind} parse(format(${d}))`)
    eq(parseCalendarTime(formatDayTime(d, '07:05', c), c), { day: d, clock: '07:05' }, `${c.kind} parse(format(${d} 07:05))`)
  }
}
function monthLen(c: StoryCalendar, d: { year: number, month: number }) {
  if (c.kind === 'custom') return c.months[d.month - 1]!.days
  return [31, leap(d.year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][d.month - 1]!
}

// ---- gregorian: anchors, leap years, days before D1 ----
eq(formatDay(1, greg), '12 March 2031', 'D1 is the start')
eq(formatDay(0, greg), '11 March 2031', 'D0 the day before')
eq(formatDay(30, greg), '10 April 2031', 'D30')
eq(formatDay(-3650, greg), '13 March 2021', '3651 days back: 2024 and 2028 are leap years')
eq(formatDay(2, leapStart), '29 February 2000', '2000 is a leap year')
eq(formatDay(3, leapStart), '1 March 2000', 'after 29 Feb')
eq(dateToDay({ year: 1900, month: 2, day: 29 }, greg), null, '1900 is not a leap year')
eq(dateToDay({ year: 2031, month: 2, day: 29 }, greg), null, '2031 is not a leap year')
eq(dateToDay({ year: 2032, month: 2, day: 29 }, greg) != null, true, '2032 is')
eq(dateToDay({ year: 2031, month: 4, day: 31 }, greg), null, 'April has 30 days')
eq(formatDay(-4, ancient), '29 December 1 BC', 'years before 1 read BC')
eq(parseCalendarTime('29 December 1 BC', ancient), { day: -4, clock: null }, 'BC parses')
eq(formatDay(1, cal({ kind: 'gregorian', start: '0050-06-01' })), '1 June 50', 'years 0-99 are not 1900-1999')
// typed forms
for (const [text, want] of [
  ['12 March 2031', { day: 1, clock: null }], ['March 12, 2031', { day: 1, clock: null }], ['12 Mar 2031 14:30', { day: 1, clock: '14:30' }],
  ['2031-03-13', { day: 2, clock: null }], ['14:30 on 13 March 2031', { day: 2, clock: '14:30' }], ['the 13th of March 2031, 9:05', { day: 2, clock: '09:05' }],
  ['D5 10:00', { day: 5, clock: '10:00' }], ['D-3650', { day: -3650, clock: null }], ['sept 1 2031', { day: 174, clock: null }],
] as const) eq(parseCalendarTime(text, greg), want, `greg "${text}"`)
for (const bad of ['', 'teatime', '13 March', 'March 2031', '31 April 2031', '13 March 2031 14:30 15:00', '13 Smarch 2031', '13 March 2031 25:00', 'D1 24:00', 'D1 9:60'])
  eq(parseCalendarTime(bad, greg), null, `greg refuses "${bad}"`)

// ---- custom: month boundaries, odd month counts, era, longest month name ----
eq(formatDay(1, moons), '1 Frostmoon, Year 312 of the Second Moon', 'D1')
eq(formatDay(30, moons), '1 Thaw, Year 312 of the Second Moon', 'month boundary')
eq(formatDay(0, moons), '30 Ashen, Year 311 of the Second Moon', 'the day before D1 is the last day of the year before')
eq(formatDay(29 + 31 + 40 + 17 + 33 + 1, moons), '1 May, Year 312 of the Second Moon', 'one-day month “May” after “Mayfall”')
eq(parseCalendarTime('1 May, Year 312', moons), { day: 29 + 31 + 40 + 17 + 33 + 1, clock: null }, '“May” alone')
eq(parseCalendarTime('3 Mayfall, Year 312 of the Second Moon, 08:15', moons), { day: 29 + 31 + 40 + 17 + 3, clock: '08:15' }, '“Mayfall” is not “May”')
eq(parseCalendarTime('3 long light 312', moons), { day: 29 + 31 + 3, clock: null }, 'case and spaces, year without “Year”')
eq(parseCalendarTime('Year 313, 1 Frostmoon', moons), { day: 1 + 181, clock: null }, 'year first when it says Year')
eq(parseCalendarTime('Frostmoon 2, Year 312', moons), { day: 2, clock: null }, 'month first')
for (const bad of ['32 Frostmoon, Year 312', '1 Frostmoon', 'Frostmoon', '1 Smarch, Year 312', '0 Thaw, Year 312', '12 March 2031', '1 Frostmoon, Year 312 of the First Moon'])
  eq(parseCalendarTime(bad, moons), null, `custom refuses "${bad}"`)
eq(formatDay(1, midYear), '12 Cor, Year -4', 'D1 mid-year')
eq(formatDay(9, midYear), '1 Aun, Year -3', 'into the next year (Cor has 19 days)')
eq(formatDay(-31, midYear), '19 Cor, Year -5', 'back across the start of the year')
eq(formatDay(-31 - 39, midYear), '19 Cor, Year -6', 'one 39-day year further back')
eq(formatDay(1001, oneMonth), '1 Cycle, Year 1', 'a single 1000-day month')
eq(formatDay(-1, oneDay), '1 Turn, Year -1', 'one-day years')

// ---- labels: stored D-labels relabelled, day-only kept day-only, days unchanged ----
const label = (from: string, to: string, pr: string | null, c: StoryCalendar) => {
  const r = parseCalendarRange(from, to, c)
  return timeLabel(r.from, r.to, pr, r.day)
}
eq(label('12 March 2031 14:00', '12 March 2031 15:30', 'approximate', greg), '~ D1 14:00 – D1 15:30', 'typed dates store as D-labels')
eq(label('13 March 2031', '', 'exact', greg), 'D2', 'a date without a clock is day-only')
eq(label('2 Thaw, Year 312', '', null, moons), 'D31', 'custom day-only')
eq(calendarText('~ D1 14:00 – D1 15:30', greg), '~ 12 March 2031 14:00 – 15:30', 'a range within one day says the date once')
eq(calendarText('D1 22:00 – D2 06:00', greg), '12 March 2031 22:00 – 13 March 2031 06:00', 'a range over two days says both')
eq(calendarText('D1 21:30 – D1 22:30', moons), '1 Frostmoon, Year 312 of the Second Moon, 21:30 – 22:30', 'custom: once')
eq(calendarText('D1 21:30 – D11 22:30', greg), '12 March 2031 21:30 – 22 March 2031 22:30', 'D1 is not D11')
eq(calendarText('D1 – D1 08:00', greg), '12 March 2031 – 12 March 2031 08:00', 'a day-only edge is not collapsed')
eq(calendarText('until D4', greg), 'until 15 March 2031', 'until')
eq(calendarText('D2 09:00', moons), '2 Frostmoon, Year 312 of the Second Moon, 09:00', 'custom clock after a comma')
eq(calendarText('Odo is placed at Saltgate (D3 14:00) and Bell Gate (~ D3 14:30); both times are exact.', greg),
  'Odo is placed at Saltgate (14 March 2031 14:00) and Bell Gate (~ 14 March 2031 14:30); both times are exact.', 'a rationale')
eq(calendarText('D3 14:00', days), 'D3 14:00', 'days: unchanged')
eq(calendarText('MD3 or D3x', greg), 'MD3 or D3x', 'only whole tokens')
for (const c of [greg, moons, midYear]) for (const l of ['D-3650 08:00 – D-3649', '~ D5', 'until D3 08:00', 'D12 09:00', 'D4 – D6 10:00']) {
  // a relabelled label reads back to the same story time
  const shown = calendarText(l, c).replace(/^~\s*/, '')
  const [a = '', b = ''] = shown.startsWith('until ') ? ['', shown.slice(6)] : shown.split(' – ')
  const raw = l.replace(/^~\s*/, '')
  const [ra = '', rb = ''] = raw.startsWith('until ') ? ['', raw.slice(6)] : raw.split(' – ')
  eq(parseCalendarRange(a, b, c), parseStoryRange(ra, rb), `${c.kind} "${l}" reads back`)
}
// days calendar: typed input is passed through untouched (story-time.ts decides, as before)
eq(toDayLabel('d3', days), 'd3', 'days: no new spellings')
eq(toDayLabel('13 March 2031', days), '13 March 2031', 'days: a date is not a story time')
eq(parseCalendarRange('noon', '', greg).bad, true, 'unreadable input stays refused')
eq(toDayLabel('d3 9:05', greg), 'D3 09:05', 'D-labels in any calendar')

// ---- validation ----
for (const bad of [{ kind: 'gregorian', start: '2031-02-30' }, { kind: 'gregorian', start: '31-03-12' }, { kind: 'custom', year: 1, months: [] },
  { kind: 'custom', year: 1, months: [{ name: 'A1', days: 3 }] }, { kind: 'custom', year: 1, months: [{ name: 'Ash', days: 3 }, { name: 'ash', days: 4 }] },
  { kind: 'custom', year: 1.5, months: [{ name: 'Ash', days: 3 }] }, { kind: 'custom', year: 1, months: [{ name: 'Ash', days: 0 }] },
  { kind: 'custom', year: 1, month: 1, day: 4, months: [{ name: 'Ash', days: 3 }] }, { kind: 'custom', year: 1, era: 'Age 2', months: [{ name: 'Ash', days: 3 }] },
  { kind: 'lunar' }, null]) ok('error' in checkCalendar(bad), `refused ${JSON.stringify(bad)}`)
eq(readCalendar(null), { kind: 'days' }, 'null column = days')
eq(readCalendar('{"kind":"gregorian","start":"2031-03-12"}'), greg, 'stored JSON')
eq(readCalendar('not json'), { kind: 'days' }, 'unreadable = days')

// The calendar fingerprint (calendar_version): the same setting gives the same one whatever its key order or spacing; every
// calendar here gives a different one; a stored null (days) and {kind: 'days'} agree.
const all = [days, greg, leapStart, ancient, moons, midYear, oneMonth, oneDay]
eq(new Set(all.map(c => calendarVersion(c))).size, all.length, 'calendar_version: one per calendar')
ok(all.every(c => /^cal_[0-9a-f]{14}$/.test(calendarVersion(c))), 'calendar_version shape')
eq(calendarVersion(readCalendar(null)), calendarVersion(days), 'calendar_version: stored null is story days')
eq(calendarVersion(cal({ months: [{ days: 29, name: ' Frostmoon ' }, { name: 'Thaw', days: 30 }], era: 'x', year: 1, kind: 'custom' })),
  calendarVersion(cal({ kind: 'custom', year: 1, month: 1, day: 1, era: ' x', months: [{ name: 'Frostmoon', days: 29 }, { name: 'Thaw', days: 30 }] })), 'calendar_version ignores key order and spacing')
eq(calendarVersion(readCalendar(JSON.stringify(moons))), calendarVersion(moons), 'calendar_version of the stored JSON')
ok(calendarVersion(cal({ kind: 'gregorian', start: '2040-03-12' })) !== calendarVersion(greg), 'calendar_version: another Day 1 is another calendar')
console.log(`story-calendar-check: ${checks} checks passed`)
