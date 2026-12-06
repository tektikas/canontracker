// Detail keys that hold a stored story time label (candidate.corrected_and_accepted before/after.time, fact rows' time_label,
// timeline.created branch_point).
const TIME_KEYS = new Set(['time', 'time_label', 'time_from', 'time_to', 'branch_point'])

export default defineEventHandler(async (event) => {
  const format = getQuery(event).format === 'md' ? 'md' : 'json'
  const rows = listAudit('asc', await isSiteAdmin(event))
  audit('export.created', 'audit', 'audit_events', { format, events: rows.length })
  const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '')
  setHeader(event, 'content-disposition', `attachment; filename="canontracker-audit-${stamp}.${format}"`)
  const { project, studio } = access()
  if (format === 'json') return { exported_at: now(), studio: studio.name, project: project.name, model: modelInfo(), events: rows }
  setHeader(event, 'content-type', 'text/markdown; charset=utf-8')
  // The Markdown is for people: stored story times in the details ("D<day>") read in the calendar of the row's timeline
  // (calendar_timeline_id: a fact's own timeline, a branch point's parent; listAudit). The JSON keeps them raw.
  const cals = calendars()
  const detail = (d: unknown, t: string) => JSON.stringify(d, (k, v) => (TIME_KEYS.has(k) && typeof v === 'string' ? calendarText(v, cals.of(t)) : v))
  return [`# CanonTracker audit log`, ``, `${studio.name} · ${project.name} · exported ${now()} · ${modelInfo().label}`, ``,
    `| Time | Event | Target | Actor | Detail |`, `|---|---|---|---|---|`,
    ...rows.map(r => `| ${r.created_at} | ${r.event_type} | ${r.target_type}:${r.target_id}${r.target_removed ? ' (removed by reset)' : ''} | ${r.actor_name} | ${detail(r.detail, r.calendar_timeline_id).replaceAll('|', '\\|')} |`)].join('\n')
})
