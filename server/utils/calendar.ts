import type { StoryCalendar } from '../../shared/utils/story-calendar'

// The story calendar of a project (shared/utils/story-calendar.ts): the current one (pid()) unless an id is given. Read fresh
// from the row, so a calendar changed a moment ago relabels the next answer. Project level only (Project settings, /api/me,
// ct_project get): every story time a person or an agent reads or types goes through the resolver below instead.
export function projectCalendar(projectId?: string): StoryCalendar {
  const row = useDb().prepare('select calendar from projects where id = ?').get(projectId ?? pid()) as { calendar: string | null } | undefined
  return readCalendar(row?.calendar)
}

// ---- the one resolver: which calendar a story time is shown and typed in -----------------------------------------------
// A timeline may have a calendar of its own (timelines.calendar, JSON; null = the project calendar, the default and every
// timeline made before). The main timeline always uses the project calendar. Storage never changes: every time stays a day
// number on one axis per project, so rules, branch points, visibility and impact never see a calendar.
//   a fact's time       the calendar of the fact's effective timeline (its override ?? its document's ?? main: timelineView().of)
//   a timeline's time   that timeline's calendar (a branch point is a moment on the parent: the parent's calendar)
//   a conflict          the calendar of the timeline it lives on (pairTimeline: the deeper side, where both facts are seen)
//   a document's text   its timeline's calendar (extraction, Add fact, MCP proposals)
// Every formatter and parser path goes through calendars() / calendarFor() / calendarForFact(); none reads projects.calendar.

export interface Calendars {
  project: StoryCalendar
  /** Some branch has a calendar of its own (it may still equal the project's). */
  mixed: boolean
  /** The branches with a calendar of their own, in creation order. */
  owned: [string, StoryCalendar][]
  /** A timeline's calendar: its own, else the project's (main, null, an unknown id). */
  of: (timeline?: string | null) => StoryCalendar
  /** What a timeline stores: its own calendar, or null when it follows the project calendar (main always null). */
  own: (timeline?: string | null) => StoryCalendar | null
  /** The fingerprint a form sends with times typed for that timeline (409 CALENDAR_CHANGED when stale). */
  version: (timeline?: string | null) => string
  /** The effective timeline of a fact (timelineView().of), main when the project has no branches. */
  timelineOf: (f: Located) => string
  forFact: (f: Located) => StoryCalendar
  /** A pair of facts (a conflict, a rule hit): the calendar of the timeline both are seen from. */
  forPair: (a: Located, b: Located) => StoryCalendar
  forDocument: (documentId: string | null | undefined) => StoryCalendar
  /** The timeline a document is on (main when none or unknown). */
  documentTimeline: (documentId: string | null | undefined) => string
}

/** The project's calendars, read once: use one per request or loop. `view` reuses a timelineView already read. */
export function calendars(projectId: string = pid(), view?: TimelineView): Calendars {
  const db = useDb()
  const project = projectCalendar(projectId)
  const rows = db.prepare('select id, calendar from timelines where project_id = ? order by rowid').all(projectId) as { id: string, calendar: string | null }[]
  const owned = new Map<string, StoryCalendar>(rows.filter(r => r.calendar != null && r.calendar !== '').map(r => [r.id, readCalendar(r.calendar)]))
  const known = new Set(rows.map(r => r.id))
  const of = (t?: string | null) => (t && owned.get(t)) || project
  let v: TimelineView | undefined = view
  const lazyView = () => (v ??= timelineView(projectId))
  const timelineOf = (f: Located) => (rows.length ? lazyView().of(f) : MAIN)
  // Without a calendar on any branch, every time reads in the project calendar: no fact lookup at all.
  const forFact = (f: Located) => (owned.size ? of(timelineOf(f)) : project)
  const docTimeline = db.prepare('select timeline_id from documents where id = ? and project_id = ?')
  const documentTimeline = (id: string | null | undefined) => {
    const t = id ? (docTimeline.get(id, projectId) as { timeline_id: string | null } | undefined)?.timeline_id : null
    return t && known.has(t) ? t : MAIN
  }
  return {
    project, mixed: owned.size > 0, owned: [...owned], of,
    own: t => (t && owned.get(t)) || null,
    version: t => calendarVersion(of(t)),
    timelineOf, forFact,
    forPair: (a, b) => (owned.size ? of(lazyView().pairTimeline(a, b) ?? timelineOf(a)) : project),
    forDocument: id => (owned.size ? of(documentTimeline(id)) : project),
    documentTimeline,
  }
}
/** One timeline's calendar (main / null = the project calendar). */
export const calendarFor = (timeline?: string | null, projectId?: string) => calendars(projectId).of(timeline)
/** The calendar a fact's time reads in: its effective timeline's. For a list, call calendars() once and use forFact. */
export const calendarForFact = (f: Located, projectId?: string) => calendars(projectId).forFact(f)

// A stored time label for agents (MCP): `time` stays the stored "D<day>" label, exactly as before calendars, so agents and older
// clients keep working; `time_text` is the same time in its timeline's calendar (equal to `time` in story days). The caller picks
// the calendar through the resolver (calendars().forFact for a fact).
export const timeFields = (label: string | null, cal: StoryCalendar) => ({ time: label, time_text: calendarText(label, cal) })
// A rule's rationale names stored times ("D3 14:00"): `rationale` stays the stored text, `rationale_text` reads in the calendar
// of the timeline the pair is seen from (calendars().forPair).
export const rationaleFields = (rationale: string, cal: StoryCalendar) => ({ rationale, rationale_text: calendarText(rationale, cal) })

// A write carrying a story time the client converted to "D<day>" with the calendar it had (Add fact, Edit & accept, research
// promote, a branch point) sends that calendar's fingerprint (`calendar_version`, calendarVersion of the target timeline's
// calendar). If that calendar changed since (another tab, another person), the write is refused 409 CALENDAR_CHANGED before
// anything changes, with the current calendar, so the form reloads it and keeps what the person typed. `timeline`: the timeline
// the form typed for (`sent`, optional) and the one the target is on now; a fact or document moved to another timeline since is
// refused the same way. No fingerprint (REST clients, MCP): times are read with the current calendar.
// Call it before any write; `hasTime` = the body carries a non-empty time.
export function requireCalendarVersion(sent: unknown, hasTime: boolean, cal: StoryCalendar, timeline?: { sent: unknown, current: string, name: string }) {
  if (!hasTime) return cal
  const data = { calendar: cal, calendar_version: calendarVersion(cal), ...(timeline && { timeline_id: timeline.current }) }
  if (timeline && typeof timeline.sent === 'string' && timeline.sent !== '' && timeline.sent !== timeline.current) {
    throw createError({ statusCode: 409, statusMessage: 'CALENDAR_CHANGED',
      message: `This moved to ${timeline.name} since this form opened, so its times read in that timeline's calendar. ${calendarSummary(cal)} Nothing was saved. Your times are kept as you typed them: check them and save again.`,
      data })
  }
  if (sent === undefined || sent === null || sent === '') return cal
  if (sent !== data.calendar_version) {
    throw createError({ statusCode: 409, statusMessage: 'CALENDAR_CHANGED',
      message: `The story calendar changed since this form opened. ${calendarSummary(cal)} Nothing was saved. Your times are kept as you typed them: check them and save again.`,
      data })
  }
  return cal
}
