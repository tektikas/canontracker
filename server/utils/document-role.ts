// Document role (card c168): canon source or reference (shared/utils/document-role.ts). One rule, read here and nowhere else:
// a reference document never yields an AI candidate. Every automatic path checks it:
// - importDocument (uploads, manuscript chapters, written documents, MCP import/write, ct_draft save, recordings) stores a
//   reference version without queuing extraction and without claiming the calendar suggestion;
// - extractInto refuses before the model call AND again inside the transaction that stores the candidates, so a background
//   run racing a switch stores nothing (DOCUMENT_IS_REFERENCE);
// - POST /api/documents/<id>/extract (and MCP ct_document extract) is 409 DOCUMENT_IS_REFERENCE;
// - a review re-run reads canon sources only (rerun-review.ts).
// A person's explicit act on a reference document still works (Add fact from a selection): only automatic AI review stops.
// To make reference documents refuse those too, flip EXPLICIT_ACTS_ON_REFERENCE (the one check, explicitActAllowed).
//
// The switch (POST /api/library/role, human-only, editor+) is one transaction per document key, audited document.role_set:
// - to reference: every PENDING candidate citing any version of the document, with no verified citation in a canon-source
//   document, is rejected with facts.role_closed = the switch id, rationale "Source set to reference by <name> on <date>",
//   decided_by = the person, audited candidate.role_closed; reopenable (POST /api/facts/<id>/reopen). Canon citing it stays canon.
// - to canon: the latest version is extracted again in the background (the extraction slots, like a re-extract): a candidate
//   equal to canon is merged, one a role switch closed is made fresh, a person's rejection stands (extractInto).
import type { DocumentRole } from '../../shared/utils/document-role'
import { EXTRACTION_ACTIVE, extractAfterCurrent, extractionInFlight, markExtractionQueued, startQueuedExtraction } from './extractions'

export const EXPLICIT_ACTS_ON_REFERENCE = true

const fail = (statusCode: number, code: string, message: string) => createError({ statusCode, statusMessage: code, message, data: { code } })

/** A role from a request: undefined when not given; 400 BAD_ROLE for anything but canon | reference. */
export function cleanRole(v: unknown): DocumentRole | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (!isDocumentRole(v)) throw fail(400, 'BAD_ROLE', 'role must be canon or reference.')
  return v
}

/** The role of a document key (every version shares it); a document from before roles is a canon source. */
export function roleOfKey(key: string): DocumentRole {
  const r = useDb().prepare('select role from documents where project_id = ? and filename = ? order by version desc limit 1').get(pid(), key) as { role: string | null } | undefined
  return r?.role === 'reference' ? 'reference' : 'canon'
}
/** The role of the document a version id belongs to. */
export function roleOfDocument(documentId: string): DocumentRole {
  const r = useDb().prepare('select role from documents where id = ? and project_id = ?').get(documentId, pid()) as { role: string | null } | undefined
  return r?.role === 'reference' ? 'reference' : 'canon'
}

export const referenceRefusal = (title: string) =>
  fail(409, 'DOCUMENT_IS_REFERENCE', `“${title}” is a reference source, so AI review doesn’t read it. Set it as a canon source in the Library first.`)

/** A person's explicit act (Add fact from a selection) on this document: allowed unless EXPLICIT_ACTS_ON_REFERENCE is off. */
export function explicitActAllowed(documentId: string) {
  return EXPLICIT_ACTS_ON_REFERENCE || roleOfDocument(documentId) !== 'reference'
}

