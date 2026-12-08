import { existsSync } from 'node:fs'
import type { Access, ProjectRow } from './access'
import type { AdminCtx } from './admin-users'
import { WALLET_CODES } from './wallet'

// Re-run review (card c139): a project's review queue built again from its sources as they are now. Started by a named person,
// never by an agent: the studio owner in the web app (POST /api/projects/<id>/rerun-review) or the operator's admin token on the
// ops surface (/api/ops/rerun-review, ops MCP rerun_review). Never on the project /mcp.
//
// 1. In one transaction: every PENDING candidate of the project is closed (status rejected, rationale "Closed by a review re-run
//    started by <name> on <date>", facts.rerun_closed = the run; decided_by = the person, or null for an admin token, whose name the
//    audit carries as the system rejections of a newer version do), audited candidate.rerun_closed, reopenable (POST /api/facts/<id>/reopen).
//    Canon, rejected and superseded facts are not touched.
// 2. In the background: extraction again over the LATEST version of every canon-source document (reference ones are skipped), through the same three extraction slots as
//    uploads (extractForRerun, server/utils/extractions.ts), so a 400-document project never has more than three model calls at once,
//    with nextTurn() between documents. Extraction writes in the project's language with today's version rules (extractInto).
//    - A candidate equal to accepted canon is not made (extractInto's `existing`): counted as merged with canon.
//    - A candidate equal to one this re-run (or an earlier one) closed is made fresh: closing was not a decision on its merits, and
//      a fresh candidate cites the latest version with its own verified quote, where the closed one may cite an older version.
//    - A new candidate the deterministic rules say contradicts accepted canon (dryRunRules, the rules a conflict scan and c137's
//      check on accept use) is counted, with its id, under conflicts. It stays a pending candidate: conflict rows exist only
//      between canon facts (exports and share pages print open conflicts), so it becomes a conflict when a person accepts it
//      (at once against older versions of its document, conflictsWithOlderVersions; else at the next scan).
// 3. Progress: one review_reruns row per run and one review_rerun_docs row per document. A wallet refusal stops the
//    run (status stopped, the documents not read stay waiting; Resume reads them, nothing is closed again). A restart marks a
//    running run failed (db.ts); Resume works the same way. A second start while one runs is 409 RERUN_RUNNING.
const PARALLEL = 3 // documents in flight per run; the extraction slots (MAX_RUNNING) still cap the whole process at three
const BUSY_RETRIES = 60 // a document refused only because running calls hold the balance is tried again, up to this many times
const BUSY_WAIT_MS = 2000
const PROBE_HOLD_MAX_MS = 30_000
const fail = (statusCode: number, code: string, message: string) => createError({ statusCode, statusMessage: code, message, data: { code } })

// Test seam, never set in a deployment: while the file named in CANONTRACKER_PROBE_RERUN_HOLD exists, drive() pauses before
// reading documents so a probe can assert 409 RERUN_RUNNING deterministically instead of racing a ~110 ms recorded-mode re-run.
// Ignored in live mode and whenever NODE_ENV=production unless CANONTRACKER_PROBE=1 is set too (matches server/utils/page-fetch.ts).
function probeRerunHold() {
  const file = process.env.CANONTRACKER_PROBE_RERUN_HOLD
  if (!file || isLiveMode() || (process.env.NODE_ENV === 'production' && process.env.CANONTRACKER_PROBE !== '1')) return null
  return file
}

export interface RerunStarter {
  /** The person who started it (web), or null for an operator's admin token. */
  user: { id: string, name: string, email: string } | null
  /** Shown in the rationale and audit: the person's name, or the admin token's name. */
  name: string
  via: 'web' | 'api' | 'mcp'
}
interface RunRow { id: string, project_id: string, status: 'running' | 'done' | 'stopped' | 'failed', started_by: string | null, started_by_name: string, via: string, started_at: string, resumed_at: string | null, ended_at: string | null, closed: number, error: string | null, error_code: string | null }
interface DocRow { document_key: string, status: 'waiting' | 'reading' | 'done' | 'failed', document_id: string | null, version: number | null, created: number, merged: number, conflicts: number, conflict_fact_ids: string, error: string | null, stored: number, created_ids: string }
interface LatestDoc { id: string, filename: string, name: string, title: string, content: string, version: number, folder_id: string | null, role?: string }

