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
// The switch (POST /api/library/type, editor+; POST /api/library/role is its web-only alias) is one transaction per
// document key, audited document.type_set, and, when the role changes with the type, document.role_set:
// - to reference: every PENDING candidate citing any version of the document, with no verified citation in a canon-source
//   document, is rejected with facts.role_closed = the switch id, rationale "Source set to Notes|Research by <name> on <date>",
//   decided_by = the person, audited candidate.role_closed; reopenable (POST /api/facts/<id>/reopen). Canon citing it stays canon.
// - to canon: the latest version is extracted again in the background (the extraction slots, like a re-extract): a candidate
//   equal to canon is merged, one a role switch closed is made fresh, a person's rejection stands (extractInto).
//   Only while the project's auto_extract is on (c203): with it off the switch reads nothing (outcome `switched`, `read: false`),
//   its document.role_set says `reextract: 'off'`, and such a switch is never half-done, whatever the setting is later. The
//   person reads it when they choose (Re-extract, Create entity).
import type { DocumentRole } from '../../shared/utils/document-role'
import { DOCUMENT_TYPES, WORK_STATES, defaultDocumentType, isDocumentType, isWorkState, roleOfType, workStateFor, typeLabel, isWorldKind, type WorldKind, type LibraryType, type WorkState } from '../../shared/utils/document-type'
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

/** The latest switch of this version's document, when it was to a canon source made with the project's auto_extract off (c203:
 * `reextract: 'off'` in its document.role_set): that switch's time; else null. Such a switch never makes the AI read the document,
 * so every automatic read of it asks this first: a re-read armed before it (extractAfterCurrent), a job queued before it (run(),
 * extractInto's storing transaction), a waiting calendar suggestion (calendar-suggest.ts). Read from what the switch recorded,
 * never from the setting now. */
export function offSwitchAt(documentId: string): string | null {
  const last = useDb().prepare(`select a.created_at, a.detail from audit_events a join documents v on v.id = a.target_id
    where a.project_id = ? and a.event_type = 'document.role_set' and v.project_id = a.project_id
      and v.filename = (select filename from documents where id = ? and project_id = ?) order by a.rowid desc limit 1`).get(pid(), documentId, pid()) as { created_at: string, detail: string } | undefined
  if (!last) return null
  const detail = JSON.parse(last.detail) as { to?: string, reextract?: unknown }
  return detail.to === 'canon' && detail.reextract === 'off' ? last.created_at : null
}
/** A job queued before such a switch is not run (extractions.ts): no model call, or nothing stored; its row reads `not_run`. */
export const NOT_READ = 'NOT_READ'
export const notReadRefusal = () => createError({ statusCode: 409, statusMessage: NOT_READ, message: 'Not read: the document’s type changed and AI doesn’t read it now.', data: { code: NOT_READ } })
/** Whether a switch with auto_extract off came at or after a job of this version was queued. */
export const offSwitchSince = (documentId: string, queuedAt: string) => { const at = offSwitchAt(documentId); return !!at && at >= queuedAt }

/** AI review doesn't read a reference source (Research or Notes). */
export function referenceRefusal(title: string, documentId?: string) {
  const d = documentId ? useDb().prepare('select type, role, kind, name from documents where id = ? and project_id = ?').get(documentId, pid()) as Pick<DocumentRow, 'role' | 'kind' | 'name' | 'type'> | undefined : undefined
  const label = d ? typeLabel(typeOfRow(d), access().project.medium) : 'Notes or Research'
  return fail(409, 'DOCUMENT_IS_REFERENCE', `“${title}” is in ${label}, a reference source, so AI review doesn’t read it. Change its type to ${typeLabel({ type: 'works' }, access().project.medium)} or World in the Library first.`)
}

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

const roleOf = (d: DocumentRow): DocumentRole => roleOfType(typeOfRow(d).type)