// Pending candidates a switch to reference closes: citing any version of one of `keys`, with no verified citation in a document
// that is (and stays) a canon source.
function closable(keys: string[]) {
  return useDb().prepare(`select distinct f.id, f.statement from facts f join evidence e on e.fact_id = f.id join documents d on d.id = e.document_id
    where f.project_id = ?1 and f.status = 'pending' and d.filename in (select value from json_each(?2))
      and not exists (select 1 from evidence e2 join documents d2 on d2.id = e2.document_id
        where e2.fact_id = f.id and e2.verified = 1 and d2.role = 'canon' and d2.filename not in (select value from json_each(?2)))
    order by f.rowid`).all(pid(), JSON.stringify(keys)) as { id: string, statement: string }[]
}
const citing = (keys: string[], status: string) => (useDb().prepare(`select count(distinct f.id) n from facts f join evidence e on e.fact_id = f.id join documents d on d.id = e.document_id
  where f.project_id = ?1 and f.status = ?3 and d.filename in (select value from json_each(?2))`).get(pid(), JSON.stringify(keys), status) as { n: number }).n

const roleOf = (d: DocumentRow): DocumentRole => (d.role === 'reference' ? 'reference' : 'canon')

// A canon source whose switch back from reference didn't get read (half-done): setting it as a canon source again reads it.
// Only the version the last switch was made on can be half-done: a newer version was read by its own import, so it is done.
// Half-done = the latest document.role_set of the document says canon, names this version, no job of it runs here, and
// - no extraction of it was queued since the switch (a switch made before role change and queueing shared one transaction), or
// - the job that was reading when the switch landed didn't finish after it, or
// - the extraction queued by the switch failed (interrupted by a restart, never started, refused) with nothing of it pending.
function unfinishedSwitch(d: DocumentRow) {
  if (roleOf(d) !== 'canon' || extractionInFlight(d.id)) return false
  const db = useDb()
  const last = db.prepare(`select a.target_id, a.created_at, a.detail from audit_events a join documents v on v.id = a.target_id
    where a.project_id = ? and a.event_type = 'document.role_set' and v.project_id = a.project_id and v.filename = ? order by a.rowid desc limit 1`).get(pid(), d.filename) as { target_id: string, created_at: string, detail: string } | undefined
  if (!last || JSON.parse(last.detail).to !== 'canon' || last.target_id !== d.id) return false
  const x = db.prepare('select status, queued_at, ended_at from extractions where document_id = ? and project_id = ?').get(d.id, pid()) as { status: string, queued_at: string, ended_at: string | null } | undefined
  if (!x) return true
  if (x.queued_at < last.created_at) return !(x.status === 'done' && (x.ended_at ?? '') >= last.created_at)
  if (x.status !== 'failed') return false
  const pending = db.prepare(`select 1 from facts f join evidence e on e.fact_id = f.id where f.project_id = ? and f.status = 'pending' and e.document_id = ? limit 1`).get(pid(), d.id)
  return !pending
}

/** What a switch would do, for the confirm step: nothing changes. */
export function rolePreview(docs: DocumentRow[], role: DocumentRole) {
  const keys = docs.filter(d => roleOf(d) !== role).map(d => d.filename)
  const resuming = role === 'canon' ? docs.filter(unfinishedSwitch).length : 0
  const closing = role === 'reference' ? closable(keys).length : 0
  return {
    role, documents: docs.length, changing: keys.length + resuming, unchanged: docs.length - keys.length - resuming, resuming,
    // to reference: pending candidates closed / staying (a verified citation in another canon source), canon citing them (stays canon)
    closing, keeping: role === 'reference' ? citing(keys, 'pending') - closing : 0, canon_citing: role === 'reference' ? citing(keys, 'canon') : 0,
    // to canon: documents the AI reads again
    reading: role === 'canon' ? keys.length + resuming : 0,
  }
}

type Outcome = 'switched' | 'queued' | 'queued_after_current' | 'already_running' | 'resumed' | 'failed'
type RoleResult = { id: string, title: string, from: DocumentRole, to: DocumentRole, outcome: Outcome, closed: number, extraction?: { status: string, queued_at: string }, reason?: string }

/** The switch. Per document key one transaction holds the role change, the candidates it closes, its audit and (back to a canon
 * source) the queued extraction row, so they succeed or fail together; the job starts once it has committed. A document that
 * fails is reported (`outcome: 'failed'`, a plain `reason`) and the others still switch: the call never fails half-way. */
