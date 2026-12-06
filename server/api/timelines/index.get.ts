// The project's timelines (server/utils/timelines.ts): main first, then branches with their branch point and what is on each.
export default defineEventHandler(() => ({ timelines: timelinesSummary() }))