// A canon source whose switch back from reference didn't get read (half-done): setting it as a canon source again reads it.
// Only the version the last switch was made on can be half-done: a newer version was read by its own import, so it is done.
// Half-done = the latest document.role_set of the document says canon, names this version, no job of it runs here, and
// - no extraction of it was queued since the switch (a switch made before role change and queueing shared one transaction), or
// - the job that was reading when the switch landed didn't finish after it, or
// - the extraction queued by the switch failed (interrupted by a restart, never started, refused) with nothing of it pending.
// A switch made while the project's auto_extract was off (`reextract: 'off'` in its document.role_set, c203) meant no read, so it
// is never half-done: decided from what the switch recorded, never from the setting as it is now.
function unfinishedSwitch(d: DocumentRow) {
  if (roleOf(d) !== 'canon' || extractionInFlight(d.id)) return false
  const db = useDb()
  const last = db.prepare(`select a.target_id, a.created_at, a.detail from audit_events a join documents v on v.id = a.target_id
    where a.project_id = ? and a.event_type = 'document.role_set' and v.project_id = a.project_id and v.filename = ? order by a.rowid desc limit 1`).get(pid(), d.filename) as { target_id: string, created_at: string, detail: string } | undefined
  if (!last || last.target_id !== d.id) return false
  const detail = JSON.parse(last.detail) as { to?: string, reextract?: unknown }
  if (detail.to !== 'canon' || detail.reextract === 'off') return false
  const x = db.prepare('select status, queued_at, ended_at from extractions where document_id = ? and project_id = ?').get(d.id, pid()) as { status: string, queued_at: string, ended_at: string | null } | undefined
  if (!x) return true
  if (x.queued_at < last.created_at) return !(x.status === 'done' && (x.ended_at ?? '') >= last.created_at)
  if (x.status !== 'failed') return false
  const pending = db.prepare(`select 1 from facts f join evidence e on e.fact_id = f.id where f.project_id = ? and f.status = 'pending' and e.document_id = ? limit 1`).get(pid(), d.id)
  return !pending
}

// ---------------------------------------------------------------- Library types (card c180)
// POST /api/library/type changes the type and state through setDocumentTypes. Only a person can close candidates. Every path
// that stores a document (importDocument for uploads, manuscript chapters, /write Save, MCP import/write and ct_draft save,
// recordings and sample loads; research promote; the guest copy copies the rows) gives it exactly one type:
// - a new version keeps its document's type and state;
// - MCP uses the chosen type, else the folder's shared type, else Notes;
// - otherwise the person's choice, else defaultDocumentType (the existing-data mapping, from the legacy role and the kind).
// The role (c168) follows the type (roleOfType): a switch that moves a document between canon (works, world) and reference
// (research, notes) runs c168's switch with its side effects (closing pending candidates, reading the document again) and its
// document.role_set audit; every switch is audited document.type_set.

export interface TypeTarget { type: LibraryType, work_state: WorkState | null, kind: string, person?: boolean }

export function cleanWorldKind(v: unknown, type: LibraryType | undefined): WorldKind | null | undefined {
  if (v === undefined) return undefined
  if (type !== 'world' || (v !== null && !isWorldKind(v))) throw fail(400, 'BAD_KIND', 'Only World documents can have a label. Choose Lore, Character, Location, Quest, Dialogue or Other.')
  return v
}

/** A type from a request: undefined when not given; 400 BAD_TYPE otherwise. */
export function cleanType(v: unknown): LibraryType | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (!isDocumentType(v)) throw fail(400, 'BAD_TYPE', `type must be one of ${DOCUMENT_TYPES.join(', ')}.`)
  return v
}
/** A Works state from a request: undefined when not given; 400 BAD_WORK_STATE otherwise, and for any type but works. */
export function cleanWorkState(v: unknown, type: LibraryType | undefined): WorkState | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (!isWorkState(v)) throw fail(400, 'BAD_WORK_STATE', `work_state must be one of ${WORK_STATES.join(', ')}.`)
  if (type && type !== 'works') throw fail(400, 'BAD_WORK_STATE', 'Only story text and recordings have a state (draft, finished or published).')
  return v
}
export const legacyRoleRefusal = () => fail(403, 'LEGACY_ROLE', 'Choose a document type instead of a role. Use ct_library set_type for existing documents.')

