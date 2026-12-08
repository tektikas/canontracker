import { WALLET_CODES, walletState } from './wallet.ts'
// Background extraction: the web uploader (and "Try again") stores the document version at once and answers; the model's
// extraction and the AI critic then run here, in this server process, while the page polls GET /api/extractions.
// One row per document version in `extractions`: queued → reading → critic → done | failed, or not_run (c203: a switch to a
// canon source made with the project's auto_extract off after the job was queued; nothing read or stored, no error).
//
// Access context: pid(), access() and audit() read the request's event through Nitro's asyncContext (AsyncLocalStorage).
// queueExtraction starts the job (`void run()`) inside the request handler, so the job's whole async chain keeps that
// request's store, the uploader's project and identity, after the response has gone. A job waiting for a slot awaits its
// own promise, so it resumes in its own context, never in the context of the job that freed the slot. run() checks it
// (`access().project.id` must be the project it was queued for) before touching anything.
const MAX_RUNNING = 3 // ponytail: per process; a second server process on the same database has its own three
let running = 0
const waiting: (() => void)[] = []
const slot = () => (running < MAX_RUNNING ? (running++, Promise.resolve()) : new Promise<void>(r => waiting.push(r)))
const release = () => { const next = waiting.shift(); if (next) next(); else running-- } // a freed slot passes straight on

export const EXTRACTION_ACTIVE = ['queued', 'reading', 'critic'] as const
export type ExtractionStatus = typeof EXTRACTION_ACTIVE[number] | 'done' | 'failed' | 'not_run'
export const NO_MODEL_OUTPUT = 'Nothing was proposed: AI extraction isn’t available in this workspace. Select words in the text to add a fact.'
export const INTERRUPTED = 'Interrupted by a restart. Try again.'

const set = (documentId: string, fields: Record<string, string | number | null>) => {
  const keys = Object.keys(fields)
  useDb().prepare(`update extractions set ${keys.map(k => `${k} = ?`).join(', ')} where document_id = ? and project_id = ?`)
    .run(...Object.values(fields), documentId, pid())
}

/** Queue extraction (then the critic) of one stored document version and return at once. `reextract`: audited as a re-extract. */
type QueuedDoc = { id: string, filename: string, title: string, content: string, name: string, version: number, folder: string | null }
/** `after`: started once the run has finished (done or failed), in the same request context (the calendar suggestion). */
export function queueExtraction(doc: QueuedDoc, reextract = false, after?: () => Promise<unknown>) {
  const queuedAt = markExtractionQueued(doc.id)
  startQueuedExtraction(doc, reextract, after)
  return { status: 'queued' as ExtractionStatus, queued_at: queuedAt }
}
// Jobs running in this process, by document version id (a role switch asks whether one is still going, and chains after it).
const inFlight = new Map<string, Promise<unknown>>()
const followUps = new Set<string>()
/** The queued row alone, so a caller can write it in the same transaction as the change that needs it (a role switch). Start
 * the job with startQueuedExtraction once that transaction has committed. */
export function markExtractionQueued(documentId: string) {
  return markQueued(documentId, pid())
}
export function startQueuedExtraction(doc: QueuedDoc, reextract = false, after?: () => Promise<unknown>) {
  const job = run(doc, pid(), reextract).then(() => after?.())
  inFlight.set(doc.id, job)
  const clear = () => { if (inFlight.get(doc.id) === job) inFlight.delete(doc.id) }
  void job.then(clear, (e) => { clear(); console.error('Background extraction follow-up failed', doc.id, e) })
}
/** Whether a job for this document version is running in this process. */
export const extractionInFlight = (documentId: string) => inFlight.has(documentId)
/** Extract this version again once the job running now has finished (it stored its candidates before a role switch closed them).
 * At most one follow-up per document; false when no job is running here. The follow-up runs in the caller's request context. */
export function extractAfterCurrent(doc: QueuedDoc, reextract = true) {
  const current = inFlight.get(doc.id)
  if (!current) return false
  if (followUps.has(doc.id)) return true
  followUps.add(doc.id)
  const next = () => {
    followUps.delete(doc.id)
    try {
      // A switch since it was armed decides (c203): no longer a canon source, or its latest switch to one was made with the
      // project's auto_extract off (that switch meant no read). Then nothing is queued.
      if (roleOfDocument(doc.id) === 'reference' || offSwitchAt(doc.id)) return
      queueExtraction(doc, reextract)
    } catch (e) { console.error('Could not queue the extraction after the running one', doc.id, e) }
  }
  void current.then(next, next)
  return true
}
function markQueued(documentId: string, projectId: string) {
  const queuedAt = now()
  useDb().prepare(`insert into extractions (document_id, project_id, status, queued_at, started_at, ended_at, created, unverified, skipped, error)
    values (?, ?, 'queued', ?, null, null, null, null, null, null)
    on conflict (document_id) do update set status = 'queued', queued_at = excluded.queued_at, started_at = null, ended_at = null, created = null, unverified = null, skipped = null, error = null, error_code = null`)
    .run(documentId, projectId, queuedAt)
  return queuedAt
}

/** A review re-run's extraction of one document version (server/utils/rerun-review.ts): queued and run like a re-extract, in the
 * same three slots as every upload, and awaited, so the run knows what it gave or why it failed (`code`: a wallet or key refusal). */
export function extractForRerun(doc: QueuedDoc, rerunId: string, onStored: Parameters<typeof extractInto>[4]) {
  const projectId = pid()
  markQueued(doc.id, projectId)
  return run(doc, projectId, true, rerunId, onStored)
}

