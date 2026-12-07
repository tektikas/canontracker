// The baseline's adapter for entity generation (c182): the one place the baseline harness (scripts/baseline.mjs, c186) touches
// Create entity. scripts/baseline.mjs uses it for both empty and filled instructions:
//   const adapter = entityGenerationAdapter({ api, mcp, client, db, sources })
// Over the web (api) or an agent token (mcp + client): ct_entity generate / generate_status, the same routes in-process.
// Filled boxes run too. The baseline decides nothing for a person: every offered name is ticked, a same-person question is
// answered "a new entity" when that is a choice (else its first option), and no candidate is accepted. Nothing falls back to c169.
import { basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export function entityGenerationAdapter({ api, mcp, client, db, sources }) {
  const viaMcp = !!client
  const start = (documentId, instruction) => (viaMcp
    ? mcp('ct_entity', { action: 'generate', document: documentId, ...(instruction ? { instruction } : {}) })
    : api(`/api/documents/${documentId}/entities`, { method: 'POST', body: instruction ? { instruction } : {} }))
  const status = id => (viaMcp ? mcp('ct_entity', { action: 'generate_status', run: id }) : api(`/api/entity-runs/${id}`))
  const extract = (documentId, body) => (viaMcp
    ? mcp('ct_entity', { action: 'generate', document: documentId, ...body })
    : api(`/api/documents/${documentId}/entities/extract`, { method: 'POST', body }))
  async function settle(run, moving) {
    const deadline = Date.now() + 600_000
    while (moving.includes(run.status) && Date.now() < deadline) { await delay(1000); run = await status(run.id) }
    return run
  }
  return {
    id: 'c182-entity-generation',
    limitation: 'Every offered name ticked; a same-person question answered "a new entity" where offered, else its first choice. Candidates stay pending. Reference imports prevent unrelated auto-extraction.',
    async upload(doc) {
      const { source, path } = sources.get(doc.id)
      if (viaMcp) return mcp('ct_document', { action: 'import', filename: basename(path), text: source, role: 'reference' })
      const form = new FormData()
      form.append('files', new Blob([source], { type: 'text/markdown' }), basename(path))
      form.append('keep_whole', '1')
      form.append('role', 'reference')
      return (await api('/api/documents', { method: 'POST', form })).results[0]
    },
    async generate(documentId, instruction) {
      let run = await settle(await start(documentId, instruction), ['reading'])
      if (run.status === 'offered') {
        const names = run.names.map(n => n.name)
        if (!names.length) throw new Error(`Run ${run.id}: the names step offered nothing; no score emitted.`)
        const answers = Object.fromEntries(run.names.filter(n => n.question).map(n => [n.name, (n.question.options.find(o => o.kind === 'new') ?? n.question.options[0]).value]))
        run = await extract(documentId, { run: run.id, names, answers })
      }
      run = await settle(run, ['reading', 'extracting'])
      if (run.status !== 'done') throw new Error(`Run ${run.id}: ${run.status}${run.error_code ? ` (${run.error_code})` : ''}; no score emitted.`)
      // The candidates as the baseline scores them: each one's stored fields and its cited passage.
      const ids = run.results.flatMap(r => r.created_ids)
      run.facts = ids.map((id) => {
        const f = db.prepare('select id, subject, predicate, object, value, statement, time_label from facts where id = ?').get(id)
        const e = db.prepare('select passage_id, quote from evidence where fact_id = ? order by rowid limit 1').get(id)
        return { id, subject: f.subject, predicate: f.predicate, object: f.object, value: f.value, statement: f.statement, time: f.time_label, quote: e.quote, passage_id: e.passage_id }
      })
      return run
    },
    /** The run's live model calls (the names step and one per entity): every one ok and not recorded, or the run is refused. */
    trace(run, projectId) {
      const calls = db.prepare(`select id, model_id, prompt_version, status, created_at, target_type, target_id from model_calls
        where project_id = ? and target_type = 'entity_run' and (target_id = ? or target_id like ?) and detached_at is null order by rowid`).all(projectId, run.id, `${run.id}/%`)
      if (!calls.length || calls.some(c => c.model_id.startsWith('mock'))) throw new Error(`Missing live model_calls provenance for ${run.id}.`)
      const names = calls.filter(c => c.target_id === run.id)
      if (names.length !== 1 || names[0].status !== 'ok') throw new Error(`Run ${run.id}: the names step has no successful live call.`)
      return { id: names[0].id, model_id: [...new Set(calls.map(c => c.model_id))].join(' + '), prompt_version: [...new Set(calls.map(c => c.prompt_version))].join(' + '), status: calls.some(c => c.status !== 'ok') || run.results.some(r => r.status === 'failed') ? 'failed' : 'ok', calls }
    },
  }
}
