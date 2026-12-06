// ?timeline=main|<timeline id>: conflicts whose two facts that timeline sees. Every conflict carries timeline_id: the timeline its
// pair is seen from (server/utils/timelines.ts pairTimeline; null when a later assignment separated them).
export default defineEventHandler((event) => {
  const timeline = timelineFilter(getQuery(event).timeline)
  const view = timelineView()
  const conflicts = useDb().prepare(`select c.*, (select name from users where id = c.decided_by) decided_by_name, (select name from api_tokens where id = c.decided_token) decided_via from conflicts c
    where c.project_id = ? order by c.rowid`).all(pid()) as unknown as (ConflictRow & { decided_by_name: string | null, decided_via: string | null })[]
  // Every fact a conflict names, in one listFacts call (one re-check pass), not two per conflict.
  const facts = new Map(listFacts(`id in (select left_fact_id from conflicts where project_id = f.project_id
    union select right_fact_id from conflicts where project_id = f.project_id)`).map(f => [f.id, f]))
  // A rationale the rules wrote names story times as "D<day>": shown in the calendar of the timeline the pair is seen from
  // (server/utils/calendar.ts forPair; stored text unchanged).
  const cals = calendars(pid(), view)
  return conflicts.map(c => ({
    ...c,
    rationale: calendarText(c.rationale, cals.forPair(facts.get(c.left_fact_id)!, facts.get(c.right_fact_id)!)),
    left: facts.get(c.left_fact_id)!, // facts are never deleted
    right: facts.get(c.right_fact_id)!,
    timeline_id: view.pairTimeline(facts.get(c.left_fact_id)!, facts.get(c.right_fact_id)!),
  })).filter(c => !timeline || (view.visibleFrom(timeline, c.left) && view.visibleFrom(timeline, c.right)))
})