type RunResult = { ok: true, created_ids: string[], skipped_by_status: Record<string, number> } | { ok: false, error: string, code: string | null, action: string | null }
async function run(doc: QueuedDoc, projectId: string, reextract: boolean, rerunId?: string, onStored?: Parameters<typeof extractInto>[4]): Promise<RunResult> {
  await slot()
  try {
    if (access().project.id !== projectId) throw new Error('Lost the project this extraction was queued for.')
    // A switch to a canon source made with auto_extract off since this job was queued (c203) means no read: not run, no model
    // call. Checked again in the transaction that stores candidates (extractInto), for a switch landing while the AI reads.
    const queuedAt = (useDb().prepare('select queued_at from extractions where document_id = ? and project_id = ?').get(doc.id, projectId) as { queued_at: string } | undefined)?.queued_at
    if (queuedAt && offSwitchSince(doc.id, queuedAt)) throw notReadRefusal()
    set(doc.id, { status: 'reading', started_at: now() })
    const model = modelInfo()
    // Recorded mode replays output recorded for the sample files' own text only: say so instead of reporting "0 candidates".
    if (model.mode === 'mock' && !(await hasRecordedExtraction(doc.content))) throw new Error(NO_MODEL_OUTPUT)
    const passages = useDb().prepare('select id, text from passages where document_id = ? order by ordinal').all(doc.id) as { id: string, text: string }[]
    const r = await extractInto(doc, passages, undefined, () => set(doc.id, { status: 'critic' }), onStored, queuedAt)
    set(doc.id, { status: 'done', ended_at: now(), created: r.created, unverified: r.unverified, skipped: r.skipped })
    if (reextract) audit('document.reextracted', 'document', doc.id, {
      filename: doc.name, folder: doc.folder, title: doc.title, version: doc.version, model_id: model.id,
      proposed: r.proposed, created: r.created, unverified: r.unverified, skipped: r.skipped_by_status, background: true, ...(rerunId && { rerun_id: rerunId }),
    })
    return { ok: true, created_ids: r.created_ids, skipped_by_status: r.skipped_by_status }
  } catch (e) {
    const error = plainOf(e) // stored in the row and the audit trail everyone in the project reads: the member wording
    const code = (e as { statusMessage?: string }).statusMessage ?? null
    if (code === NOT_READ) {
      // Not a failure: the person's switch said no read. The row reads as not run, with no error and no job.failed.
      try { set(doc.id, { status: 'not_run', ended_at: now(), error: null, error_code: null }) } catch (inner) { console.error('Background extraction could not record that it did not run', doc.id, inner) }
      return { ok: false, error: plainOf(e), code, action: null }
    }
    try {
      set(doc.id, { status: 'failed', ended_at: now(), error, error_code: (WALLET_CODES as readonly string[]).includes(code ?? '') ? code! : null })
      audit('job.failed', 'document', doc.id, { step: reextract ? 're-extraction' : 'extraction', error, background: true, ...(rerunId && { rerun_id: rerunId }) })
    } catch (inner) { console.error('Background extraction could not record its failure', doc.id, inner) }
    return { ok: false, error, code, action: (e as { data?: { action?: string } }).data?.action ?? null }
  } finally {
    release()
  }
}

/** Every extraction status in this project (one row per document version that had a background run), for polling. */
export function listExtractions() {
  const rows = useDb().prepare(`select x.document_id, d.filename, d.title, d.version, x.status, x.queued_at, x.started_at, x.ended_at, x.created, x.unverified, x.skipped, x.error, x.error_code
    from extractions x join documents d on d.id = x.document_id where x.project_id = ? order by x.queued_at desc`).all(pid()) as unknown as ExtractionRow[]
  const t = Date.now()
  // elapsed_ms is measured on the server's clock, so the page's timer doesn't depend on the viewer's clock.
  const trialWaiting = rows.some(r => r.status === 'failed' && failureCode(r) === 'AI_TRIAL_NEEDS_EMAIL') && (() => { const w = walletState(access().studio.id); return w.enforced && w.free.state === 'needs_email' })()
  return rows.map(r => ({ ...failureView(r, trialWaiting), elapsed_ms: r.started_at ? (r.ended_at ? Date.parse(r.ended_at) : t) - Date.parse(r.started_at) : null }))
}
// A refusal waiting for the e-mail (the Free allowance; once the one-time trial) is rendered from the studio's state now, not from the stored text: once the studio has paid
// (or the e-mail is confirmed) "Confirm your e-mail" is stale. Rows from before error_code carry only the message.
const TRIAL_MESSAGE = /^Confirm your e-mail to (start your free (\$|AI trial)|turn on your free monthly AI)|^Your studio owner needs to confirm their e-mail/
const failureCode = (r: { error: string | null, error_code?: string | null }) => r.error_code ?? (r.error && TRIAL_MESSAGE.test(r.error) ? 'AI_TRIAL_NEEDS_EMAIL' : null)
function failureView(r: ExtractionRow, trialWaiting: boolean): ExtractionRow & { error_action: 'verify' | null } {
  const code = r.status === 'failed' ? failureCode(r) : null
  if (code !== 'AI_TRIAL_NEEDS_EMAIL') return { ...r, error_code: code, error_action: null }
  return trialWaiting
    ? { ...r, error_code: code, error: 'Waiting for e-mail confirmation.', error_action: 'verify' }
    : { ...r, error_code: code, error: 'AI didn’t run. Press Try again.', error_action: null }
}
export interface ExtractionRow {
  document_id: string, filename: string, title: string, version: number, status: ExtractionStatus, queued_at: string, started_at: string | null, ended_at: string | null
  created: number | null, unverified: number | null, skipped: number | null, error: string | null, error_code?: string | null
}
export const extractionOf = (documentId: string) => listExtractions().find(r => r.document_id === documentId) ?? null