// Canon sources only: a reference document is never read by AI review (server/utils/document-role.ts); the estimate counts them as skipped.
const latestDocs = (projectId: string, role = 'canon') => useDb().prepare(`select d.id, d.filename, d.name, d.title, d.content, d.version, d.folder_id from documents d
  where d.project_id = ?1 and d.role = ?2 and d.version = (select max(version) from documents x where x.project_id = ?1 and x.filename = d.filename) order by d.rowid`).all(projectId, role) as unknown as LatestDoc[]
const latestOf = (projectId: string, key: string) => useDb().prepare(`select id, filename, name, title, content, version, folder_id, role from documents
  where project_id = ? and filename = ? order by version desc limit 1`).get(projectId, key) as unknown as LatestDoc | undefined
const words = (s: string) => s.split(/\s+/).filter(Boolean).length

/** What a re-run would read and close, for the confirm step: latest versions, their words, the open candidates it closes. */
export async function rerunEstimate(projectId: string) {
  const db = useDb()
  const docs = latestDocs(projectId)
  const count = (status: string) => (db.prepare('select count(*) n from facts where project_id = ? and status = ?').get(projectId, status) as { n: number }).n
  const model = modelInfo()
  // Recorded mode replays the samples' own texts only: a document without a recording would read as nothing.
  let notRecorded = 0
  if (model.mode === 'mock') for (const d of docs) if (!(await hasRecordedExtraction(d.content))) notRecorded++
  return {
    documents: docs.length, words: docs.reduce((n, d) => n + words(d.content), 0), pending: count('pending'), canon: count('canon'),
    model_mode: model.mode, not_recorded: notRecorded, reference: latestDocs(projectId, 'reference').length,
  }
}

const runRow = (id: string) => useDb().prepare('select * from review_reruns where id = ?').get(id) as unknown as RunRow | undefined
const latestRun = (projectId: string) => useDb().prepare('select * from review_reruns where project_id = ? order by started_at desc, rowid desc limit 1').get(projectId) as unknown as RunRow | undefined

/** A run as the owner page and the ops tools read it. */
export function rerunView(r: RunRow) {
  const docs = useDb().prepare('select * from review_rerun_docs where run_id = ? order by rowid').all(r.id) as unknown as DocRow[]
  const by = (s: DocRow['status']) => docs.filter(d => d.status === s).length
  const sum = (k: 'created' | 'merged' | 'conflicts') => docs.reduce((n, d) => n + d[k], 0)
  const remaining = docs.filter(d => d.status === 'waiting' || d.status === 'failed').length
  return {
    id: r.id, status: r.status, started_by: r.started_by_name, via: r.via, started_at: r.started_at, resumed_at: r.resumed_at, ended_at: r.ended_at,
    documents: { total: docs.length, done: by('done'), failed: by('failed'), reading: by('reading'), waiting: by('waiting') },
    closed: r.closed, created: sum('created'), merged: sum('merged'), conflicts: sum('conflicts'),
    conflict_fact_ids: docs.flatMap(d => JSON.parse(d.conflict_fact_ids) as string[]),
    failed_documents: docs.filter(d => d.status === 'failed').slice(0, 50).map(d => ({ document: d.document_key, error: d.error })),
    error: r.error, error_code: r.error_code,
    resumable: r.status !== 'running' && remaining > 0,
  }
}
export type RerunView = ReturnType<typeof rerunView>

export async function rerunStatus(projectId: string) {
  const r = latestRun(projectId)
  return { project_id: projectId, estimate: await rerunEstimate(projectId), run: r ? rerunView(r) : null }
}

/**
 * Starts a re-run (or, with `resume`, reads the documents the last run left waiting or failed). Closes the open candidates first,
 * in one transaction, then answers while the documents are read in the background. Refusals: 409 RERUN_RUNNING (one at a time
 * per project), 409 NOTHING_TO_RESUME, 409 NO_DOCUMENTS, 409 MODEL_OFFLINE (recorded mode and a document it has no recording for),
 * and the wallet's own 402/503 refusal when the studio can't pay for a model call now (checked before anything is closed).
 */
