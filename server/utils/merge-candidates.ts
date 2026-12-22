// Merging two pending candidates that say the same thing: a person's review decision, web only (requireHuman on every
// route; no MCP action). Three parts:
//   - duplicateSuggestions: the deterministic "possible duplicate" rule (shared/utils/duplicates.ts) over the project's pending
//     candidates (with canonical entity names after entity_merges), minus the pairs a person said are not the same. Derived on
//     read, never stored, decides nothing.
//   - dismissDuplicate: that answer ("Not the same"), keyed by both candidates' statement identity so it survives a re-run that
//     makes the same candidates again.
//   - requireMergeOrder / undoMerge / requireNoTwin: reopening an absorbed candidate takes the citations (whole repinned_to chains)
//     and twin links it gave a survivor that is not canon back off it and gives the survivor its own wording and time back, refuses
//     an out-of-order reopen of chained merges, and never admits a duplicate of the survivor.
// The merge itself is facts/merge.post.ts. Canon never moves here: a merge touches pending candidates only, and every copied
// citation is a real verified evidence row of the absorbed candidate (re-checked against its passage).
import { duplicatesOf, type DupFact } from '../../shared/utils/duplicates.ts'

type Pending = DupFact & {
  kind: string
  precision: string | null
  t_from: number | null
  t_to: number | null
  timeline_id: string | null
  speaker: string | null
}

/** A stored fact row with its merge pointer (facts.merged_into: the candidate it was merged into). Not on `Fact`: listings answer
 * `merged_into` as { id, statement, status } (index.get.ts). */
export type MergedFact = Fact & { merged_into?: string | null, speaker?: string | null }

const pairKey = (a: string, b: string) => JSON.stringify([a, b].sort())

function dismissedPairs(projectId: string) {
  return new Set((useDb().prepare('select key from duplicate_dismissals where project_id = ?').all(projectId) as { key: string }[]).map(r => r.key))
}

/** id → ids of the other pending candidates it may duplicate, for every pending candidate of the project (empty array when none).
 * Pairs must live on the same timeline (a merge keeps one wording on one timeline); with `timeline`, only candidates that timeline
 * sees take part. Subject, object, detail value and speaker use canonical entity names (entity_merges), so candidates naming a
 * merged entity by its old and kept names are recognized. Tokenised once per call; when the caller already loaded the full
 * unfiltered pending list (`preloaded`), reuses it without a second DB query or timeline lookup. */
export function duplicateSuggestions(timeline?: string, preloaded?: { rows: Pending[], view?: ReturnType<typeof timelineView> }) {
  const rows = preloaded?.rows ?? (useDb().prepare(`select id, kind, subject, predicate, object, value, statement, time_label, t_from, t_to, precision, timeline_id, speaker from facts
    where project_id = ? and status = 'pending' order by rowid`).all(pid()) as unknown as Pending[])
  if (rows.length < 2) return new Map<string, string[]>(rows.map(r => [r.id, []]))
  const view = preloaded?.view ?? timelineView()
  const pool = timeline && !view.none && !preloaded ? rows.filter(f => view.visibleFrom(timeline, f)) : rows
  const dismissed = dismissedPairs(pid())
  const kept = keptNameOf()
  const byId = new Map<string, Pending>()
  const canonicalPool: DupFact[] = pool.map((f) => {
    byId.set(f.id, f)
    const subj = kept(f.subject) ?? f.subject
    const obj = f.object ? (kept(f.object) ?? f.object) : null
    const val = f.value && isDetailPredicate(f.predicate) ? (kept(f.value) ?? f.value) : f.value
    const spk = f.speaker ? (kept(f.speaker) ?? f.speaker) : null
    if (subj === f.subject && obj === f.object && val === f.value && spk === f.speaker) return f
    return { ...f, subject: subj, object: obj, value: val, speaker: spk }
  })
  const identity = new Map<string, string>()
  const idOf = (id: string) => {
    let k = identity.get(id)
    if (!k) {
      k = identityKeys(byId.get(id)!, kept)[0]!
      identity.set(id, k)
    }
    return k
  }
  return duplicatesOf(canonicalPool, (a, b) => (view.none || (preloaded ? byId.get(a.id)!.timeline_id === byId.get(b.id)!.timeline_id : view.of(byId.get(a.id)!) === view.of(byId.get(b.id)!)))
    && !(dismissed.size && dismissed.has(pairKey(idOf(a.id), idOf(b.id)))))
}

/** fact id → { id, statement, status } of the candidate it was merged into, for the listed facts that were merged. */
export function mergedInto(facts: { id: string, merged_into?: string | null }[]) {
  const ids = [...new Set(facts.map(f => f.merged_into).filter((x): x is string => !!x))]
  const out = new Map<string, { id: string, statement: string, status: string }>()
  if (!ids.length) return out
  const rows = useDb().prepare(`select id, statement, status from facts where project_id = ? and id in (${ids.map(() => '?').join(', ')})`).all(pid(), ...ids) as { id: string, statement: string, status: string }[]
  const byId = new Map(rows.map(r => [r.id, r]))
  for (const f of facts) if (f.merged_into && byId.has(f.merged_into)) out.set(f.id, byId.get(f.merged_into)!)
  return out
}

