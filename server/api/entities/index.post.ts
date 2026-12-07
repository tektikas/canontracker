// A writer creates a page by hand (a character not in canon yet, a faction, a quest).
export default defineEventHandler(async (event) => {
  const body = await readObject<{ name?: unknown, kind?: unknown, summary?: unknown }>(event)
  const name = cleanName(body.name, 'name')
  const summary = cleanText(body.summary ?? '', 'Summary', 2000)
  let id = newId('ent')
  const { user } = access()
  tx(() => {
    const kind = cleanKind(body.kind) // under the write lock: a type removed by another process can't be used
    assertNamesFree([name])
    // Facts already name it (a stub page holds their links, c184): the stub becomes this page, links and all.
    const stub = stubFor(name)
    if (stub) {
      id = stub.id
      adoptStub(stub.id, { name, kind, origin: 'manual', summary, created_by: user.id, updated_by: user.id })
    } else {
      useDb().prepare(`insert into entities (id, name, kind, summary, origin, created_at, created_by, updated_at, updated_by, project_id)
        values (?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?)`).run(id, name, kind, summary, now(), user.id, now(), user.id, pid())
      linkNewPage(id) // facts naming it as an object or answer are on it now (c184)
    }
    audit('entity.created', 'entity', id, { name, kind, ...(stub && { from_stub: true }) })
  })
  return { id }
})