export async function startRerun(project: ProjectRow, starter: RerunStarter, resume = false) {
  const db = useDb()
  const running = db.prepare(`select id from review_reruns where project_id = ? and status = 'running'`).get(project.id)
  if (running) throw fail(409, 'RERUN_RUNNING', 'A review re-run is already running in this project. Wait for it to finish.')
  const studio = db.prepare('select id, name from studios where id = ?').get(project.studio_id) as { id: string, name: string }
  // An admin token acts as the system: extraction's own audit rows and model calls carry 'system', never a person who didn't act.
  const a: Access = { user: starter.user ?? { id: SYSTEM_ACTOR, name: starter.name, email: '' }, project, studio, role: 'owner' }
  const last = latestRun(project.id)
  if (resume && !(last && rerunView(last).resumable)) throw fail(409, 'NOTHING_TO_RESUME', 'There is no stopped re-run with documents left to read.')
  const estimate = await rerunEstimate(project.id)
  if (!resume && !estimate.documents) throw fail(409, 'NO_DOCUMENTS', estimate.reference ? 'This project has no canon sources to read: every source is set to reference.' : 'This project has no sources to read yet.')
  if (estimate.not_recorded) throw fail(409, 'MODEL_OFFLINE', `Re-running review needs the live AI model: ${estimate.not_recorded} of ${estimate.documents} sources can’t be read here.`)
  // Nothing is closed while the studio can't pay for the first model call (the wallet's own refusal, 402 or 503).
  const model = modelInfo()
  await refreshIfUnpriced(model.id, studio.id, { input_chars: 4 })
  settleCall(holdForCall('extract', model.id, { input_chars: 4 }, { studio_id: studio.id, user_id: a.user.id }), null, model.id,
    { input_tokens: 0, output_tokens: 0, units: null, unit_kind: 'tokens', source: 'none', missing: false })

  const runId = resume ? last!.id : newId('rrr')
  await runInProject(a, () => tx(() => {
    // The binding check: inside `begin immediate`, so two requests (or two server processes) can't both start one. The partial
    // unique index review_reruns_one_running (db.ts) refuses a second running row even so.
    if (db.prepare(`select 1 from review_reruns where project_id = ? and status = 'running'`).get(project.id))
      throw fail(409, 'RERUN_RUNNING', 'A review re-run is already running in this project. Wait for it to finish.')
    if (resume) {
      if (latestRun(project.id)?.id !== runId) throw fail(409, 'NOTHING_TO_RESUME', 'A newer re-run has started since. There is nothing to resume.')
      db.prepare(`update review_reruns set status = 'running', resumed_at = ?, ended_at = null, error = null, error_code = null where id = ?`).run(now(), runId)
      db.prepare(`update review_rerun_docs set status = 'waiting', error = null where run_id = ? and status in ('failed', 'reading')`).run(runId)
      audit('review.rerun_resumed', 'project', project.id, { run_id: runId, started_by: starter.name, via: starter.via })
      return
    }
    const at = now()
    db.prepare(`insert into review_reruns (id, project_id, status, started_by, started_by_name, via, started_at, closed) values (?, ?, 'running', ?, ?, ?, ?, 0)`)
      .run(runId, project.id, starter.user?.id ?? null, starter.name, starter.via, at)
    const addDoc = db.prepare(`insert into review_rerun_docs (run_id, document_key, project_id, status) values (?, ?, ?, 'waiting')`)
    for (const d of latestDocs(project.id)) addDoc.run(runId, d.filename, project.id)
    const pending = db.prepare(`select id, statement from facts where project_id = ? and status = 'pending' order by rowid`).all(project.id) as { id: string, statement: string }[]
    const rationale = `Closed by a review re-run started by ${starter.name} on ${at.slice(0, 10)}`
    const close = db.prepare(`update facts set status = 'rejected', decided_at = ?, rationale = ?, decided_by = ?, decided_token = null, rerun_closed = ?
      where id = ? and status = 'pending'`)
    let closed = 0
    for (const f of pending) {
      if (!close.run(at, rationale, starter.user?.id ?? null, runId, f.id).changes) continue
      const detail = { run_id: runId, statement: f.statement, rationale }
      // A person's decision to close them all is theirs; an admin token's is recorded as the system's, naming the token.
      if (starter.user) audit('candidate.rerun_closed', 'fact', f.id, detail)
      else systemAudit('candidate.rerun_closed', 'fact', f.id, { ...detail, started_by: { actor: starter.name, via: starter.via } })
      closed++
    }
    db.prepare('update review_reruns set closed = ? where id = ?').run(closed, runId)
    const started = { run_id: runId, closed, documents: estimate.documents, words: estimate.words, started_by: starter.name, via: starter.via }
    if (starter.user) audit('review.rerun_started', 'project', project.id, started)
    else systemAudit('review.rerun_started', 'project', project.id, started)
  }))
  // The documents are read after the answer, in this project's context (audit, wallet and model calls as the starter).
  void runInProject(a, () => drive(runId, project.id)).catch((e) => {
    console.error('[rerun-review] run failed', runId, e)
    try { db.prepare(`update review_reruns set status = 'failed', error = ?, ended_at = ? where id = ? and status = 'running'`).run(plainOf(e), now(), runId) } catch {}
  })
  return rerunView(runRow(runId)!)
}

