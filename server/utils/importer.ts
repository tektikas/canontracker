import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Turn } from './audio'
import type { SplitBook } from '../../shared/utils/manuscript'
import type { LibraryType, WorkState, WorldKind } from '../../shared/utils/document-type'

// A passage is a heading line or a run of non-empty lines. Line numbers are 1-based. A text with no blank line between its
// lines (a barks file, a CSV, one paragraph per line) is one passage per line, so a quote cites its own row.
export function splitPassages(content: string) {
  const out: { start: number, end: number, lines: string[] }[] = []
  let cur: typeof out[number] | null = null
  const all = content.split(/\r?\n/)
  const filled = all.flatMap((l, i) => (l.trim() ? [i] : []))
  const perLine = filled.length > 1 && filled.at(-1)! - filled[0]! + 1 === filled.length
  all.forEach((line, i) => {
    if (!line.trim() || line.startsWith('#')) {
      if (cur) out.push(cur)
      cur = null
      if (line.startsWith('#')) out.push({ start: i + 1, end: i + 1, lines: [line.replace(/^#+\s*/, '')] })
      return
    }
    if (cur && !perLine) {
      cur.end = i + 1
      cur.lines.push(line)
    } else {
      if (cur) out.push(cur)
      cur = { start: i + 1, end: i + 1, lines: [line] }
    }
  })
  if (cur) out.push(cur)
  return out.map((p, i) => ({ ordinal: i + 1, start_line: p.start, end_line: p.end, text: p.lines.join('\n') }))
}

export const DOCUMENT_KINDS = ['scene', 'lore', 'character', 'location', 'quest', 'dialogue', 'recording', 'other'] as const

// A document's kind and who decided it (documents.kind_source): impact counts story text ('scene': a chapter in a prose project,
// a scene elsewhere), so the story's own text should be one.
// - person: chosen in the Library, in /write, or by a sample's manifest. Nothing else changes it.
// - manuscript: a chapter (scene) or the front matter (lore) of a manuscript split on upload (shared/utils/manuscript.ts).
// - ai: extraction read the text and said story or reference (extract-v6 `document_kind`, applied by extractInto).
// - name: guessed from the file name until the AI reads it: lore when the name says reference (referenceLike,
//   shared/utils/upload.ts), else scene. Only 'name' and 'ai' kinds follow a later AI reading.
// - null: a document from before kind_source; nobody knows who set it, so it is left as it is.
const AI_MAY_SET = ['name', 'ai']

// Two texts that differ only in line endings (CRLF/LF) or trailing whitespace read the same.
const plainText = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[^\S\n]+$/gm, '').replace(/\n+$/, '')
export const sameText = (a: string, b: string) => a === b || plainText(a) === plainText(b)

// What an import would call a file on its own: its first heading, else the filename.
const derivedTitle = (filename: string, content: string) => content.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? filename

// Uploads and documents written in the app take the same path: hash, version, passages, stale citations, extraction.
// `written` carries what the writer chose; the audit says the text was written here, not imported.
// Which document a file is a version of: an upload matches the file with the same name in the folder it lands in (`folderId`,
// null = Unfiled); a document moved to another folder keeps its identity, so its next upload goes where it is now.
// Writing in the app names the document directly (`filename` is its key). The key (`documents.filename`) is unique per
// document; `name` is the file's own name. A same-named file in another folder becomes its own document under a key that
// carries its folder. A new version keeps the folder, kind and (if renamed) title of the earlier ones.
// `recording`: the text is a transcript of that audio (one passage per turn, in order); it is stored with the version and the
// passages keep the turns' times. The audio itself is written by the caller (storeAudio) before this runs.
// `word`: a .docx upload. Its file is kept as it came (originalPath), and its comments become editorial notes by the uploader.
export interface RecordingImport { turns: Turn[], audio_sha256: string, bytes: number, duration_ms: number, original_name: string, model_id: string, mode: string, session_ids: string[], script_key: string | null }
// `storeAfter`: extraction's model call starts at once, but its candidates are stored only after that promise settles (a batch
// import runs several documents at a time and keeps the order in which candidates are stored, so duplicates resolve the same way).
// `background`: the version is stored and the result returned at once; extraction and the critic run after the response
// (server/utils/extractions.ts) and the result carries `extraction` (status queued) instead of candidate counts.
// `part`: one chapter of a manuscript split on upload: its title and kind come from the split (a kind a person set on an earlier
// version stays), and every re-upload renames it from the manuscript's heading.
// `opts`: the library type (card c180, server/utils/document-role.ts) of a NEW document: `type` (+ `workState` for works) as a
// person chose it, else the legacy `role` (reference = notes), else defaultDocumentType from its kind (works for a scene or
// recording, else world); `workState` alone sets the state a Works document gets (a sample: finished). A new version keeps its
// document's type and state whatever is asked. `opts.agent` (MCP): without an explicit type, use the other documents' shared
// type in the destination folder or fall back to Notes. The role follows the type; a reference version
// (research, notes) is stored without extraction or the calendar suggestion.
export interface ImportTypeOpts { type?: LibraryType, worldKind?: WorldKind | null, workState?: WorkState, role?: DocumentRole, agent?: boolean }

// Folder membership is shared by every version. Only current, unarchived siblings count, regardless of state or World label.
function sharedFolderType(folderId: string) {
  const rows = useDb().prepare(`select distinct d.type from documents d
    where d.project_id = ? and d.folder_id = ? and d.archived_at is null
      and d.version = (select max(version) from documents v where v.project_id = d.project_id and v.filename = d.filename)
    limit 2`).all(pid(), folderId) as { type: LibraryType }[]
  return rows.length === 1 ? rows[0]!.type : undefined
}

export async function importDocument(filename: string, content: string, written?: { title: string, kind: string }, folderId?: string | null, recording?: RecordingImport, word?: { original?: Buffer, comments: WordComment[] }, storeAfter?: Promise<unknown>, background = false, part?: { title: string, kind: string, claimCalendar?: boolean }, opts: ImportTypeOpts = {}) {
  const db = useDb()
  const projectId = pid()
  const sha256 = createHash('sha256').update(content).digest('hex')
  const prev = (written
    ? db.prepare('select * from documents where project_id = ? and filename = ? order by version desc limit 1').get(projectId, filename)
    : db.prepare('select * from documents where project_id = ? and name = ? and folder_id is ? order by version desc limit 1').get(projectId, filename, folderId ?? null)) as unknown as DocumentRow | undefined
  // Unchanged: a document's next version is compared with its own latest version only, ignoring line endings and trailing
  // whitespace (so going back to an earlier draft is a new version). A new file is skipped when its text is already a document.
  // The stored text and its sha256 stay exactly as given (recorded samples replay by that hash).
  const dup = prev
    ? (sameText(prev.content, content) ? prev : undefined)
    : db.prepare('select id, name, title, version, kind, type, work_state, role from documents where project_id = ? and sha256 = ? limit 1').get(projectId, sha256) as Pick<DocumentRow, 'id' | 'name' | 'title' | 'version' | 'kind' | 'type' | 'work_state' | 'role'> | undefined
  if (dup) return { filename, status: 'duplicate' as const, document_id: dup.id, same_as: { filename: dup.name, title: dup.title, version: dup.version },
    ...(opts.agent && { type_text: typeLabel(typeOfRow(dup), access().project.medium) }) }
  const folder = prev ? prev.folder_id : (folderId ?? null)
  let key = prev?.filename ?? filename
  let sameNameIn: { folder: string | null } | null = null
  if (!prev) {
    const taken = (k: string) => !!db.prepare('select 1 from documents where project_id = ? and filename = ?').get(projectId, k)
    const other = db.prepare('select folder_id from documents where project_id = ? and name = ? limit 1').get(projectId, filename) as { folder_id: string | null } | undefined
    if (other) sameNameIn = { folder: folderPath(other.folder_id) }
    if (taken(key)) {
      const base = `${folderPath(folder) ?? 'Library'}/${filename}`
      key = base
      for (let n = 2; taken(key); n++) key = `${base} (${n})`
    }
  }
  const version = (prev?.version ?? 0) + 1
  const renamed = prev && prev.title !== derivedTitle(prev.name, prev.content)
  const title = written?.title ?? part?.title ?? (renamed ? prev.title : derivedTitle(filename, content))
  const prevSource = prev?.kind_source ?? null
  const siblingType = !prev && opts.agent && !opts.type && folder ? sharedFolderType(folder) : undefined
  const chosenType = opts.type ?? siblingType ?? (opts.agent ? 'notes' : undefined)
  // A new version inherits the latest labels, even if a draft was opened before a type change.
  const [kind, kindSource] = prev ? [prev.kind, prevSource]
    : recording ? ['recording', 'name']
    : chosenType === 'works' ? ['scene', 'person']
    : opts.worldKind !== undefined ? [opts.worldKind ?? 'scene', 'person']
    : written ? [written.kind, 'person']
    : part ? [part.kind, 'manuscript']
    : [referenceLike(filename) ? 'lore' : 'scene', 'name']
  const documentId = newId('doc')
  const passages = splitPassages(content).map(p => ({ ...p, id: newId('psg') }))
  if (!passages.length) throw createError({ statusCode: 422, statusMessage: 'EMPTY_DOCUMENT', message: recording ? `No speech was found in ${filename}.` : `${filename} has no text.` })
  if (recording && recording.turns.length !== passages.length) throw new Error('Transcript turns and passages do not line up.')
  const origin = recording ? 'recording' : written ? 'written' : 'import'
  const previous = prev && typeOfRow(prev)
  const type = previous?.type ?? chosenType ?? defaultDocumentType(opts.role ?? 'canon', kind, filename)
  const workState = workStateFor(type, previous ? previous.work_state : opts.workState)
  const role = roleOfType(type)

  // The key is identity only (it can carry the folder the first upload landed in); audit and results show the name and folder.
  const name = prev?.name ?? filename
  const where = folderPath(folder)
  let staleFacts = 0
  let outdatedFacts = 0
  let repinnedFacts = 0
  let evidenceMoved = 0
  let candidatesRejected = 0
  let wordNotes = 0
  let suggest = false
  // The original .docx is written first (temp file, then rename), so a version is never committed without it. If the commit
  // then fails, the file goes too and a retry imports cleanly (its text is not yet a duplicate).
  const original = word?.original && originalPath(projectId, sha256)
  // A reverted draft can share its hash with an earlier version's .docx: that file is never removed on a failed commit.
  const hadOriginal = !!original && existsSync(original)
  if (word?.original) {
    const tmp = `${original}.${newId('tmp')}`
    try {
      mkdirSync(join(ORIGINALS_DIR, projectId), { recursive: true })
      writeFileSync(tmp, word.original)
      renameSync(tmp, original!)
    } catch {
      rmSync(tmp, { force: true })
      throw createError({ statusCode: 500, statusMessage: 'ORIGINAL_NOT_STORED', message: `The Word file ${filename} could not be stored, so nothing was imported. Try again.` })
    }
  }
  try {
    tx(() => {
      // A new version stays on its document's timeline, like its folder (server/utils/timelines.ts).
      db.prepare(`insert into documents (id, title, filename, name, kind, sha256, version, content, imported_at, project_id, origin, created_by, folder_id, kind_source, timeline_id, role, type, work_state)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(documentId, title, key, name, kind, sha256, version, content, now(), projectId, origin, access().user.id, folder, kindSource, prev?.timeline_id ?? null, role, type, workState)
      // An older version from before documents.type (a row the open-time mapping hasn't reached) takes its document's type too.
      if (prev && !prev.type) db.prepare('update documents set type = ?, work_state = ?, role = ? where project_id = ? and filename = ? and type is null').run(type, workState, role, projectId, key)
      // A written version (or a manuscript chapter) may carry a new title or kind: the labels are per document, so earlier versions follow.
      if (prev && (prev.title !== title || prev.kind !== kind || prevSource !== kindSource))
        db.prepare('update documents set title = ?, kind = ?, kind_source = ? where project_id = ? and filename = ?').run(title, kind, kindSource, projectId, key)
      // A new version of an archived document brings it back: someone is working on it again.
      if (prev?.archived_at) {
        db.prepare('update documents set archived_at = null, archived_by = null where project_id = ? and filename = ?').run(projectId, key)
        audit('document.unarchived', 'document', documentId, { filename: name, title, folder: where, version, via: 'new_version' })
      }
      const ins = db.prepare('insert into passages (id, document_id, ordinal, start_line, end_line, text, project_id, start_ms, end_ms, speaker) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      passages.forEach((p, i) => {
        const t = recording?.turns[i]
        ins.run(p.id, documentId, p.ordinal, p.start_line, p.end_line, p.text, projectId, t?.start_ms ?? null, t?.end_ms ?? null, t?.speaker ?? null)
      })
      // A later version keeps the script the recording is compared with.
      const scriptKey = recording && (recording.script_key ?? (prev ? getRecording(prev.id)?.script_key ?? null : null))
      if (recording)
        db.prepare(`insert into recordings (document_id, audio_sha256, bytes, duration_ms, original_name, model_id, mode, session_ids, script_key, created_by, created_at, project_id)
          values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(documentId, recording.audio_sha256, recording.bytes, recording.duration_ms, recording.original_name, recording.model_id,
          recording.mode, JSON.stringify(recording.session_ids), scriptKey ?? null, access().user.id, now(), projectId)
      const event = recording ? (version > 1 ? 'recording.version_added' : 'recording.imported')
        : written ? (version > 1 ? 'document.version_written' : 'document.written') : (version > 1 ? 'document.version_added' : 'document.imported')
      audit(event, 'document', documentId, { filename: name, title, kind, version, sha256, passages: passages.length, folder: where, type, ...(workState && { work_state: workState }), ...(role === 'reference' && { role }),
        ...(recording && { audio_sha256: recording.audio_sha256, duration_ms: recording.duration_ms, model_id: recording.model_id }) })
      // Canon keeps its work (c181): every canon citation of an older version whose quote the new one holds exactly once is re-pinned
      // there, the rest lose support (derived, never rejected). Pending candidates are re-judged next.
      if (version > 1) {
        const kept = keepCanonWork(key, { name, title, folder: where }, documentId, version)
        staleFacts = kept.stale
        outdatedFacts = kept.supportLost
        repinnedFacts = kept.repinned
        const judged = judgePendingCandidates(key, documentId, version, passages, { name, title, folder: where })
        evidenceMoved = judged.moved
        candidatesRejected = judged.rejected
      }
      if (word) wordNotes = commentNotes(word.comments, key, documentId, passages)
      // The project's first readable import sets its language (server/utils/language.ts); later imports never change it.
      detectOnImport(projectId, documentId, content)
      // The project's first canon-source document: the AI will suggest its story calendar once extraction is done (calendar-suggest.ts).
      // A chapter of a split book claims it only when importManuscript names it (the book's first chapter part). Never a reference.
      suggest = role === 'canon' && (part ? !!part.claimCalendar && claimCalendarSuggestion(projectId, documentId, false) : claimCalendarSuggestion(projectId, documentId))
    })
  } catch (e) {
    if (original && !hadOriginal) rmSync(original, { force: true })
    throw e
  }

  const stored = {
    filename, title, status: 'imported' as const, document_id: documentId, version, folder: where, same_name_in: sameNameIn, passages: passages.length, stale_facts: staleFacts, outdated_facts: outdatedFacts, repinned_facts: repinnedFacts, support_lost_facts: outdatedFacts, evidence_moved: evidenceMoved, candidates_rejected: candidatesRejected,
    word_notes: wordNotes, role, type, kind, work_state: workState,
    ...(opts.agent && { type_text: typeLabel({ type, work_state: workState, kind }, access().project.medium) }),
    ...(opts.agent && !prev && { type_from: opts.type ? 'given' : siblingType ? 'folder' : 'default' }),
  }
  // A reference source is never read by AI review: stored, searchable, no extraction (server/utils/document-role.ts).
  if (role === 'reference') return { ...stored, extraction: null, candidates: 0, unverified: 0, skipped: 0, extraction_error: null }
  // After extraction (and the critic), never before or alongside it: the import and its candidates come first.
  const afterExtraction = suggest ? () => suggestCalendar(projectId) : undefined
  // An upload extracts only in a project that has it on (projects.auto_extract, c184; off for a new project: facts come from Create
  // entity, Add fact and MCP proposals). A sample load always replays its recording. The calendar suggestion still follows the import.
  if (!autoExtractOn(projectId)) {
    if (afterExtraction) void afterExtraction()
    return { ...stored, extraction: null, candidates: 0, unverified: 0, skipped: 0, extraction_error: null, auto_extract: false }
  }
  if (background) return { ...stored, extraction: queueExtraction({ id: documentId, filename: key, title, content, name, version, folder: where }, false, afterExtraction) }

  // Extraction failing must not lose the import.
  let extraction: Awaited<ReturnType<typeof extractInto>> | null = null
  let extractionError: string | null = null
  try {
    extraction = await extractInto({ id: documentId, filename: key, title, content }, passages, storeAfter)
  } catch (e) {
    extractionError = plainOf(e)
    audit('job.failed', 'document', documentId, { step: 'extraction', error: extractionError })
  }
  if (afterExtraction) void afterExtraction() // not awaited: the import answers without it

  return {
    ...stored, candidates: extraction?.created ?? 0, unverified: extraction?.unverified ?? 0, skipped: extraction?.skipped ?? 0, extraction_error: extractionError,
  }
}

/** Whether an upload into the project runs extraction: its auto_extract setting, or a sample load (always replays). */
export function autoExtractOn(projectId: string) {
  try { if (useEvent().context.sampleReplay) return true } catch {}
  return !!(useDb().prepare('select auto_extract from projects where id = ?').get(projectId) as { auto_extract: number } | undefined)?.auto_extract
}

// A whole book in one upload (shared/utils/manuscript.ts): each chapter is imported as its own document through importDocument
// (hash, versions, passages, stale citations), into a folder named after the book, under a file name keyed by its position
// ("dracula-ch-007.md"). A re-upload of the book therefore finds every chapter again: the same text is skipped, a changed
// chapter is its next version, a chapter added at the end is a new document. A chapter inserted in the middle shifts the ones
// after it: each of those becomes a new version holding the next chapter's text (their old canon citations are flagged for
// re-check as usual) and the last one is new. Extraction always runs in the background, three chapters at a time.
// The folder: the one the uploader chose when it has the book's name; else the book's folder inside it (folders nest two
// levels; inside a second-level folder the chapters land in the chosen folder itself); else a top-level folder with the book's
// name, made when missing. Word comments go to the chapter they are in; the .docx itself is not kept for a split book.
// `opts`: the book's type (every new chapter takes a type named for it; with none, chapters are Works and the front matter World;
// an existing chapter keeps its own, as any new version does).
export async function importManuscript(filename: string, book: SplitBook, chosenFolderId: string | null, comments: WordComment[] = [], opts: ImportTypeOpts = {}) {
  const folderId = bookFolder(book.book.slice(0, 60).trim(), chosenFolderId)
  const parts: Record<string, unknown>[] = []
  // A book into an empty project: the AI's calendar suggestion (calendar-suggest.ts) reads its first chapter, not the front
  // matter (a title page's publication date is no story date); a book with no chapter part, its first part. A reference book never.
  const bookRole = opts.type ? roleOfType(opts.type) : opts.agent ? 'reference' : (opts.role ?? 'canon')
  const fresh = bookRole === 'canon' && !useDb().prepare(`select 1 from documents where project_id = ? and role = 'canon' limit 1`).get(pid())
  const firstChapter = Math.max(0, book.parts.findIndex(p => p.kind === 'scene'))
  for (const [i, p] of book.parts.entries()) {
    const lines = p.text.split('\n').length
    const mine = comments.filter(c => c.line >= p.line && c.line < p.line + lines).map(c => ({ ...c, line: c.line - p.line + 1 }))
    try {
      parts.push(await importDocument(p.filename, p.text, undefined, folderId, undefined, mine.length ? { comments: mine } : undefined, undefined, true, { title: p.title, kind: p.kind, claimCalendar: fresh && i === firstChapter }, opts))
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode
      const reason = (e as { statusMessage?: string }).statusMessage
      parts.push({ filename: p.filename, title: p.title, status: 'error', error: (e as Error).message, ...(code && { code }), ...(reason && code && { reason }) })
    }
  }
  const count = (f: (r: Record<string, unknown>) => boolean) => parts.filter(f).length
  const summary = {
    added: count(r => r.status === 'imported' && r.version === 1), versions: count(r => r.status === 'imported' && (r.version as number) > 1),
    unchanged: count(r => r.status === 'duplicate'), failed: count(r => r.status === 'error'),
  }
  const folder = folderPath(folderId)
  audit('manuscript.split', 'folder', folderId, { filename, book: book.book, how: book.how, folder, parts: book.parts.length, chapters: book.parts.filter(p => p.kind === 'scene').length, dropped: book.dropped, ...summary })
  return { filename, status: 'split' as const, book: book.book, how: book.how, folder, folder_id: folderId, dropped: book.dropped, chapters: book.parts.filter(p => p.kind === 'scene').length, ...summary, parts }
}
function bookFolder(name: string, chosenId: string | null) {
  const db = useDb()
  const chosen = chosenId ? getFolder(chosenId) : null
  if (chosen && chosen.name.toLowerCase() === name.toLowerCase()) return chosen.id
  if (chosen?.parent_id) return chosen.id
  const parent = chosen?.id ?? null
  const there = db.prepare('select id from folders where project_id = ? and parent_id is ? and lower(name) = lower(?)').get(pid(), parent, name) as { id: string } | undefined
  if (there) return there.id
  const id = newId('fld')
  db.prepare('insert into folders (id, name, parent_id, created_by, created_at, project_id) values (?, ?, ?, ?, ?, ?)').run(id, name, parent, access().user.id, now(), pid())
  audit('folder.created', 'folder', id, { name, parent: folderPath(parent), from: 'manuscript' })
  return id
}

// The uploaded .docx, kept byte for byte per document version (keyed by the version's text hash), served only through
// GET /api/documents/<id>/original. Cleared with the project's data on reset.
export const ORIGINALS_DIR = join('.data', 'originals')
export const originalPath = (projectId: string, sha256: string) => join(ORIGINALS_DIR, projectId, `${sha256}.docx`)

// Word comments → notes by the uploader, pinned to the passage where the commented words start (the words themselves when
// they are found there, as a note made in the reader would be). A comment already noted on an earlier version is not repeated.
function commentNotes(comments: WordComment[], key: string, documentId: string, passages: { id: string, text: string, start_line: number, end_line: number }[]) {
  const db = useDb()
  const user = access().user.id
  // Earlier versions' notes, read once (one lookup per comment would scan the project's notes per comment).
  const seen = new Set((db.prepare('select n.body, n.quote from notes n join documents d on d.id = n.document_id where n.project_id = ? and d.filename = ?')
    .all(pid(), key) as { body: string, quote: string }[]).map(n => JSON.stringify([n.body, n.quote])))
  const ins = db.prepare(`insert into notes (id, document_id, passage_id, quote, body, status, created_by, created_at, updated_at, project_id)
    values (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`)
  let n = 0
  for (const c of comments) {
    const passage = passages.find(p => p.start_line <= c.line && c.line <= p.end_line)
    if (!passage) continue
    const body = `From Word comment by ${c.author}: ${c.text}`.slice(0, 4000)
    const match = findQuotePassage([passage], c.quote)
    const quote = match?.quote ?? (c.quote && passage.text.includes(c.quote) ? c.quote : '')
    const k = JSON.stringify([body, quote])
    if (seen.has(k)) continue
    seen.add(k)
    const id = newId('note')
    ins.run(id, documentId, passage.id, quote, body, user, now(), now(), pid())
    audit('note.created', 'note', id, { document_id: documentId, passage_id: passage.id, quote, body, from: 'word_comment', comment_author: c.author })
    n++
  }
  return n
}

// c181: a new version keeps accepted work. Canon citations of an older version of this document are checked against it, in the import's
// own transaction (recheck.ts): a quote the new version holds exactly once is RE-PINNED (a new evidence row on the new version, the
// old row stays and still opens its revision; audited citation.repinned per fact), a quote that is gone or now repeated leaves the
// fact with SUPPORT LOST (derived from its citations, shown on the fact; a person keeps it or proposes a change through the
// re-check). Canon is never rejected, superseded or deleted here, and nothing is stored for the flag, so a later version that
// restores the sentence clears it and an equal re-upload (skipped as a duplicate before this runs) changes nothing.
// Returns facts: `repinned` = facts with a citation re-pinned, `supportLost` = facts with a citation now outdated, `stale` = either.
function keepCanonWork(key: string, doc: { name: string, title: string, folder: string | null }, documentId: string, version: number) {
  const repinned = repinCitations(staleCanonCitations(undefined, key), 'import')
  const outdated = recheckByFact(staleCanonCitations(undefined, key).filter(c => c.state !== 'unchanged'))
  const lost = [...outdated].filter(([, s]) => s === 'outdated').map(([id]) => id)
  const repinnedIds = repinned.map(r => r.fact_id)
  const touched = new Set([...repinnedIds, ...lost])
  if (touched.size) audit('citation.stale', 'document', documentId, { filename: doc.name, title: doc.title, folder: doc.folder, version, fact_ids: [...touched], outdated_fact_ids: lost, unchanged_fact_ids: repinnedIds, repinned_fact_ids: repinnedIds, support_lost_fact_ids: lost })
  return { stale: touched.size, repinned: repinnedIds.length, supportLost: lost.length }
}

// A new version re-judges the PENDING candidates citing an older version of the document, in the transaction that stores it
// (before any extraction, so a background upload answers with the queue already right). Per citation:
// - supported: its quote appears exactly once in the new version (matched like findQuotePassage, counted as canon re-check counts
//   it), or it is still in the passage its own passage became (the version diff, pairPassages: read the same or edited around
//   it). The citation now cites that passage with the new version's exact characters (audited candidate.evidence_moved), so
//   nobody re-reviews an unrelated edit, and extraction of the new version skips the candidate as already there.
// - changed: the passage holding its quote was edited and the quote is no longer in it (nor exactly once anywhere else).
// - removed: the passage is gone (or the quote was never found in the source: an unverified candidate).
// A candidate none of whose citations is supported, with no verified citation in another document, is REJECTED by the system,
// never accepted: "Changed in the newer version (vN)" / "Not in the newer version (vN)", facts.auto_rejected_doc = the new
// version, decided_by null, audited candidate.auto_rejected with the system as actor. A person can reopen it (POST
// /api/facts/<id>/reopen). Canon is not judged here: keepCanonWork re-pins it (c181).
// `onlyFacts`: judge just these candidates (extraction of an older version that finished after a newer one was stored).
function judgePendingCandidates(key: string, documentId: string, version: number, passages: { id: string, text: string, start_line: number }[], doc: { name: string, title: string, folder: string | null }, onlyFacts?: string[]) {
  const db = useDb()
  const rows = db.prepare(`select e.id, e.fact_id, e.quote, e.verified, e.document_id, e.passage_id, d.version, p.start_line, f.statement from evidence e
    join facts f on f.id = e.fact_id join documents d on d.id = e.document_id left join passages p on p.id = e.passage_id
    where f.project_id = ? and f.status = 'pending' and e.repinned_to is null and d.filename = ? and d.version < ? and (?4 is null or f.id in (select value from json_each(?4)))
    order by e.rowid`).all(pid(), key, version, onlyFacts ? JSON.stringify(onlyFacts) : null) as { id: string, fact_id: string, quote: string, verified: number, document_id: string, passage_id: string | null, version: number, start_line: number | null, statement: string }[]
  // A blocked citation (quote never found) whose words the new version now holds verbatim is verified there, as extraction would.
  const move = db.prepare('update evidence set document_id = ?, passage_id = ?, quote = ?, verified = 1 where id = ?')
  // Each older version's passages, paired with the new version's once (by the older passage's id).
  const pairs = new Map<string, Map<string, ReturnType<typeof pairPassages<{ id: string, text: string, start_line: number }>>[number]>>()
  const pairOf = (oldDoc: string, passageId: string) => {
    if (!pairs.has(oldDoc)) {
      const old = db.prepare('select id, text, start_line from passages where document_id = ? order by ordinal').all(oldDoc) as { id: string, text: string, start_line: number }[]
      pairs.set(oldDoc, new Map(pairPassages(old, passages).filter(r => r.from).map(r => [r.from!.id, r])))
    }
    return pairs.get(oldDoc)!.get(passageId)
  }
  const outcome = new Map<string, { statement: string, supported: boolean, lost: { reason: 'changed' | 'removed', quote: string, from: { document_id: string, version: number, line: number | null } }[] }>()
  let moved = 0
  for (const r of rows) {
    const o = outcome.get(r.fact_id) ?? outcome.set(r.fact_id, { statement: r.statement, supported: false, lost: [] }).get(r.fact_id)!
    const pair = r.verified && r.passage_id ? pairOf(r.document_id, r.passage_id) : undefined
    let hit: { passage?: typeof passages[number], quote?: string } = quoteOccurrences(passages, r.quote)
    // A diff pairing is not a person's selection. It cannot disambiguate a short quote.
    if (!hit.passage && quoteForms(r.quote).some(isShortQuote)) hit = findQuotePassage(passages, r.quote) ?? {}
    else if (!hit.passage && pair?.to) hit = findQuotePassage([pair.to], r.quote) ?? {}
    if (hit.passage && hit.quote) {
      move.run(documentId, hit.passage.id, hit.quote, r.id)
      audit('candidate.evidence_moved', 'fact', r.fact_id, {
        filename: doc.name, folder: doc.folder, quote: r.quote, ...(hit.quote !== r.quote && { new_quote: hit.quote }), ...(!r.verified && { verified: true }),
        from: { document_id: r.document_id, version: r.version, passage_id: r.passage_id, line: r.start_line },
        to: { document_id: documentId, version, passage_id: hit.passage.id, line: hit.passage.start_line },
      })
      o.supported = true
      moved++
      continue
    }
    o.lost.push({ reason: pair?.op === 'changed' ? 'changed' : 'removed', quote: r.quote, from: { document_id: r.document_id, version: r.version, line: r.start_line } })
  }
  // A verified citation in another document still backs the candidate: it stays pending (that citation is that document's business).
  const elsewhere = db.prepare(`select 1 from evidence e join documents d on d.id = e.document_id where e.fact_id = ? and e.verified = 1 and e.repinned_to is null and d.filename != ? limit 1`)
  const reject = db.prepare(`update facts set status = 'rejected', decided_at = ?, rationale = ?, decided_by = null, decided_token = null, auto_rejected_doc = ?, auto_rejected_reason = ?
    where id = ? and status = 'pending'`)
  const { user, agent } = access()
  const rejectedIds: string[] = []
  for (const [factId, o] of outcome) {
    if (o.supported || !o.lost.length || elsewhere.get(factId, key)) continue
    const reason = o.lost.some(l => l.reason === 'changed') ? 'changed' : 'removed'
    const rationale = autoRejectRationale(reason, version)
    if (!reject.run(now(), rationale, documentId, reason, factId).changes) continue
    systemAudit('candidate.auto_rejected', 'fact', factId, {
      reason, rationale, statement: o.statement, filename: doc.name, title: doc.title, folder: doc.folder, document_id: documentId, version, citations: o.lost,
      // What caused it: the person (or their agent) who stored the new version. The decision itself is the system's, not theirs.
      caused_by: { user_id: user.id, ...(agent && { via: 'mcp', token_id: agent.token_id, token_name: agent.token_name }) },
    })
    rejectedIds.push(factId)
  }
  return { moved, rejected: rejectedIds.length, rejectedIds }
}

const autoRejectRationale = (reason: 'changed' | 'removed', version: number) => (reason === 'changed' ? `Changed in the newer version (v${version})` : `Not in the newer version (v${version})`)

// What the project already has (any status: pending, canon, rejected or superseded, so a decision a person made stands):
// the same statement, or the same kind, names, value and story time in other words.
const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[.!?\s]+$/, '').trim()
const factKey = (f: { kind: string, subject: string, predicate: string, object?: string | null, value?: unknown, t_from?: number | null, t_to?: number | null, precision?: string | null }) =>
  [f.kind, norm(f.subject), norm(f.predicate), norm(f.object), norm(f.value == null ? '' : String(f.value)), f.t_from ?? '', f.t_to ?? '', f.precision ?? ''].join('|')
// c147: the identity of a statement is its words AND its story time: "Leya is at the Harbor." at D1 08:00 and at D4 14:00 are two
// facts (the extraction prompt asks for statements without their time, so the same words are common). A statement written before
// extract-v9 that repeats its time is matched by the second key (`k:`: kind, subject, predicate, object, time), as before.
const stmtKey = (statement: string, tFrom: number | null, tTo: number | null) => `s:${norm(statement)}|${tFrom ?? ''}|${tTo ?? ''}`
type Identity = Parameters<typeof factKey>[0] & { statement: string, t_from: number | null, t_to: number | null }
/** The two keys extractInto matches a candidate by (merged names read as the kept name). */
export function identityKeys(f: Identity, kept: ReturnType<typeof keptNameOf> = keptNameOf()) {
  return [stmtKey(f.statement, f.t_from, f.t_to), `k:${factKey({ ...f, subject: kept(f.subject), object: kept(f.object) })}`]
}
/** One proposal's verified facts without the ones that are the same fact as an earlier one: the same `k:` key (kind, names,
 * predicate, object, value and story time), or the same statement and story time with the same value and object. Two facts with
 * different values are never repeats. The first is kept, the rest counted. Nothing here compares what a sentence means (c147). */
type RepeatFact = { kind: string, subject: string, predicate: string, object?: string | null, value?: unknown, statement: string, time?: { from?: string, to?: string, precision?: string } | null }
export function withoutRepeats<T extends RepeatFact>(facts: T[], kept: ReturnType<typeof keptNameOf> = keptNameOf()) {
  const seen = new Set<string>()
  const out: T[] = []
  for (const c of facts) {
    const { from, to } = parseStoryRange(c.time?.from, c.time?.to)
    const [stmt, struct] = identityKeys({ ...c, t_from: from, t_to: to, precision: c.time ? (c.time.precision ?? 'exact') : null }, kept)
    const keys = [struct!, `${stmt}|v:${norm(c.value == null ? '' : String(c.value))}|o:${norm(kept(c.object ?? null))}`]
    if (keys.some(k => seen.has(k))) continue
    for (const k of keys) seen.add(k)
    out.push(c)
  }
  return { kept: out, repeats: facts.length - out.length }
}
/** A pending or canon fact that is really this one (not itself): reopening it would make a duplicate. The same words and story
 * time (the first key), or the same kind, names, value and time (the `k:` key) cited from the same passage; two facts that
 * share only the structure ("Leya sings softly…", "Leya sings loudly…", each quoting its own line) are different facts. */
export function sameIdentityInPlay(f: Identity & { id: string }) {
  const db = useDb()
  const kept = keptNameOf()
  const [stmt, struct] = identityKeys(f, kept)
  const passagesOf = (id: string) => new Set((db.prepare('select passage_id from evidence where fact_id = ?').all(id) as { passage_id: string }[]).map(r => r.passage_id))
  const mine = passagesOf(f.id)
  const rows = db.prepare(`select id, status, statement, kind, subject, predicate, object, value, t_from, t_to, precision from facts
    where project_id = ? and status in ('pending', 'canon') and id != ?`).all(pid(), f.id) as unknown as (Identity & { id: string, status: string })[]
  return rows.find((r) => {
    const [s2, k2] = identityKeys(r, kept)
    if (s2 === stmt) return true
    return k2 === struct && [...passagesOf(r.id)].some(p => mine.has(p))
  }) ?? null
}

// The names extraction should reuse: every wiki page ("Title = alias, …"), then the names accepted canon typed as something
// (not "none") that no page covers yet, most used first. Keeps chapters extracted one by one from naming one person two ways.
// Only names a person stood behind (c170): pending candidates used to feed this list too, and the prompt says "write a name
// exactly like this", so one early misnaming in an unreviewed candidate was copied into every later document's facts. Pending,
// superseded and rejected facts are not sent at all. This is the one place the list is made.
export function knownNames(max = 150) {
  syncEntities()
  const pages = listEntities()
  const covered = new Set(pages.flatMap(namesOf).map(normName))
  const lines = pages.map(e => [e.name, ...namesOf(e).filter(n => n !== e.name)].join(' = '))
  const rows = useDb().prepare(`select name, count(*) n from (
      select subject name, subject_type t from facts where project_id = ? and status = 'canon'
      union all select object, object_type from facts where project_id = ? and status = 'canon' and object is not null)
    where t is not null and t != 'none' group by lower(name) order by n desc`).all(pid(), pid()) as { name: string }[]
  for (const r of rows) if (!covered.has(normName(r.name)) && nameLike(r.name)) lines.push(r.name)
  return lines.slice(0, max)
}

// The identity extraction uses to tell a new candidate from one the project already has (any status: pending, canon, rejected
// or superseded, so a decision a person made stands), shared with Create entity's apply (entity-proposals.ts). Names are compared
// under their kept analysis identity (entity_merges).
// c147: the identity of a statement is its words AND its story time: "Leya is at the Harbor." at D1 08:00 and at D4 14:00 are two
// facts (the extraction prompt asks for statements without their time, so the same words are common). A statement written before
// extract-v9 that repeats its time is matched by the second key (`k:`: kind, subject, predicate, object, time), as before.
type SeenFact = { id: string, status: string, auto?: number, closed?: number }
export function candidateIdentity(projectId: string) {
  const existing = useDb().prepare('select id, statement, kind, subject, predicate, object, value, t_from, t_to, precision, status, auto_rejected_doc is not null auto, (rerun_closed is not null or role_closed is not null) closed from facts where project_id = ?').all(projectId) as { id: string, statement: string, kind: string, subject: string, predicate: string, object: string | null, value: string | null, t_from: number | null, t_to: number | null, precision: string | null, status: string, auto: number, closed: number }[]
  const seen = new Map<string, SeenFact>()
  const kept = keptNameOf()
  const keyOf = (f: Parameters<typeof factKey>[0]) => factKey({ ...f, subject: kept(f.subject), object: kept(f.object) })
  // Where two existing facts share a key, the one a person (or canon) stands behind wins over one the system or a re-run closed.
  const soft = (f: SeenFact) => !!(f.auto || f.closed)
  for (const f of existing) for (const k of [stmtKey(f.statement, f.t_from, f.t_to), `k:${keyOf(f)}`]) { const cur = seen.get(k); if (!cur || (soft(cur) && !soft(f))) seen.set(k, f) }
  return {
    keysOf(c: Pick<CandidateDraft, 'kind' | 'subject' | 'predicate' | 'object' | 'value' | 'statement' | 'time'>) {
      const { from: tFrom, to: tTo, day } = parseStoryRange(c.time?.from, c.time?.to)
      return { keys: [stmtKey(c.statement, tFrom, tTo), `k:${keyOf({ ...c, t_from: tFrom, t_to: tTo, precision: c.time ? (c.time.precision ?? 'exact') : null })}`], tFrom, tTo, day }
    },
    /** The fact the project already has under these keys, or undefined when a new candidate is made. A candidate the system
     * rejected because an older version's passage changed or went (judgePendingCandidates) is no person's decision: when this
     * version states the same fact with words it really holds (`quoteHere`), that is the new candidate. A candidate a review re-run
     * closed (server/utils/rerun-review.ts), or a switch of its source to reference closed (document-role.ts), was closed unread,
     * not decided: it is made again, fresh. */
    already(keys: string[], quoteHere: () => boolean): SeenFact | undefined {
      const found = keys.map(k => seen.get(k)).find(Boolean)
      return found?.closed || (found?.auto && quoteHere()) ? undefined : found
    },
    remember(keys: string[], fact: SeenFact) { for (const k of keys) seen.set(k, fact) },
  }
}

// Runs extraction on one document version and stores the candidates as pending. Never touches canon. A candidate the project
// already has, in any status, is skipped, except one the system rejected for a newer version when this draft's quote is verbatim here. Names are compared under their kept analysis identity (entity_merges), because a
// merge rewrites the names of the facts it moves but keeps their statements: a re-imported "Lighthouse" candidate equals the
// canon (or rejected) fact now naming "Causeway". Stored facts keep their original statements and quotes.
// A recording's transcript that restates a pending candidate cites that candidate too (a verified quote in the
// transcript, like judgePendingCandidates re-points one for a new version), so the take's script comparison still sees what the line
// says and can flag it against canon; no second candidate is made. Canon and decided candidates are never touched.
// `onCritic`: called when the critic starts reading the new candidates (a background run shows that step).
// `queuedAt`: a background job's queue time; a switch to a canon source made with auto_extract off since then stores nothing (c203).
// `onStored`: called inside the transaction that stores the candidates, with the ids still pending and what was skipped, so a caller
// can record them atomically with the candidates (a review re-run's per-document counts survive a restart during the critic).
export async function extractInto(doc: { id: string, filename: string, title: string, content: string }, passages: { id: string, text: string }[], storeAfter?: Promise<unknown>, onCritic?: () => void, onStored?: (r: { created_ids: string[], skipped_by_status: Record<string, number> }) => void, queuedAt?: string) {
  const db = useDb()
  const projectId = pid()
  // A reference source is never read by AI review (server/utils/document-role.ts): refused before the model call, and again
  // below in the storing transaction, so a run that a switch to reference overtook stores nothing.
  if (roleOfDocument(doc.id) === 'reference') throw referenceRefusal(doc.title, doc.id)
  const { candidates: drafts, document_kind, prompt_version: extractVersion } = await extractCandidates({ id: doc.id, filename: doc.filename, title: doc.title, text: doc.content, names: knownNames() })
  await storeAfter?.catch(() => {})
  // The model call can take a minute: a project reset (demo load) in the meantime removes the document it read.
  if (!db.prepare('select 1 from documents where id = ? and project_id = ?').get(doc.id, projectId)) throw new Error('The document was removed while the AI was reading it.')
  if (roleOfDocument(doc.id) === 'reference') throw referenceRefusal(doc.title, doc.id)
  const model = modelInfo()
  if (document_kind) setKindFromAi(doc.id, document_kind === 'story' ? 'scene' : 'lore', model.id)
  const recording = (db.prepare('select origin from documents where id = ?').get(doc.id) as { origin: string } | undefined)?.origin === 'recording'
  const citesHere = db.prepare('select 1 from evidence where fact_id = ? and document_id = ?')
  const created: string[] = []
  let late: ReturnType<typeof judgePendingCandidates> | undefined
  const unverifiedIds = new Set<string>()
  const skipped: Record<string, number> = {}
  tx(() => {
    if (roleOfDocument(doc.id) === 'reference') throw referenceRefusal(doc.title, doc.id)
    // A background job (`queuedAt`) that a switch with auto_extract off overtook stores nothing (c203; extractions.ts).
    if (queuedAt && offSwitchSince(doc.id, queuedAt)) throw notReadRefusal()
    // The identity set is read here, under the transaction's write lock: what was decided, added or deleted while the AI read
    // (another request, an operator's purge) is what the new candidates are compared with.
    const identity = candidateIdentity(projectId)
    for (const c of drafts) {
      const { keys, tFrom, tTo, day } = identity.keysOf(c)
      const already = identity.already(keys, () => !!findQuotePassage(passages, c.quote))
      if (already) {
        skipped[already.status] = (skipped[already.status] ?? 0) + 1
        const match = recording && already.status === 'pending' ? findQuotePassage(passages, c.quote) : null
        if (match && !citesHere.get(already.id, doc.id)) {
          db.prepare('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, project_id) values (?, ?, ?, ?, ?, 1, ?)')
            .run(newId('ev'), already.id, doc.id, match.passage.id, match.quote, projectId)
          audit('candidate.evidence_added', 'fact', already.id, { document_id: doc.id, title: doc.title, passage_id: match.passage.id, quote: match.quote, from: 'recording', model_id: model.id })
        }
        continue
      }
      const factId = newId('fact')
      identity.remember(keys, { id: factId, status: 'pending' })
      const match = findQuotePassage(passages, c.quote)
      const passage = match?.passage
      const precision = c.time ? (c.time.precision ?? 'exact') : null
      db.prepare(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision,
        status, confidence, origin, model_id, created_at, project_id, subject_type, object_type) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)`)
        .run(factId, c.kind, c.subject, c.predicate, c.object ?? null, c.value == null ? null : String(c.value), c.statement, tFrom, tTo,
          timeLabel(tFrom, tTo, precision, day), precision, c.confidence ?? null, `model:${extractVersion}`, model.id, now(), projectId,
          c.subject_type ?? null, c.object ? (c.object_type ?? null) : null)
      db.prepare('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, project_id) values (?, ?, ?, ?, ?, ?, ?)')
        .run(newId('ev'), factId, doc.id, passage?.id ?? null, match?.quote ?? c.quote ?? '', passage ? 1 : 0, projectId)
      audit('candidate.created', 'fact', factId, { document_id: doc.id, quote_verified: !!passage, model_id: model.id })
      created.push(factId)
      if (!passage) unverifiedIds.add(factId)
    }
    linkFactsByName(created) // every candidate is on its names' pages (c184), in the transaction that stores it
    // The document got a newer version while the AI was reading this one (a background run: an agent writes v1, then v2 a few
    // seconds later). What was just stored is judged against the latest version here, in the same transaction, exactly as an
    // older version's pending candidates are when a new version arrives: still there = cites the latest version; changed or
    // gone = rejected automatically, naming it. Never left pending on a version nobody reads any more.
    const latest = db.prepare(`select l.id, l.filename, l.name, l.title, l.version, l.folder_id from documents d
      join documents l on l.project_id = d.project_id and l.filename = d.filename where d.id = ? order by l.version desc limit 1`).get(doc.id) as { id: string, filename: string, name: string, title: string, version: number, folder_id: string | null } | undefined
    if (latest && latest.id !== doc.id && created.length) {
      const latestPassages = db.prepare('select id, text, start_line from passages where document_id = ? order by ordinal').all(latest.id) as { id: string, text: string, start_line: number }[]
      late = judgePendingCandidates(latest.filename, latest.id, latest.version, latestPassages, { name: latest.name, title: latest.title, folder: folderPath(latest.folder_id) }, created)
    }
    onStored?.({ created_ids: created.filter(id => !late?.rejectedIds.includes(id)), skipped_by_status: skipped })
  })
  // Candidates rejected for a newer version aren't this run's proposals any more: not counted as created, not sent to the critic.
  const stillPending = created.filter(id => !late?.rejectedIds.includes(id))
  const unverified = stillPending.filter(id => unverifiedIds.has(id)).length
  // The AI critic reads the new verified candidates next. Its opinion is advice on the review queue; failing must not lose them.
  let critic: Awaited<ReturnType<typeof runCritic>> | null = null
  let criticError: string | null = null
  try {
    if (stillPending.length) onCritic?.()
    critic = await runCritic(stillPending)
  } catch (e) {
    criticError = plainOf(e)
    audit('job.failed', 'document', doc.id, { step: 'critic', error: criticError })
  }
  // The AI ran: a calendar suggestion a wallet refusal left waiting is asked now (calendar-suggest.ts; not awaited).
  void retryCalendarSuggestion(projectId)
  return { proposed: drafts.length, created: stillPending.length, created_ids: stillPending, rejected_newer_version: late?.rejected ?? 0, moved_to_newer_version: late?.moved ?? 0, critic, critic_error: criticError, unverified, skipped: Object.values(skipped).reduce((a, b) => a + b, 0), skipped_by_status: skipped, model }
}

// The AI said what the text is (story or reference): the document takes that kind unless a person or the manuscript split set
// it (kind_source), and never for a recording. Every version of the document follows, as with a Library type change.
function setKindFromAi(documentId: string, kind: string, modelId: string) {
  const db = useDb()
  const d = db.prepare('select filename, name, title, kind, kind_source, origin from documents where id = ? and project_id = ?').get(documentId, pid()) as { filename: string, name: string, title: string, kind: string, kind_source: string | null, origin: string } | undefined
  if (!d || d.origin === 'recording' || !AI_MAY_SET.includes(d.kind_source ?? '')) return
  if (d.kind === kind && d.kind_source === 'ai') return
  db.prepare(`update documents set kind = ?, kind_source = 'ai' where project_id = ? and filename = ?`).run(kind, pid(), d.filename)
  if (d.kind !== kind) audit('document.kind_detected', 'document', documentId, { filename: d.name, title: d.title, from: d.kind, to: kind, model_id: modelId })
}
