// Agent activity ("receipts"): every AI run in the project, newest first: which agent, model, prompt version and effort, each
// step (tool, arguments, result summary, latency, tokens), the outcome, and what people did with it afterwards. A run is one
// model_calls row, or for a multi-step agent run (rows with a step index: research, continuity) every row of its target.
// ?run=<target id> returns that run only, with full step inputs; ?purpose= filters. A private draft's continuity check is
// listed for its author only, failed and unfinished runs included (the run row is written before the first model call).
// Site admins only (c155, like Metrics): 403 for anyone else, an in-process MCP call included, so the rows carry the real cost
// (server/utils/usage.ts). ponytail: reads the newest 1,000 rows; page by rowid if a project's history outgrows that.
const AGENTS: Record<string, string> = { extract: 'Extractor', critic: 'Critic', research: 'Research', continuity: 'Continuity', answer: 'Ask', rule_check: 'Rule check', image: 'Images', transcribe: 'Transcribe' }

export default defineEventHandler(async (event) => {
  await requireSiteAdminForbidden(event, 'Agent activity')
  const q = getQuery(event)
  const one = typeof q.run === 'string' && q.run ? q.run : null
  const purpose = typeof q.purpose === 'string' && q.purpose in AGENTS ? q.purpose : null
  const db = useDb()
  const rows = db.prepare(`select m.* from model_calls m where m.project_id = ? and m.detached_at is null and (? is null or m.target_id = ?) and (? is null or m.purpose = ?)
    and ${continuityTraceVisible('m')}
    order by m.rowid desc limit 1000`).all(pid(), one, one, purpose, purpose, access().user.id) as unknown as ModelCallRow[]

  const runs = new Map<string, ModelCallRow[]>()
  for (const r of rows) {
    const key = r.step == null ? r.id : `${r.purpose}:${r.target_type}:${r.target_id}`
    runs.set(key, [...(runs.get(key) ?? []), r])
  }

  const statuses = (sql: string, ...args: string[]) => Object.fromEntries((db.prepare(sql).all(pid(), ...args) as { status: string, n: number }[]).map(s => [s.status, s.n]))
  // What people did with the run's output: the candidates it led to (accepted = canon or later superseded), or the conflicts it raised.
  function outcome(r: ModelCallRow): { facts?: Record<string, number>, conflicts?: Record<string, number> } | null {
    const t = r.target_id
    if (r.target_type === 'calendar') return null // the calendar suggestion (calendar-suggest.ts) proposes no facts
    if (r.purpose === 'extract') return { facts: statuses(`select status, count(*) n from facts f where f.project_id = ? and f.origin like 'model:%' and exists (select 1 from evidence e where e.fact_id = f.id and e.document_id = ?) group by status`, t) }
    if (r.purpose === 'critic') {
      const ids = JSON.parse(r.input_refs) as string[]
      return { facts: ids.length ? statuses(`select status, count(*) n from facts where project_id = ? and id in (select value from json_each(?)) group by status`, JSON.stringify(ids)) : {} }
    }
    if (r.purpose === 'research' || r.purpose === 'continuity') return { facts: statuses(`select status, count(*) n from facts where project_id = ? and origin = ? group by status`, `${r.purpose}:${t}`) }
    if (r.purpose === 'rule_check') return { conflicts: statuses(`select status, count(*) n from conflicts where project_id = ? and origin = 'model' and (left_fact_id = ? or right_fact_id = ?) group by status`, t, t) }
    return null
  }

  // What the run was about, in a few words: the checked text, the research question, the document.
  const about = (r: ModelCallRow) => {
    const row = r.purpose === 'continuity' ? db.prepare('select text t from continuity_runs where id = ?').get(r.target_id)
      : r.purpose === 'research' ? db.prepare('select question t from research_notes where id = ?').get(r.target_id)
      : r.target_type === 'document' || r.target_type === 'calendar' ? db.prepare('select title t from documents where id = ?').get(r.target_id) : undefined
    const t = (row as { t: string } | undefined)?.t.replace(/\s+/g, ' ')
    return t ? (t.length > 90 ? `${t.slice(0, 89)}…` : t) : null
  }

  return [...runs.values()].slice(0, one ? 1 : 150).map((all) => {
    const steps = all.toReversed()
    const first = steps[0]!
    const cut = (s: string | null) => (s && !one && s.length > 300 ? `${s.slice(0, 299)}…` : s)
    return {
      id: first.step == null ? first.id : first.target_id, purpose: first.purpose, agent: first.target_type === 'calendar' ? 'Calendar suggestion' : AGENTS[first.purpose] ?? first.purpose,
      target_type: first.target_type, target_id: first.target_id, started_at: first.created_at, about: about(first),
      model_id: [...new Set(steps.map(s => (s.model_id.startsWith('mock:') ? 'AI' : s.model_id)))].join(' + '), prompt_version: first.prompt_version, effort: steps.find(s => s.effort)?.effort ?? null,
      answered_model: [...new Set(steps.map(s => s.answered_model).filter(Boolean))].join(' + ') || null,
      status: steps.some(s => s.status === 'failed' && !s.tool) ? 'failed' : 'ok',
      error: steps.findLast(s => s.status === 'failed' && !s.tool)?.error ?? null,
      model_steps: steps.filter(s => !s.tool || s.tool === 'web_search').length, tool_calls: steps.filter(s => s.tool && s.tool !== 'web_search').length,
      latency_ms: steps.reduce((n, s) => n + s.latency_ms, 0), tokens: steps.reduce((n, s) => n + (s.tokens ?? 0), 0) || null,
      outcome: outcome(first), cost: runCost(steps),
      steps: steps.map(s => ({ id: s.id, step: s.step, tool: s.tool, status: s.status, input: cut(s.input), result: s.output_summary, error: s.error, latency_ms: s.latency_ms, tokens: s.tokens, inputs: (JSON.parse(s.input_refs) as string[]).length,
        model_id: s.model_id, answered_model: s.answered_model, usage_source: s.usage_source, cost: runCost([s]) })),
    }
  })
})

// usd: the sum of the priced rows; unpriced: rows whose model has no price (their cost is unknown, not 0); estimated: rows
// whose provider sent no usage; replay: recorded output only (no call was made). Rows from before metering have no source.
// Site admins only read this route, so the cost is always in dollars.
function runCost(rows: ModelCallRow[]) {
  const metered = rows.filter(r => r.usage_source)
  if (!metered.length) return { usd: null as number | null, unpriced: 0, estimated: 0, replay: false, unpriced_models: [] as string[] }
  return {
    usd: metered.reduce((n, r) => n + (r.cost_usd ?? 0), 0) as number | null,
    unpriced: metered.filter(r => r.price_missing).length,
    estimated: metered.filter(r => r.usage_missing).length,
    replay: metered.every(r => r.usage_source === 'replay'),
    unpriced_models: [...new Set(metered.filter(r => r.price_missing).map(r => r.model_id))],
  }
}