/** A document row's type and state as stored (a row from before the column reads as the existing-data mapping would set it). */
export function typeOfRow(d: Pick<DocumentRow, 'role' | 'kind' | 'name'> & { type?: string | null, work_state?: string | null }): TypeTarget {
  const type = isDocumentType(d.type) ? d.type : defaultDocumentType(d.role === 'reference' ? 'reference' : 'canon', d.kind, d.name)
  return { type, kind: d.kind, work_state: workStateFor(type, isWorkState(d.work_state) ? d.work_state : null) }
}

// A switch target per document: the type route names one for every document; the role alias (POST /api/library/role) keeps a
// document's type when its role already matches, else canon = works for a scene-like kind (else world), reference = notes.
type Target = (d: DocumentRow) => TypeTarget
export const typeTarget = (type: LibraryType, state?: WorkState, worldKind?: WorldKind | null): Target => (d) => {
  const cur = typeOfRow(d)
  const recording = d.kind === 'recording' || d.origin === 'recording'
  // Works without a named state keeps a Works document's own state (moving World → Works starts it as a draft).
  // World with kind omitted keeps each document's label; kind: null clears it to neutral scene (a recording keeps recording).
  const kind = type === 'works'
    ? (recording ? 'recording' : 'scene')
    : type === 'world' && worldKind !== undefined
      ? (worldKind ?? (recording ? 'recording' : 'scene'))
      : d.kind
  return { type, kind, work_state: workStateFor(type, state ?? cur.work_state), person: type === 'works' || worldKind !== undefined }
}
export const roleTarget = (role: DocumentRole): Target => (d) => {
  const cur = typeOfRow(d)
  if (roleOfType(cur.type) === role) return cur
  const type = defaultDocumentType(role, d.kind, d.name)
  return { type, kind: d.kind, work_state: workStateFor(type) }
}
const visibleWorldLabel = (t: TypeTarget) => (t.type === 'world' && isWorldKind(t.kind) ? t.kind : null)
// Compare what a person can see: type, state, recording or not, and World label (any non-label kind = no label).
// A hidden old kind (e.g. a Works document stored with kind lore) counts as unchanged for a no-op switch, while a real state
// change still tidies the kind.
const same = (a: TypeTarget, b: TypeTarget) =>
  a.type === b.type
  && a.work_state === b.work_state
  && (a.kind === 'recording') === (b.kind === 'recording')
  && visibleWorldLabel(a) === visibleWorldLabel(b)
const labelOnly = (a: TypeTarget, b: TypeTarget) => a.type === 'world' && b.type === 'world' && visibleWorldLabel(a) !== visibleWorldLabel(b)

const isPublishing = (cur: TypeTarget, to: TypeTarget) => !isPublishedSource(cur) && isPublishedSource(to)
const isUnpublishing = (cur: TypeTarget, to: TypeTarget) =>
  cur.type === 'works' && cur.work_state === 'published' && (to.type !== 'works' || to.work_state !== 'published')

/** What a switch would do, for the confirm step: nothing changes. Counts as c168's role preview, plus the type changes and
 * the facts publishing doesn't protect yet and unpublishing protection counts. */
