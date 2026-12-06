// A timeline's own story calendar: { calendar: { kind: 'days' } | { kind: 'gregorian', start } | { kind: 'custom', … } | null,
// calendar_version? }. null = the timeline uses the project calendar (the default). Labels only: its times stay day numbers on the
// project's one axis, so a change relabels and rewrites nothing. Editorial: editor+, full MCP tokens too (like a rename); audited
// timeline.calendar_set (server/utils/timelines.ts setTimelineCalendar). 409 CALENDAR_CHANGED when the page's calendar is stale.
export default defineEventHandler(async (event) => {
  requireRole('editor')
  const body = await readObject<{ calendar?: unknown, calendar_version?: unknown }>(event)
  return setTimelineCalendar(getRouterParam(event, 'id')!, body)
})
