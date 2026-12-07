// The project's Create entity runs, newest first (c182): ?document=<any version id> narrows to that document. Every member.
export default defineEventHandler((event) => {
  const q = getQuery(event)
  return listEntityRuns(typeof q.document === 'string' && q.document ? q.document : null, Math.min(Number(q.limit) || 50, 200))
})