export function typePreview(docs: DocumentRow[], target: Target) {
  const plan = docs.map(d => ({ d, cur: typeOfRow(d), to: target(d) }))
  const changing = plan.filter(p => !same(p.cur, p.to))
  const toRef = changing.filter(p => roleOfType(p.cur.type) === 'canon' && roleOfType(p.to.type) === 'reference').map(p => p.d.filename)
  const toCanon = changing.filter(p => roleOfType(p.cur.type) === 'reference' && roleOfType(p.to.type) === 'canon')
  const unpubKeys = changing.filter(p => isUnpublishing(p.cur, p.to)).map(p => p.d.filename)
  // The project's auto_extract (c203): off = a switch to a canon source reads nothing, and nothing half-done is picked up.
  const reads = autoExtractOn(pid())
  // Half-done (c168): a canon source whose switch back never got read is read now, unless only a World label changes.
  const resuming = reads ? plan.filter(p => !labelOnly(p.cur, p.to) && roleOfType(p.to.type) === 'canon' && roleOfType(p.cur.type) === 'canon' && unfinishedSwitch(p.d)).length : 0
  const resumingSame = reads ? plan.filter(p => same(p.cur, p.to) && roleOfType(p.to.type) === 'canon' && unfinishedSwitch(p.d)).length : 0
  const closing = toRef.length ? closable(toRef).length : 0
  const types = Object.fromEntries(DOCUMENT_TYPES.map(t => [t, changing.filter(p => p.to.type === t).length])) as Record<LibraryType, number>
  return {
    documents: docs.length, changing: changing.length + resumingSame, unchanged: docs.length - changing.length - resumingSame, resuming,
    // the documents moving to each type, and those whose role (what AI review reads) changes with it
    types, role_changing: toRef.length + toCanon.length,
    // to reference (research / notes): pending candidates closed / staying (a verified citation in another canon source), canon citing them (stays canon)
    closing, keeping: toRef.length ? citing(toRef, 'pending') - closing : 0, canon_citing: toRef.length ? citing(toRef, 'canon') : 0,
    // to canon (works / world): documents the AI reads again; with auto_extract off, documents that become canon sources unread
    reading: reads ? toCanon.length + resuming : 0, not_read: reads ? 0 : toCanon.length,
    // unpublishing: published Works moving to any other state or type, and canon facts losing their published protection
    unpublishing: unpubKeys.length, unprotecting_facts: unpubKeys.length ? unprotectingFactCount(unpubKeys) : 0,
    // publishing: canon facts changed before it, with no quote from these texts yet, so publishing doesn't lock them (never blocks it)
    unquoted_facts: unquotedFacts(changing.filter(p => isPublishing(p.cur, p.to)).map(p => p.d.filename)).length,
  }
}

type Outcome = 'switched' | 'queued' | 'queued_after_current' | 'already_running' | 'resumed' | 'failed'
interface TypeResult {
  id: string, title: string
  from: DocumentRole, to: DocumentRole // the role before and after (c168's shape; the same when only the type or state changed)
  type_from: LibraryType, type_to: LibraryType, state_from: WorkState | null, state_to: WorkState | null, kind_from: string, kind_to: string
  outcome: Outcome, closed: number, extraction?: { status: string, queued_at: string }, reason?: string
  read?: boolean // the AI reads (or is reading) the latest version because of this switch; false with auto_extract off (c203)
}

export const closesCandidatesReason = (docs: number, type: LibraryType, closing: number) =>
  `Changing ${docs === 1 ? 'it' : 'them'} to ${typeLabel({ type })} would close ${closing} candidate${closing === 1 ? '' : 's'} waiting for review; a person does that in CanonTracker.`

export const unpublishConfirmError = (unpublishing: number, unprotectingFacts: number) =>
  createError({
    statusCode: 409,
    statusMessage: 'UNPUBLISH_CONFIRM',
    message: `Unpublishing ${unpublishing === 1 ? 'this document' : `${unpublishing} documents`} removes published protection from ${unprotectingFacts === 1 ? '1 canon fact' : `${unprotectingFacts} canon facts`}. Add a short reason (up to 500 characters) and confirm that you want to unpublish.`,
    data: { code: 'UNPUBLISH_CONFIRM', unpublishing, unprotecting_facts: unprotectingFacts },
  })

/** Validates unpublishing confirmation on a request body: returns the trimmed reason (1..500 chars) when unpublishing is
 * confirmed, or throws 409 UNPUBLISH_CONFIRM (or 403 FORBIDDEN for MCP) before anything is changed. */
export function checkUnpublishConfirm(event: Parameters<typeof requireHuman>[0], preview: { unpublishing: number, unprotecting_facts: number }, body: { unpublish?: unknown, reason?: unknown }): string | undefined {
  if (!preview.unpublishing) return undefined
  requireHuman(event, 'UNPUBLISH_HUMAN_ONLY', 'Unpublishing a document is a decision a person makes in CanonTracker, not through an agent.')
  const reason = typeof body.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim() : ''
  if (body.unpublish !== true || !reason || reason.length > 500) {
    throw unpublishConfirmError(preview.unpublishing, preview.unprotecting_facts)
  }
  return reason
}

