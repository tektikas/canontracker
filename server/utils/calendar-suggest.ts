import { quoteAtWordEdges, type CalendarSuggestion } from '../../shared/utils/calendar-suggestion'
import { WALLET_CODES } from './wallet.ts'

// The AI suggests the project's story calendar on its first import (c145). A suggestion, never a switch: nothing here changes
// projects.calendar. A person confirms it in Project settings (PUT /api/projects/<id>/calendar with source "suggestion",
// editor+, audited project.calendar_set) or ignores it (POST /api/projects/<id>/calendar-suggestion/dismiss, audited
// project.calendar_suggestion_dismissed, never offered again).
// - Once per project, claimed by the import that stores its first document (claimCalendarSuggestion, inside that import's
//   transaction; for a book split into chapters, its first chapter part, else its first part: importManuscript), only on a live
//   server (recorded mode and sample loads make no call), only while no person has set the calendar (projects.calendar_suggest
//   null; a person's save makes it "person", a sample load "sample"). calendar_suggest_doc: the document version it reads.
// - It runs after that import's extraction (and the critic) has finished, in the uploader's request context (asyncContext:
//   access(), the wallet and the audit identity are the uploader's), so it never delays or breaks the import, and extraction
//   gets the AI first. The call: suggestCalendarFromText (model.ts; extraction's model and wallet). The state is
//   read again right before the call: a person who set the calendar meanwhile (or a sample load) means no call.
// - Grounded or nothing (shared/utils/calendar-suggestion.ts): no verified quote, or a date / month name not in one, stores no
//   suggestion ("none"); a failed call (timeout, bad JSON, provider error) neither ("failed", the call is in model_calls).
// - A refusal before any AI work (the wallet: out of credit, trial waiting for the e-mail, guest cap, "AI is busy", an unpriced
//   model) doesn't use the suggestion up: "waiting", and it is asked once after the next extraction in the project that the AI
//   did run (retryCalendarSuggestion, from extractInto). A wallet refusal is in no table (the wallet records nothing it refused).
// - Never from a document whose latest switch to a canon source was made with auto_extract off (c203, offSwitchAt): it stays
//   waiting, with no call.
// - Stored as projects.calendar_suggestion (JSON) + calendar_suggested_at, audited project.calendar_suggested (actor system).

// Refusals that leave the suggestion waiting for the next extraction the AI runs (wallet.ts WALLET_CODES).
const RETRYABLE = new Set<string>(WALLET_CODES)

/** Inside the import's transaction: claims the project's one suggestion for this document version. `first`: only when the import
 * stored the project's first canon-source document (a split book checks that itself, before its first part, and names the part).
 * A reference document never claims it (importDocument; server/utils/document-role.ts), and earlier reference documents don't count. */
export function claimCalendarSuggestion(projectId: string, documentId: string, first = true) {
  if (modelInfo('extract').mode !== 'live') return false
  return useDb().prepare(`update projects set calendar_suggest = 'asking', calendar_suggest_doc = ? where id = ? and calendar_suggest is null and calendar is null
    ${first ? `and (select count(*) from documents where project_id = ? and role = 'canon') = 1` : ''}`).run(...(first ? [documentId, projectId, projectId] : [documentId, projectId])).changes === 1
}

/** After an extraction the AI ran: a suggestion a refusal left waiting is asked now (once). */
export async function retryCalendarSuggestion(projectId: string) {
  if (modelInfo('extract').mode !== 'live') return
  const claimed = useDb().prepare(`update projects set calendar_suggest = 'asking' where id = ? and calendar_suggest = 'waiting' and calendar is null`).run(projectId).changes
  if (claimed) await suggestCalendar(projectId)
}

/** Asks the AI and stores a grounded suggestion. Never throws: a failure leaves the project as it was (story days, no suggestion). */
export async function suggestCalendar(projectId: string) {
  const db = useDb()
  const settle = (state: 'none' | 'failed' | 'waiting') => db.prepare(`update projects set calendar_suggest = ? where id = ? and calendar_suggest = 'asking'`).run(state, projectId)
  try {
    if (access().project.id !== projectId) throw new Error('Lost the project this calendar suggestion was claimed for.')
    const p = db.prepare('select calendar, calendar_suggest, calendar_suggest_doc, language from projects where id = ?').get(projectId) as { calendar: string | null, calendar_suggest: string | null, calendar_suggest_doc: string | null, language: string | null } | undefined
    // Read again right before the call: a person's calendar or a sample load since the claim means no call.
    if (!p || p.calendar_suggest !== 'asking' || p.calendar != null) return
    const doc = db.prepare('select id, title, content from documents where id = ? and project_id = ?').get(p.calendar_suggest_doc ?? '', projectId) as { id: string, title: string, content: string } | undefined
    if (!doc) { settle('failed'); return }
    // Its document was set to reference since the claim: AI review doesn't read it, so no suggestion comes from it.
    if (roleOfDocument(doc.id) === 'reference') { settle('none'); return }
    // Its document's latest switch to a canon source was made with auto_extract off (c203): that switch meant no read, so the AI
    // doesn't read it for a suggestion either. It stays waiting (a retry after a later extraction asks this again).
    if (offSwitchAt(doc.id)) { settle('waiting'); return }
    const passages = db.prepare('select id, text from passages where document_id = ? and project_id = ? order by ordinal').all(doc.id, projectId) as { id: string, text: string }[]
    const r = await suggestCalendarFromText({ id: doc.id, title: doc.title, text: doc.content }, (quote) => {
      // Word for word, and on word edges: a quote cut inside a word or a number ("2 March 2031" of "12 March 2031") is none.
      for (const passage of passages) {
        const hit = findQuotePassage([passage], quote)
        if (hit && quoteAtWordEdges(passage.text, hit.quote)) return { quote: hit.quote, document_id: doc.id, passage_id: passage.id }
      }
      return null
    }, p.language)
    tx(() => {
      // No suggestion, or its document was set to reference while the AI was reading (checked in this transaction): none.
      // Such a switch landed while the AI was reading: nothing stored, still waiting.
      if (offSwitchAt(doc.id)) { settle('waiting'); return }
      if (!r.suggestion || roleOfDocument(doc.id) === 'reference') { settle('none'); return }
      // A person who set the calendar while the AI was reading wins: the guarded update stores nothing then.
      const stored = db.prepare(`update projects set calendar_suggest = 'suggested', calendar_suggestion = ?, calendar_suggested_at = ? where id = ? and calendar_suggest = 'asking'`)
        .run(JSON.stringify(r.suggestion), now(), projectId).changes
      if (stored) systemAudit('project.calendar_suggested', 'project', projectId, { suggestion: r.suggestion })
    })
  } catch (e) {
    const code = (e as { statusMessage?: string }).statusMessage ?? ''
    try { settle(RETRYABLE.has(code) ? 'waiting' : 'failed') } catch (inner) { console.error('Calendar suggestion could not record its failure', projectId, inner) }
    if (!(e as { statusCode?: number }).statusCode) console.error('Calendar suggestion failed', projectId, (e as Error).message)
  }
}

/** The suggestion a project row offers (only while it is offered). */
export function offeredSuggestion(row: { calendar_suggest: string | null, calendar_suggestion: string | null }): CalendarSuggestion | null {
  if (row.calendar_suggest !== 'suggested' || !row.calendar_suggestion) return null
  try { return JSON.parse(row.calendar_suggestion) as CalendarSuggestion } catch { return null }
}
