export default defineEventHandler(() => {
  const db = useDb()
  const rows = db.prepare(`select c.*, (select name from users where id = c.decided_by) decided_by_name, (select name from users where id = c.reverted_by) reverted_by_name,
    (select name from api_tokens where id = c.decided_token) decided_via, (select name from api_tokens where id = c.reverted_token) reverted_via
    from changes c where c.project_id = ? order by c.rowid desc`).all(pid()) as unknown as (ChangeRow & { decided_by_name: string | null, reverted_by_name: string | null, decided_via: string | null, reverted_via: string | null })[]
  const readImpact = impactReader()
  const view = rows.length ? timelineView() : null
  const factById = db.prepare('select id, kind, predicate, object, value, timeline_id from facts where id = ? and project_id = ?')
  return rows.map((c) => {
    const lock = c.status === 'ready_for_review' ? publishedLock(c.target_fact_id) : null
    const target_finished_source = c.status === 'ready_for_review' && !lock?.locked ? finishedTargetSource(c.target_fact_id) : null
    const override = c.apply_mode === 'from_here' ? overrideForChange(c.id) : null
    const target = factById.get(c.target_fact_id, pid()) as { id: string, kind: string, predicate: string, object: string | null, value: string | null, timeline_id: string | null } | undefined
    const curAns = target ? factAnswer(target) : null
    const before_answer = curAns?.value ?? null
    let after_answer: string | null = null
    if (target && curAns) {
      if (c.status === 'applied' && c.new_fact_id) {
        const nf = factById.get(c.new_fact_id, pid()) as { predicate: string, object: string | null, value: string | null } | undefined
        after_answer = nf ? (factAnswer(nf)?.value ?? null) : null
      } else {
        const res = resolvedChangeFields({ ...target, statement: c.before_statement }, c.proposed_answer, c.proposed_statement)
        after_answer = curAns.field === 'object' ? res.object : res.value
      }
    }
    const attr = target ? attributeOf(target) : null
    const answer_label = curAns ? (attr ? attr.label.charAt(0).toUpperCase() + attr.label.slice(1) : 'Answer') : null
    return {
      ...c,
      impact: readImpact(c.impact),
      impact_stale: c.impact_stale ? JSON.parse(c.impact_stale) as { audit_id: string, from: string, into: string, at: string } : null,
      target_locked: !!lock?.locked,
      target_published_source: lock?.locked ? { document_id: lock.sources[0]!.document_id, title: lock.title } : null,
      target_finished_source,
      target_timeline_id: target && view ? view.of(target) : 'main',
      before_answer,
      after_answer,
      answer_label,
      override,
    }
  })
})