/** The switch. Per document key one transaction holds the type, state and role change, the candidates a move to reference closes,
 * the audit (document.type_set; document.role_set when the role changes; document.unpublished when leaving published) and (a move back to a canon source) the queued
 * extraction row, so they succeed or fail together; the job starts once it has committed. A document that fails is reported
 * (`outcome: 'failed'`, a plain `reason`) and the others still switch: the call never fails half-way. With `refuseClose` (agents),
 * a document whose switch would close a waiting candidate is refused inside its transaction before anything is written.
 * Unpublishing without `unpublishReason` (or for an agent) throws immediately so nothing is modified. */
export function setDocumentTypes(docs: DocumentRow[], target: Target, opts: { via?: 'role', refuseClose?: boolean, refuseUnpublish?: boolean, unpublishReason?: string } = {}) {
  const db = useDb()
  const switchId = newId(opts.via === 'role' ? 'rsw' : 'tsw')
  const { user } = access()
  const at = now()
  const out: TypeResult[] = []
  let closedTotal = 0
  for (const d of docs) {
    const cur = typeOfRow(d)
    const want = target(d)
    if (same(cur, want) && !(roleOfType(want.type) === 'canon' && autoExtractOn(pid()) && unfinishedSwitch(d))) continue
    try {
      const r = tx(() => {
        // Read again inside the transaction: the latest version, its type and role as they are now.
        const latest = latestDocument(d.filename)!
        const now0 = typeOfRow(latest)
        const to = target(latest)
        const roleFrom = roleOfType(now0.type)
        const role = roleOfType(to.type)
        const typeChanges = !same(now0, to)
        const roleChanges = roleFrom !== role
        const unpub = typeChanges && isUnpublishing(now0, to)
        if (unpub) {
          if (opts.refuseUnpublish) throw fail(403, 'FORBIDDEN', 'Unpublishing a document is a decision a person makes in CanonTracker, not through an agent.')
          if (!opts.unpublishReason) throw unpublishConfirmError(1, unprotectingFactCount([d.filename]))
        }
        // The project's auto_extract as it is at this switch (c203): off = nothing is read, and the switch says so in its audit.
        const reads = autoExtractOn(pid())
        const resume = reads && !labelOnly(now0, to) && !roleChanges && role === 'canon' && unfinishedSwitch(latest)
        if (!typeChanges && !resume) return null
        const toClose = typeChanges && roleChanges && role === 'reference' ? closable([d.filename]) : []
        if (opts.refuseClose && toClose.length)
          throw fail(403, 'TYPE_CHANGE_CLOSES_CANDIDATES', closesCandidatesReason(1, to.type, toClose.length))
        const unprotected = unpub ? unprotectingFactCount([d.filename]) : 0
        let closed = 0
        let kept = 0
        let plan: 'queue' | 'after' | 'running' | null = null
        let extraction: TypeResult['extraction']
        if (typeChanges) {
          db.prepare(`update documents set type = ?, work_state = ?, role = ?, kind = ?,
            kind_source = case when ? then 'person' else kind_source end where project_id = ? and filename = ?`)
            .run(to.type, to.work_state, role, to.kind, Number(!!to.person), pid(), d.filename)
          if (roleChanges && role === 'reference') {
            const rationale = roleClosedRationale(user.name, at, to.type === 'research' ? 'research' : 'notes')
            const pendingBefore = citing([d.filename], 'pending')
            const close = db.prepare(`update facts set status = 'rejected', decided_at = ?, rationale = ?, decided_by = ?, decided_token = null, role_closed = ?
              where id = ? and status = 'pending'`)
            for (const f of toClose) {
              if (!close.run(at, rationale, user.id, switchId, f.id).changes) continue
              audit('candidate.role_closed', 'fact', f.id, { switch_id: switchId, document_id: latest.id, filename: latest.name, title: latest.title, statement: f.statement, rationale })
              closed++
            }
            kept = pendingBefore - closed
          }
          const where = { switch_id: switchId, filename: latest.name, title: latest.title, folder: folderPath(latest.folder_id), version: latest.version }
          audit('document.type_set', 'document', latest.id, {
            ...where, kind_from: now0.kind, kind_to: to.kind, type_from: now0.type, type_to: to.type, state_from: now0.work_state, state_to: to.work_state, role_from: roleFrom, role_to: role, ...(opts.via && { via: opts.via }),
            ...(roleChanges && role === 'canon' && !reads && { reextract: 'off' }),
          })
          if (unpub) {
            audit('document.unpublished', 'document', latest.id, {
              ...where, type_to: to.type, state_to: to.work_state, reason: opts.unpublishReason, unprotected_facts: unprotected,
            })
          }
          if (roleChanges) {
            audit('document.role_set', 'document', latest.id, {
              ...where, from: roleFrom, to: role,
              ...(role === 'reference' ? { closed, kept_pending: kept, canon_citing: citing([d.filename], 'canon') } : { reextract: reads ? true : 'off' }),
            })
          }
        }
        if (reads && role === 'canon' && (roleChanges || resume)) {
          // Back to a canon source: the latest version is read again. A job of it still running here either hasn't stored yet
          // (queued, reading: it stores now that the document is a canon source again) or stored before the switch to reference
          // closed its candidates (critic: read again once it ends). Otherwise the queued row is written in this transaction.
          const row = db.prepare('select status, queued_at from extractions where document_id = ? and project_id = ?').get(latest.id, pid()) as { status: string, queued_at: string } | undefined
          const running = !!row && extractionInFlight(latest.id) && (EXTRACTION_ACTIVE as readonly string[]).includes(row.status)
          if (running && row!.status !== 'critic') { plan = 'running'; extraction = { status: row!.status, queued_at: row!.queued_at } }
          else if (running) { plan = 'after'; extraction = { status: row!.status, queued_at: row!.queued_at } }
          else { plan = 'queue'; extraction = { status: 'queued', queued_at: markExtractionQueued(latest.id) } }
        }
        return { latest, now0, to, roleFrom, role, roleChanges, closed, plan, extraction, resume }
      })
      if (!r) continue
      const doc = { ...r.latest, kind: r.to.kind, type: r.to.type, work_state: r.to.work_state, role: r.role, folder: folderPath(r.latest.folder_id) }
      if (r.plan === 'queue') startQueuedExtraction(doc, true)
      if (r.plan === 'after' && !extractAfterCurrent(doc, true)) startQueuedExtraction(doc, true) // it ended in between
      closedTotal += r.closed
      out.push({
        id: r.latest.id, title: r.latest.title, from: r.roleFrom, to: r.role, type_from: r.now0.type, type_to: r.to.type, state_from: r.now0.work_state, state_to: r.to.work_state,
        kind_from: r.now0.kind, kind_to: r.to.kind, closed: r.closed, extraction: r.extraction, read: !!r.plan,
        outcome: !r.plan ? 'switched' : r.resume ? 'resumed' : r.plan === 'after' ? 'queued_after_current' : r.plan === 'running' ? 'already_running' : 'queued',
      })
    } catch (e) {
      const code = (e as { statusMessage?: string })?.statusMessage
      if (code === 'UNPUBLISH_CONFIRM' || code === 'FORBIDDEN') throw e
      if (code !== 'TYPE_CHANGE_CLOSES_CANDIDATES') console.error('[document-type] switch failed', d.id, e)
      const t = target(d)
      out.push({ id: d.id, title: d.title, from: roleOfType(cur.type), to: roleOfType(t.type), type_from: cur.type, type_to: t.type, state_from: cur.work_state, state_to: t.work_state, kind_from: cur.kind, kind_to: t.kind, closed: 0, outcome: 'failed', reason: plainOf(e) })
    }
  }
  const done = out.filter(o => o.outcome !== 'failed')
  return { switch_id: done.length ? switchId : null, documents: done.length, failed: out.length - done.length, closed: closedTotal, changed: out }
}

/** c168's role preview, through the type switch (POST /api/library/role is an alias of the type route). */
export function rolePreview(docs: DocumentRow[], role: DocumentRole) {
  return { role, ...typePreview(docs, roleTarget(role)) }
}
/** c168's role switch: canon = works for a scene-like kind (else world), reference = notes; a document whose role already
 * matches keeps its type. */
export function setDocumentRoles(docs: DocumentRow[], role: DocumentRole, opts: { unpublishReason?: string } = {}) {
  return { role, ...setDocumentTypes(docs, roleTarget(role), { via: 'role', unpublishReason: opts.unpublishReason }) }
}