async function drive(runId: string, projectId: string) {
  const db = useDb()
  const keys = (db.prepare(`select document_key from review_rerun_docs where run_id = ? and status = 'waiting' order by rowid`).all(runId) as { document_key: string }[]).map(r => r.document_key)
  const setDoc = (key: string, fields: Partial<Record<keyof DocRow, string | number | null>>) => {
    const k = Object.keys(fields)
    db.prepare(`update review_rerun_docs set ${k.map(c => `${c} = ?`).join(', ')} where run_id = ? and document_key = ?`).run(...Object.values(fields), runId, key)
  }
  // Gone when a project reset (sample load) removed it mid-run: stop quietly, there is nothing left to report on.
  const alive = () => runRow(runId)?.status === 'running'
  const holdFile = probeRerunHold()
  if (holdFile) {
    const deadline = Date.now() + PROBE_HOLD_MAX_MS
    while (alive() && existsSync(holdFile) && Date.now() < deadline) await new Promise(r => setTimeout(r, 25))
    if (!alive()) return
  }
  const halt: { stop: { error: string, code: string } | null } = { stop: null } // set by a worker, read after all of them
  let next = 0
  const busyTries = new Map<string, number>()
  const docRow = (key: string) => db.prepare('select * from review_rerun_docs where run_id = ? and document_key = ?').get(runId, key) as unknown as DocRow
  // Counted with the candidates themselves (extractInto onStored, one transaction): the ids, merged count and the contradictions
  // with canon (dryRunRules, while every new candidate is still pending). A restart after that commit can't lose them, and a person
  // accepting a contradicting candidate while the critic still reads it already finds it recorded (conflictsCountedByRerun).
  const stored = (key: string) => ({ created_ids, skipped_by_status }: { created_ids: string[], skipped_by_status: Record<string, number> }) => {
    const clashes = clashingWithCanon(created_ids)
    setDoc(key, { stored: 1, created_ids: JSON.stringify(created_ids), created: created_ids.length, merged: skipped_by_status.canon ?? 0,
      conflicts: clashes.length, conflict_fact_ids: JSON.stringify(clashes) })
  }
  // Nothing is recomputed at the end: what was counted at storing stands (a candidate accepted or rejected since stays counted).
  const finish = (key: string) => setDoc(key, { status: 'done', error: null })
  const one = async (key: string) => {
    // Its candidates were stored before a restart cut the run (the critic was still reading): not read again (that would find them
    // all "already pending" and count nothing). The critic reads the ones still pending; then the document is done.
    if (docRow(key).stored) {
      const ids = JSON.parse(docRow(key).created_ids) as string[]
      const pending = (db.prepare(`select id from facts where project_id = ? and status = 'pending' and id in (select value from json_each(?))`).all(projectId, JSON.stringify(ids)) as { id: string }[]).map(f => f.id)
      setDoc(key, { status: 'reading', error: null })
      try { await runCritic(pending) } catch (e) { audit('job.failed', 'document', docRow(key).document_id ?? key, { step: 'critic', error: plainOf(e), rerun_id: runId }) }
      if (alive()) finish(key)
      return
    }
    const doc = latestOf(projectId, key)
    if (!doc) return setDoc(key, { status: 'failed', error: 'The document is no longer in the project.' })
    // Set to reference since the run started: AI review doesn't read it any more; nothing to read here.
    if (doc.role === 'reference') return finish(key)
    setDoc(key, { status: 'reading', document_id: doc.id, version: doc.version, error: null })
    const r = await extractForRerun({ id: doc.id, filename: doc.filename, title: doc.title, content: doc.content, name: doc.name, version: doc.version, folder: folderPath(doc.folder_id) }, runId, stored(key))
    if (!alive()) return
    // A reference source, or a switch to a canon source with auto_extract off since it was queued (c203): nothing to read.
    if (r.ok || r.code === 'DOCUMENT_IS_REFERENCE' || r.code === NOT_READ) {
      finish(key)
    } else if (r.code === 'OUT_OF_CREDIT' && r.action === 'wait' && (busyTries.set(key, (busyTries.get(key) ?? 0) + 1).get(key)! <= BUSY_RETRIES)) {
      // "AI is busy": there is a balance, but calls in flight (this run's other documents, or another job) have reserved it.
      // Not a reason to stop: this document goes to the back of the queue and is read once they settle.
      setDoc(key, { status: 'waiting', error: null })
      keys.push(key)
      await new Promise(r => setTimeout(r, BUSY_WAIT_MS))
    } else if (r.code && (WALLET_CODES as readonly string[]).includes(r.code)) {
      // The studio can't pay: this document waits with the rest; Resume reads them.
      setDoc(key, { status: 'waiting', error: null })
      halt.stop ??= { error: r.error, code: r.code }
    } else {
      setDoc(key, { status: 'failed', error: r.error })
    }
  }
  const worker = async () => {
    while (!halt.stop && alive()) {
      const key = keys[next++]
      if (key === undefined) return
      await one(key)
      await nextTurn()
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker))
  if (!alive()) return
  const end = now()
  const stop = halt.stop
  if (stop) {
    db.prepare(`update review_reruns set status = 'stopped', error = ?, error_code = ?, ended_at = ? where id = ?`).run(stop.error, stop.code, end, runId)
  } else {
    db.prepare(`update review_reruns set status = 'done', ended_at = ? where id = ?`).run(end, runId)
  }
  const v = rerunView(runRow(runId)!)
  audit(stop ? 'review.rerun_stopped' : 'review.rerun_finished', 'project', projectId, {
    run_id: runId, documents: v.documents, closed: v.closed, created: v.created, merged: v.merged, conflicts: v.conflicts, ...(stop && { error: stop.error, error_code: stop.code }),
  })
}

