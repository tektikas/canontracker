import type { StoryCalendar } from '~~/shared/utils/story-calendar'

type Entry = { cal: StoryCalendar, version?: string }
type Me = ReturnType<typeof useMe>['value']
// The one client-side resolver (the server's is server/utils/calendar.ts): a timeline's calendar is its own when it has one
// (/api/me current.project.timeline_calendars), else the project calendar. The main timeline always uses the project calendar.
function resolve(me: Me, timeline?: string | null): Entry {
  const project = me?.current?.project as { calendar?: StoryCalendar, calendar_version?: string, timeline_calendars?: Record<string, { calendar: StoryCalendar, calendar_version: string }> } | undefined
  const own = timeline ? project?.timeline_calendars?.[timeline] : undefined
  return own ? { cal: own.calendar, version: own.calendar_version } : { cal: project?.calendar ?? DAYS, version: project?.calendar_version }
}

// The story calendar of a timeline of the open project (shared/utils/story-calendar.ts): every story time a person sees or types
// goes through it. Without a timeline: the main timeline's (the project calendar). Stored labels stay "D<day>"; `label` shows them
// as the calendar's dates, `toStory` turns what a person typed into the "D<day>" form the API takes (null when it isn't a story time).
// A fact's times read in its own timeline's calendar: `factLabel(f)` (f.timeline_id is where it lives), `forFact(f)` / `forTimeline(id)`
// for its calendar; `labelOn(id, text)` for a time on a timeline (a branch point is a moment on its parent).
// A write that sends converted times also sends `version` (calendar_version of the calendar it converted with: the target
// timeline's); the server answers 409 CALENDAR_CHANGED when that calendar changed meanwhile (another tab) or the target moved to
// another timeline. `changed(e)` handles that answer: it reloads the calendars (the signed-in state) and returns the message to
// show; the form keeps what the person typed.
export function useStoryCalendar(timeline?: MaybeRefOrGetter<string | null | undefined>) {
  const me = useMe()
  const entry = computed(() => resolve(me.value, toValue(timeline)))
  const cal = computed<StoryCalendar>(() => entry.value.cal)
  const forTimeline = (t?: string | null) => resolve(me.value, t).cal
  const forFact = (f?: { timeline_id?: string | null } | null) => forTimeline(f?.timeline_id)
  return {
    cal,
    version: () => entry.value.version,
    versionFor: (t?: string | null) => resolve(me.value, t).version,
    label: <T extends string | null | undefined>(text: T) => calendarText(text, cal.value),
    toStory: (typed: string) => storyTime(typed, cal.value),
    toStoryOn: (t: string | null | undefined, typed: string) => storyTime(typed, forTimeline(t)),
    example: (clock = true) => calendarExample(cal.value, clock),
    exampleOn: (t?: string | null, clock = true) => calendarExample(forTimeline(t), clock),
    hint: () => calendarTimeHint(cal.value),
    hintOn: (t?: string | null) => calendarTimeHint(forTimeline(t)),
    dayName: (day: number) => formatDay(day, cal.value),
    // How the timeline's axis reads, for its description.
    axisNote: () => (isDays(cal.value) ? 'Day 1 starts at 00:00; earlier days are D0, D-1, …' : `Day 1 is ${formatDay(1, cal.value)}; each day starts at 00:00`),
    forTimeline,
    forFact,
    /** A time on a timeline, in that timeline's calendar. */
    labelOn: <T extends string | null | undefined>(t: string | null | undefined, text: T) => calendarText(text, forTimeline(t)),
    /** A fact's stored time label (or another time of it) in its own timeline's calendar. */
    factLabel: (f: { timeline_id?: string | null, time_label?: string | null }, text?: string | null): string | null => calendarText(text === undefined ? f.time_label ?? null : text, forFact(f)),
    /** Some branch of the open project has a calendar of its own. */
    mixed: computed(() => Object.keys((me.value?.current?.project as { timeline_calendars?: object } | undefined)?.timeline_calendars ?? {}).length > 0),
    async changed(e: unknown): Promise<string | null> {
      const data = (e as { data?: { statusMessage?: string, message?: string } }).data
      if (data?.statusMessage !== 'CALENDAR_CHANGED') return null
      await loadMe().catch(() => {})
      return data.message ?? 'The story calendar changed. Nothing was saved. Check the times and save again.'
    },
  }
}
