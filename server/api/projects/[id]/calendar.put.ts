// The project's story calendar (shared/utils/story-calendar.ts): { calendar: { kind: 'days' } | { kind: 'gregorian', start } |
// { kind: 'custom', months, year, month?, day?, era? }, calendar_version?, source? }. Labels only: every story time stays a day
// number, so a change relabels everything and rewrites nothing. Editors and up, like the language: they are the people who type
// and review story times. A person's decision in the web app (requireHuman: never through an agent token).
// calendar_version: the calendar the form showed; another tab or person changed it since → 409 CALENDAR_CHANGED, nothing saved.
// source "suggestion": the person saved the AI's suggestion (calendar-suggest.ts) after Use this calendar; it is no longer offered.
// Any save by a person ends the suggestion (a person has set the calendar). Audited project.calendar_set with the source, when
// the calendar changes or a person sets it for the first time (as the language route does).
// Outside the content guard (/api/projects is an account prefix), so the project is the URL's.
export default defineEventHandler(async (event) => {
  const { user } = await requireUser(event)
  requireHuman(event)
  const project = useDb().prepare('select * from projects where id = ?').get(getRouterParam(event, 'id')!) as unknown as ProjectRow | undefined
  if (!project || !roleIn(project.studio_id, user.id)) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Project not found.' })
  requireStudioRole(project.studio_id, user.id, 'editor')
  const body = await readObject<{ calendar?: unknown, calendar_version?: unknown, source?: unknown }>(event)
  const checked = checkCalendar(body.calendar)
  if ('error' in checked) throw createError({ statusCode: 400, statusMessage: 'BAD_CALENDAR', message: checked.error })
  const calendar = checked.calendar
  const was = readCalendar(project.calendar)
  if (body.calendar_version != null && body.calendar_version !== '' && body.calendar_version !== calendarVersion(was)) {
    throw createError({ statusCode: 409, statusMessage: 'CALENDAR_CHANGED',
      message: `The story calendar changed since this page opened. ${calendarSummary(was)} Nothing was saved. Check the calendar and save again.`,
      data: { calendar: was, calendar_version: calendarVersion(was) } })
  }
  const source = body.source === 'suggestion' && project.calendar_suggest === 'suggested' ? 'suggestion' : 'person'
  const firstByPerson = project.calendar_suggest !== 'person' && project.calendar_suggest !== 'used'
  if (JSON.stringify(calendar) !== JSON.stringify(was) || firstByPerson) {
    tx(() => {
      useDb().prepare('update projects set calendar = ?, calendar_suggest = ?, calendar_suggestion = null where id = ?')
        .run(calendar.kind === 'days' ? null : JSON.stringify(calendar), source === 'suggestion' ? 'used' : 'person', project.id)
      auditAccount(user.id, project.id, 'project.calendar_set', { calendar, was, source })
    })
  }
  return { id: project.id, calendar, calendar_version: calendarVersion(calendar), summary: calendarSummary(calendar) }
})