/** New candidates the deterministic rules say contradict accepted canon (names under their kept identity, as ct_check_facts reads them). */
function clashingWithCanon(ids: string[]) {
  if (!ids.length) return []
  const facts = useDb().prepare(`select * from facts where project_id = ? and status = 'pending' and id in (select value from json_each(?))`).all(pid(), JSON.stringify(ids)) as unknown as Fact[]
  const kept = keptNameOf()
  const { hits } = dryRunRules(facts.map(f => ({ ...f, subject: kept(f.subject)!, object: kept(f.object) }) as Fact))
  const mine = new Set(ids)
  const out = new Set<string>()
  for (const h of hits) {
    if (mine.has(h.a.id) && !mine.has(h.b.id)) out.add(h.a.id)
    else if (mine.has(h.b.id) && !mine.has(h.a.id)) out.add(h.b.id)
  }
  return [...out]
}

/** A project by id for the ops tools (an operator names it by id; a demo studio's is refused like an admin invite to one). */
export function opsProject(input: { project_id?: unknown, project_name?: unknown }) {
  const db = useDb()
  const id = typeof input.project_id === 'string' ? input.project_id.trim() : ''
  const name = typeof input.project_name === 'string' ? input.project_name.trim() : ''
  if (!id && !name) throw fail(400, 'BAD_INPUT', 'Give project_id (or project_name to look one up).')
  let project: ProjectRow | undefined
  if (id) project = db.prepare('select * from projects where id = ?').get(id) as unknown as ProjectRow | undefined
  else {
    const found = db.prepare('select p.*, s.name studio_name from projects p join studios s on s.id = p.studio_id where lower(p.name) = lower(?) order by p.created_at').all(name) as unknown as (ProjectRow & { studio_name: string })[]
    const real = found.filter(p => !demoStudio(p.studio_id))
    if (real.length > 1) throw createError({ statusCode: 409, statusMessage: 'AMBIGUOUS', message: `${real.length} projects are called “${name}”. Give project_id: ${real.map(p => `${p.id} (studio ${p.studio_name})`).join(', ')}.`, data: { code: 'AMBIGUOUS', matches: real.map(p => ({ id: p.id, name: p.name, studio: p.studio_name })) } })
    project = real[0]
  }
  if (!project) throw fail(404, 'NOT_FOUND', 'No such project.')
  if (demoStudio(project.studio_id)) throw fail(400, 'BAD_STUDIO', 'That project belongs to a demo studio.')
  const studio = db.prepare('select name from studios where id = ?').get(project.studio_id) as { name: string }
  return { project, studio: studio.name }
}