/** "Not the same" for a pair: stored once, in either order. Returns whether it was new (the audit event is written then only). */
export function dismissDuplicate(aId: string, bId: string) {
  const a = getFact(aId)
  const b = getFact(bId)
  if (a.id === b.id) throw createError({ statusCode: 400, statusMessage: 'SAME_CANDIDATE', message: 'Choose two different candidates.' })
  const kept = keptNameOf()
  const [ia, ib] = [identityKeys(a, kept)[0]!, identityKeys(b, kept)[0]!].sort() as [string, string]
  return tx(() => {
    const res = useDb().prepare('insert or ignore into duplicate_dismissals (project_id, key, a_identity, b_identity, created_by, created_at) values (?, ?, ?, ?, ?, ?)')
      .run(pid(), pairKey(ia, ib), ia, ib, access().user.id, now())
    const added = Number(res.changes) > 0
    if (added) audit('candidate.duplicate_dismissed', 'fact', a.id, { a_id: a.id, b_id: b.id, a_statement: a.statement, b_statement: b.statement })
    return added
  })
}

/** The fields a merge may write on its survivor, as `candidate.merged` records them before and after. */
export const READ_FIELDS = ['statement', 'subject', 'predicate', 'object', 'value', 't_from', 't_to', 'time_label', 'precision'] as const
export type ReadField = typeof READ_FIELDS[number]
type Read = Record<ReadField, string | number | null>

/** Stops an out-of-order reopen of chained merges: when the survivor was itself merged into another candidate, the citations this
 * one gave it have moved on, so they could not be taken back (409 MERGE_ORDER; reopen the survivor first). */
export function requireMergeOrder(fact: MergedFact) {
  if (!fact.merged_into) return
  const survivor = useDb().prepare('select id, status, statement, merged_into from facts where id = ? and project_id = ?').get(fact.merged_into, pid()) as { id: string, status: string, statement: string, merged_into: string | null } | undefined
  if (survivor?.status === 'rejected' && survivor.merged_into)
    throw createError({ statusCode: 409, statusMessage: 'MERGE_ORDER', data: { code: 'MERGE_ORDER', first_id: survivor.id },
      message: `This candidate was merged into another that was merged away too. Reopen “${survivor.statement}” first, then this one.` })
}

/** The same fact is already in play (409 ALREADY_IN_REVIEW). Asked after undoMerge, inside the reopen's transaction, so a survivor
 * is compared as it stands once the merge is off it; the refusal rolls the undo back. */
export function requireNoTwin(fact: MergedFact) {
  const twin = sameIdentityInPlay(fact)
  if (twin) throw createError({ statusCode: 409, statusMessage: 'ALREADY_IN_REVIEW', data: { code: 'ALREADY_IN_REVIEW', existing_id: twin.id, existing_status: twin.status },
    message: twin.status === 'canon' ? 'This fact is already in canon.' : 'The same candidate is already waiting in Review.' })
}

/** Puts back what the survivor read before the merge (its wording, answer and story time: a time taken from the absorbed candidate
 * is not in the survivor's own quote). Only while it still reads exactly as the merge left it: a later edit, re-phrase or merge
 * is somebody's newer decision and stays. */
function restoreWording(survivorId: string, absorbedId: string) {
  const db = useDb()
  const row = db.prepare(`select detail from audit_events where project_id = ? and event_type = 'candidate.merged' and target_id = ? and json_extract(detail, '$.absorbed_id') = ? order by rowid desc limit 1`)
    .get(pid(), survivorId, absorbedId) as { detail: string } | undefined
  const survivor = row && (JSON.parse(row.detail) as { survivor?: { before: Read, after: Read } }).survivor
  if (!survivor) return false
  const { before, after } = survivor
  const current = getFact(survivorId) as MergedFact
  if (READ_FIELDS.some(k => (current[k] ?? null) !== after[k])) return false
  db.prepare(`update facts set ${READ_FIELDS.map(k => `${k} = ?`).join(', ')} where id = ? and project_id = ?`).run(...READ_FIELDS.map(k => before[k]), survivorId, pid())
  const names = (f: Read) => ({ subject: f.subject as string, object: f.object as string | null, value: f.value as string | null, speaker: current.speaker })
  relinkFact(survivorId, names(after), names(before))
  return true
}

/** Reopening an absorbed candidate (facts/[id]/reopen): the citations (whole repinned_to chains) and twin links it gave its
 * survivor come off, and the survivor reads as before the merge (restoreWording), unless the survivor is canon by now (canon
 * never moves; superseded likewise). Runs inside the reopen's transaction; null when the candidate was not merged. */
export function undoMerge(absorbed: { id: string, merged_into?: string | null }) {
  if (!absorbed.merged_into) return null
  const db = useDb()
  const survivor = db.prepare('select id, status from facts where id = ? and project_id = ?').get(absorbed.merged_into, pid()) as { id: string, status: string } | undefined
  if (!survivor) return null
  let removed = 0
  let restored = false
  if (survivor.status === 'pending' || survivor.status === 'rejected') {
    removed = Number((db.prepare('select count(*) n from evidence where fact_id = ? and merged_from = ? and repinned_to is null and project_id = ?').get(survivor.id, absorbed.id, pid()) as { n: number }).n)
    db.prepare('delete from evidence where fact_id = ? and merged_from = ? and project_id = ?').run(survivor.id, absorbed.id, pid())
    db.prepare('delete from fact_entities where fact_id = ? and merged_from = ? and project_id = ?').run(survivor.id, absorbed.id, pid())
    restored = restoreWording(survivor.id, absorbed.id)
    linkFactsByName([survivor.id])
  }
  return { survivor_id: survivor.id, evidence_removed: removed, survivor_status: survivor.status, ...(restored && { wording_restored: true }) }
}