export function setDocumentRoles(docs: DocumentRow[], role: DocumentRole) {
  const db = useDb()
  const switchId = newId('rsw')
  const { user } = access()
  const at = now()
  const rationale = roleClosedRationale(user.name, at)
  const out: RoleResult[] = []
  let closedTotal = 0
  for (const d of docs) {
    const from = roleOf(d)
    if (from === role && !(role === 'canon' && unfinishedSwitch(d))) continue
    try {
      const r = tx(() => {
        // Read again inside the transaction: the latest version and its role as they are now.
        const latest = latestDocument(d.filename)!
        const now0 = roleOf(latest)
        const resume = now0 === role && role === 'canon' && unfinishedSwitch(latest)
        if (now0 === role && !resume) return null
        let closed = 0
        let kept = 0
        let plan: 'queue' | 'after' | 'running' | null = null
        let extraction: RoleResult['extraction']
        if (!resume) {
          db.prepare('update documents set role = ? where project_id = ? and filename = ?').run(role, pid(), d.filename)
          if (role === 'reference') {
            const pendingBefore = citing([d.filename], 'pending')
            const close = db.prepare(`update facts set status = 'rejected', decided_at = ?, rationale = ?, decided_by = ?, decided_token = null, role_closed = ?
              where id = ? and status = 'pending'`)
            for (const f of closable([d.filename])) {
              if (!close.run(at, rationale, user.id, switchId, f.id).changes) continue
              audit('candidate.role_closed', 'fact', f.id, { switch_id: switchId, document_id: latest.id, filename: latest.name, title: latest.title, statement: f.statement, rationale })
              closed++
            }
            kept = pendingBefore - closed
          }
          audit('document.role_set', 'document', latest.id, {
            switch_id: switchId, filename: latest.name, title: latest.title, folder: folderPath(latest.folder_id), version: latest.version, from: now0, to: role,
            ...(role === 'reference' ? { closed, kept_pending: kept, canon_citing: citing([d.filename], 'canon') } : { reextract: true }),
          })
        }
        if (role === 'canon') {
          // Back to a canon source: the latest version is read again. A job of it still running here either hasn't stored yet
          // (queued, reading: it stores now that the document is a canon source again) or stored before the switch to reference
          // closed its candidates (critic: read again once it ends). Otherwise the queued row is written in this transaction.
          const row = db.prepare('select status, queued_at from extractions where document_id = ? and project_id = ?').get(latest.id, pid()) as { status: string, queued_at: string } | undefined
          const running = !!row && extractionInFlight(latest.id) && (EXTRACTION_ACTIVE as readonly string[]).includes(row.status)
          if (running && row!.status !== 'critic') { plan = 'running'; extraction = { status: row!.status, queued_at: row!.queued_at } }
          else if (running) { plan = 'after'; extraction = { status: row!.status, queued_at: row!.queued_at } }
          else { plan = 'queue'; extraction = { status: 'queued', queued_at: markExtractionQueued(latest.id) } }
        }
        return { latest, closed, plan, extraction, resume }
      })
      if (!r) continue
      const doc = { ...r.latest, folder: folderPath(r.latest.folder_id) }
      if (r.plan === 'queue') startQueuedExtraction(doc, true)
      if (r.plan === 'after' && !extractAfterCurrent(doc, true)) startQueuedExtraction(doc, true) // it ended in between
      closedTotal += r.closed
      out.push({
        id: r.latest.id, title: r.latest.title, from, to: role, closed: r.closed, extraction: r.extraction,
        outcome: role === 'reference' ? 'switched' : r.resume ? 'resumed' : r.plan === 'after' ? 'queued_after_current' : r.plan === 'running' ? 'already_running' : 'queued',
      })
    } catch (e) {
      console.error('[document-role] switch failed', d.id, e)
      out.push({ id: d.id, title: d.title, from, to: role, closed: 0, outcome: 'failed', reason: plainOf(e) })
    }
  }
  const done = out.filter(o => o.outcome !== 'failed')
  return { switch_id: done.length ? switchId : null, role, documents: done.length, failed: out.length - done.length, closed: closedTotal, changed: out }
}
