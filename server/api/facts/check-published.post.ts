// Read-only pre-check for the Add fact dialog: checks whether a draft fact about to be added to canon contradicts locked
// published canon, so the warning is shown BEFORE the person clicks "Add to canon". Writes nothing.
export default defineEventHandler(async (event) => {
  const b = await readObject<Record<string, unknown>>(event)
  const str = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
  const ctx = lockedCanonContext()
  if (!ctx) return { contradictions: [] as PublishedContradiction[] }

  const db = useDb()
  const docId = String(b.document_id ?? '')
  const doc = docId ? db.prepare('select id, title from documents where id = ? and project_id = ?').get(docId, pid()) as { id: string, title: string } | undefined : undefined
  const onTimeline = doc ? ctx.cals.documentTimeline(doc.id) : (typeof b.timeline_id === 'string' && b.timeline_id ? b.timeline_id : MAIN)
  const cal = ctx.cals.of(onTimeline)

  const kind = str(b.kind) || 'claim'
  const predicate = str(b.predicate).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 60)
  const detail = asDetail({ predicate, object: str(b.object).slice(0, 80) || null, value: str(b.value) || null })
  const names = { subject: str(b.subject).slice(0, 80), object: detail.object ?? null }
  const statement = str(b.statement).slice(0, 500)
  if (!names.subject || !predicate) return { contradictions: [] as PublishedContradiction[] }

  const pages = listEntities()
  for (const role of ['subject', 'object'] as const) {
    const picked = b[`${role}_entity_id`]
    const e = picked ? pages.find(p => p.id === picked) : undefined
    const page = e ?? (names[role] ? pages.find(p => normName(analysisName(p)) === normName(names[role]!)) : undefined)
    if (page) names[role] = analysisName(page)
  }
  for (const i of identityOf(names)) names[i.role] = i.to

  const range = parseCalendarRange(str(b.time_from), str(b.time_to), cal)
  if (range.bad) return { contradictions: [] as PublishedContradiction[] }
  const precision = range.from == null && range.to == null ? null : b.precision === 'approximate' ? 'approximate' : 'exact'
  const speaker = kind === 'claim' ? str(b.speaker).slice(0, 80) || null : null

  const draft: Fact = {
    id: 'fact_preview_check', kind, subject: names.subject, predicate, object: names.object, value: detail.value || null,
    statement: statement || `${names.subject} ${predicate}`, t_from: range.from, t_to: range.to,
    time_label: timeLabel(range.from, range.to, precision, range.day), precision, status: 'canon', confidence: null,
    origin: 'human', model_id: null, version: 1, supersedes_id: null, created_at: '', decided_at: null, rationale: null,
    decided_by: null, project_id: pid(), created_by: null, timeline_id: onTimeline, speaker, participants: null,
  }
  const contradictions = publishedContradictionsFor(ctx, draft, {
    quote: typeof b.quote === 'string' ? b.quote.trim() || null : null,
    sourceTitle: doc?.title ?? null,
  })
  return { contradictions }
})
