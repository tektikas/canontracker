// The project's language (shared/utils/language.ts): { language } = a code from LANGUAGES or a language name typed under Other.
// Editors and up (the other project settings are admin+): everything the AI writes for the project follows it, and editors are
// the people who run that AI. A person's choice (source 'person'): no import changes it again. Audited project.language_set.
// Outside the content guard (/api/projects is an account prefix), so the project is the URL's, never the session's.
export default defineEventHandler(async (event) => {
  const { user } = await requireUser(event)
  const project = useDb().prepare('select * from projects where id = ?').get(getRouterParam(event, 'id')!) as unknown as ProjectRow | undefined
  if (!project || !roleIn(project.studio_id, user.id)) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Project not found.' })
  requireStudioRole(project.studio_id, user.id, 'editor')
  const language = cleanLanguage((await readObject<{ language?: unknown }>(event)).language)
  if (!language) throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'Language must be one of the listed languages, or a language name (letters only, up to 40 characters).' })
  if (language !== project.language || project.language_source !== 'person') {
    tx(() => {
      useDb().prepare(`update projects set language = ?, language_source = 'person' where id = ?`).run(language, project.id)
      auditAccount(user.id, project.id, 'project.language_set', { language, source: 'person', was: project.language, was_source: project.language_source })
    })
  }
  return { id: project.id, language, language_name: languageName(language), language_source: 'person' }
})
