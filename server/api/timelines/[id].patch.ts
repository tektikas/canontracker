// Renames a timeline. Editorial: editor+, full MCP tokens too; audited timeline.renamed. Main's name is fixed.
export default defineEventHandler(async (event) => {
  requireRole('editor')
  const id = getRouterParam(event, 'id')!
  const name = cleanName((await readObject<{ name?: unknown }>(event)).name, 'timeline name', 60)
  return tx(() => {
    const t = getTimeline(id)
    if (name.toLowerCase() === MAIN_NAME.toLowerCase() || listTimelines().some(r => r.id !== id && r.name.toLowerCase() === name.toLowerCase()))
      throw createError({ statusCode: 409, statusMessage: 'NAME_TAKEN', message: `There is already a timeline called ${name}.` })
    if (t.name === name) return { id, name }
    useDb().prepare('update timelines set name = ? where id = ? and project_id = ?').run(name, id, pid())
    audit('timeline.renamed', 'timeline', id, { from: t.name, to: name })
    return { id, name }
  })
})
