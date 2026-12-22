// ?timeline=main|<timeline id>: conflicts whose two facts that timeline sees. Every conflict carries timeline_id: the timeline its
// pair is seen from (server/utils/timelines.ts pairTimeline; null when a later assignment separated them), and precedence: which
// side is published and which one stands (shared/utils/precedence.ts comparePrecedence; between two published Works the earlier
// in reading order). Precedence decides nothing.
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
  const orderMap = conflicts.length ? documentReadingOrder() : new Map<string, number>()
  const medium = access().project.medium
  return conflicts.map((c) => {
    const left = facts.get(c.left_fact_id)!
    const right = facts.get(c.right_fact_id)!
    return {
      ...c,
      rationale: calendarText(c.rationale, cals.forPair(left, right)),
      left, // facts are never deleted
      right,
      timeline_id: view.pairTimeline(left, right),
      precedence: conflictPrecedence(left, right, orderMap, medium),
      between_drafts: conflictBetweenDrafts(left, right),
    }
  }).filter(c => !timeline || (view.visibleFrom(timeline, c.left) && view.visibleFrom(timeline, c.right)))
})