/** The URL's project, for its studio owner only (404 outside the user's studios, 403 for any other role). */
export function ownedProject({ user }: { user: { id: string } }, id: string) {
  const project = useDb().prepare('select * from projects where id = ?').get(id) as unknown as ProjectRow | undefined
  if (!project || !roleIn(project.studio_id, user.id)) throw fail(404, 'NOT_FOUND', 'Project not found.')
  requireStudioRole(project.studio_id, user.id, 'owner')
  return project
}

/** The ops surface's start (REST and MCP): by project_id only, never by a name lookup. Recorded in admin_audit. */
export async function opsStartRerun(c: AdminCtx, input: Record<string, unknown>) {
  if (typeof input.project_id !== 'string' || !input.project_id.trim()) throw fail(400, 'BAD_INPUT', 'Give project_id (rerun_status finds it by project_name).')
  const { project, studio } = opsProject({ project_id: input.project_id })
  const resume = input.resume === true
  const run = await startRerun(project, { user: null, name: c.actor.actor, via: c.via === 'mcp' ? 'mcp' : 'api' }, resume)
  adminAudit({ actor: c.actor.actor, via: c.via, ip: c.actor.ip, action: resume ? 'review.rerun_resumed' : 'review.rerun_started', email: null,
    detail: { project_id: project.id, project: project.name, studio, run_id: run.id, closed: run.closed, documents: run.documents.total } })
  return { project_id: project.id, project: project.name, studio, run }
}

/** Accepting (or editing and accepting) a candidate a review re-run counted under conflicts with canon: the deterministic rules run
 * for it against canon now, in the accept transaction, and each hit is an open conflict candidate (the rows, pair_hash and audit
 * conflict.detected a scan writes; on: 'accept'). Only those recorded ids: every other accept stays as it was. Names are compared as
 * the run counted them (dryRunRules: the candidate under its kept identity). Returns how many conflicts it opened. */
export function conflictsCountedByRerun(factId: string) {
  const db = useDb()
  const run = db.prepare(`select d.run_id from review_rerun_docs d, json_each(d.conflict_fact_ids) j where d.project_id = ? and j.value = ? order by d.rowid desc limit 1`)
    .get(pid(), factId) as { run_id: string } | undefined
  if (!run) return 0
  const fact = db.prepare(`select * from facts where id = ? and project_id = ? and status = 'canon'`).get(factId, pid()) as unknown as Fact | undefined
  if (!fact) return 0
  const kept = keptNameOf()
  const mine = { ...fact, subject: kept(fact.subject)!, object: kept(fact.object) } as Fact
  const canon = db.prepare(`select * from facts where project_id = ? and status = 'canon' and id != ? order by rowid`).all(pid(), factId) as unknown as Fact[]
  const travel = [...canon, mine].filter(isTravel)
  const severityOf = severityFor(access().project.severity_defaults)
  const ins = db.prepare(`insert or ignore into conflicts (id, left_fact_id, right_fact_id, rule, origin, model_id, rationale, confidence, status, pair_hash, created_at, project_id, severity)
    values (?, ?, ?, ?, 'rule', null, ?, ?, 'open', ?, ?, ?, ?)`)
  let created = 0
  // Only pairs that see each other (timelines, c141: pairHits reads the one visibility rule); a pair a timeline move closed reopens.
  const view = timelineView()
  for (const b of canon) {
    for (const h of pairHits(view, mine, b, travel)) {
      const id = newId('conf')
      const severity = severityOf(h.rule, h.near)
      const hash = conflictPairHash(h.a.id, h.b.id, h.rule)
      if (!ins.run(id, h.a.id, h.b.id, h.rule, h.rationale, h.confidence, hash, now(), pid(), severity).changes) {
        if (reopenClosedByTimeline(hash, { on: 'accept', fact_id: factId, rerun_id: run.run_id })) created++
        continue
      }
      audit('conflict.detected', 'conflict', id, { rule: h.rule, left: h.a.id, right: h.b.id, model_id: null, severity, on: 'accept', fact_id: factId, rerun_id: run.run_id })
      created++
    }
  }
  return created
}
