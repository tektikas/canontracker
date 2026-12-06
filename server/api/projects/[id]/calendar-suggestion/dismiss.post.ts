// Ignore the AI's calendar suggestion (server/utils/calendar-suggest.ts): it is gone and never offered again for this project;
// the calendar stays as it is. Editors and up, a person in the web app (requireHuman), like the calendar setting itself.
// Audited project.calendar_suggestion_dismissed with the suggestion. Nothing offered (already used, ignored or never made) = 409.
export default defineEventHandler(async (event) => {
  const { user } = await requireUser(event)
  requireHuman(event)
  const project = useDb().prepare('select * from projects where id = ?').get(getRouterParam(event, 'id')!) as unknown as ProjectRow | undefined
  if (!project || !roleIn(project.studio_id, user.id)) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Project not found.' })
  requireStudioRole(project.studio_id, user.id, 'editor')
  const suggestion = offeredSuggestion(project)
  if (!suggestion) throw createError({ statusCode: 409, statusMessage: 'NO_SUGGESTION', message: 'There is no calendar suggestion to ignore.' })
  tx(() => {
    const done = useDb().prepare(`update projects set calendar_suggest = 'dismissed', calendar_suggestion = null where id = ? and calendar_suggest = 'suggested'`).run(project.id).changes
    if (!done) throw createError({ statusCode: 409, statusMessage: 'NO_SUGGESTION', message: 'There is no calendar suggestion to ignore.' })
    auditAccount(user.id, project.id, 'project.calendar_suggestion_dismissed', { suggestion })
  })
  return { id: project.id, calendar_suggestion: null }
})
