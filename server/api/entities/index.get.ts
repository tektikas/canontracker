// Every wiki page in the project, with how many canon facts and pending candidates are on it (entityFactCounts: the rule the page
// itself lists them by) and the first canon statement (shown when the page has no summary). Also files pages for new names in
// accepted canon.
export default defineEventHandler(() => {
  syncEntities()
  const entities = listEntities()
  const counts = entityFactCounts(entities)
  return entities.map((e) => {
    const c = counts.get(e.id)
    return {
      id: e.id, name: e.name, analysis_name: analysisName(e), kind: e.kind, summary: e.summary, aliases: aliasesOf(e), portrait: portraitUrl(e), origin: e.origin, updated_at: e.updated_at,
      // Every name that links here (title, aliases, analysis name, merged names), for read-time mention links.
      names: namesOf(e), facts: c?.canon ?? 0, pending: c?.pending ?? 0, first_fact: c?.first ?? null,
    }
  })
})
