import { researchProfile } from '../../../shared/utils/research'
import type { ResearchProfile } from '../../../shared/utils/research'

export default defineEventHandler(async (event) => {
  const { user } = await requireUser(event)
  const project = useDb().prepare('select * from projects where id = ?').get(getRouterParam(event, 'id')!) as unknown as ProjectRow | undefined
  if (!project || !roleIn(project.studio_id, user.id)) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Project not found.' })
  requireStudioRole(project.studio_id, user.id, 'admin')
  const body = await readObject<{ name?: string, medium?: string, art_style?: unknown, severity_defaults?: Record<string, unknown>, research_profile?: Record<string, unknown>, language?: unknown, calendar?: unknown, auto_extract?: unknown }>(event)
  // The language has its own route, open to editors (PUT /api/projects/<id>/language).
  if (body.language !== undefined) throw createError({ statusCode: 400, statusMessage: 'USE_LANGUAGE_ROUTE', message: 'Set the language with PUT /api/projects/<id>/language.' })
  if (body.calendar !== undefined) throw createError({ statusCode: 400, statusMessage: 'USE_CALENDAR_ROUTE', message: 'Set the story calendar with PUT /api/projects/<id>/calendar.' })
  const name = body.name === undefined ? project.name : cleanName(body.name, 'project name')
  if (body.medium !== undefined && !Object.hasOwn(MEDIA, String(body.medium))) throw createError({ statusCode: 400, statusMessage: 'INVALID', message: `Medium must be one of ${Object.keys(MEDIA).join(', ')}.` })
  const medium = mediumOf(body.medium ?? project.medium)
  const artStyle = body.art_style === undefined ? project.art_style : cleanText(body.art_style, 'Art style', 500)
  let severities = project.severity_defaults
  if (body.severity_defaults !== undefined) {
    if (!body.severity_defaults || typeof body.severity_defaults !== 'object' || Array.isArray(body.severity_defaults))
      throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'severity_defaults must be an object of rule: hard | soft.' })
    const next = JSON.parse(severities || '{}') as Record<string, Severity> // overrides only: absent = no override
    for (const [rule, v] of Object.entries(body.severity_defaults)) {
      if (!Object.hasOwn(RULE_SEVERITY, rule) || !SEVERITIES.includes(v as Severity)) throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'Severity must be hard or soft, for a known rule.' })
      next[rule] = v as Severity
    }
    severities = JSON.stringify(next)
  }
  // Research profile: passed to every research call in the project. A partial object changes only the fields it names.
  const profile = researchProfile(project.research_profile)
  if (body.research_profile !== undefined) {
    const p = body.research_profile as Record<string, unknown> | null
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'research_profile must be an object.' })
    if (p.field !== undefined) {
      if (typeof p.field !== 'string' || !Object.hasOwn(RESEARCH_FIELDS, p.field)) throw createError({ statusCode: 400, statusMessage: 'INVALID', message: `Field must be one of ${Object.keys(RESEARCH_FIELDS).filter(Boolean).join(', ')} (or empty).` })
      profile.field = p.field as ResearchProfile['field']
    }
    const LABEL = { period: 'Period', place: 'Place', legal_system: 'Legal system', notes: 'Research notes' }
    for (const k of Object.keys(PROFILE_LIMITS) as (keyof typeof PROFILE_LIMITS)[])
      if (p[k] !== undefined) profile[k] = cleanText(p[k], LABEL[k], PROFILE_LIMITS[k])
  }
  // auto_extract (c184): whether an upload runs AI extraction on the new version. Off for a new project; facts then come from
  // Create entity, Add fact and MCP proposals. Audited when it changes (the request's project, not necessarily the open one).
  if (body.auto_extract !== undefined && typeof body.auto_extract !== 'boolean') throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'auto_extract must be true or false.' })
  const autoExtract = body.auto_extract === undefined ? !!project.auto_extract : body.auto_extract
  tx(() => {
    useDb().prepare('update projects set name = ?, medium = ?, art_style = ?, severity_defaults = ?, research_profile = ?, auto_extract = ? where id = ?').run(name, medium, artStyle, severities, JSON.stringify(profile), autoExtract ? 1 : 0, project.id)
    if (medium !== project.medium) retypeForMedium(project.id)
    if (autoExtract !== !!project.auto_extract)
      useDb().prepare('insert into audit_events (id, event_type, target_type, target_id, actor, detail, created_at, project_id) values (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(newId('aud'), 'project.auto_extract_set', 'project', project.id, user.id, JSON.stringify({ auto_extract: autoExtract, was: !!project.auto_extract }), now(), project.id)
  })
  return { id: project.id, name, medium, art_style: artStyle, severity_defaults: projectSeverities(severities), research_profile: profile, language: project.language, language_name: languageName(project.language), language_source: project.language_source, auto_extract: autoExtract }
})
