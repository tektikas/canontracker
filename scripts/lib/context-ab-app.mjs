// c204: a throwaway account on a LOCAL app, holding one document as the person's project held it when Create entity read it:
// a project of that medium and language, story days chosen by a person (so the import asks no calendar suggestion and the facts
// message carries no calendar note), automatic extraction off, the document imported whole as a finished Work with its title.
export function session(base) {
  const origin = base.replace(/\/$/, '')
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) throw new Error('Only a local app (throwaway accounts).')
  let cookie = ''
  const req = async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(origin + path, { method, redirect: 'manual', headers: { ...(form ? {} : { 'content-type': 'application/json' }), cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
  const ok = async (path, opts) => {
    const r = await req(path, opts)
    if (r.status < 200 || r.status >= 300) throw new Error(`${opts?.method ?? 'GET'} ${path}: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`)
    return r.data
  }
  return {
    ok,
    async project(doc, { medium, language }) {
      const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      await ok('/api/auth/signup', { method: 'POST', body: { name: 'Context AB', email: `ab-${tag}@context-ab.test`, password: `context ab ${tag} pass` } })
      const studio = await ok('/api/studios', { method: 'POST', body: { name: `Context AB ${tag}` } })
      const p = await ok('/api/projects', { method: 'POST', body: { name: `Context AB ${tag}`, studio_id: studio.id, medium, auto_extract: false } })
      const cur = (await ok(`/api/projects/${p.id}`)).project
      await ok(`/api/projects/${p.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' }, calendar_version: cur.calendar_version } })
      await ok(`/api/projects/${p.id}/language`, { method: 'PUT', body: { language } })
      const form = new FormData()
      form.append('files', new Blob([doc.content], { type: 'text/markdown' }), doc.filename)
      form.append('keep_whole', '1')
      form.append('type', 'works')
      form.append('work_state', 'finished')
      const r = (await ok('/api/documents', { method: 'POST', form })).results[0]
      if (r.status !== 'imported') throw new Error(`import: ${JSON.stringify(r).slice(0, 300)}`)
      await ok('/api/library/organise', { method: 'POST', body: { document_ids: [r.document_id], title: doc.title } })
      return { projectId: p.id, docId: r.document_id }
    },
  }
}
