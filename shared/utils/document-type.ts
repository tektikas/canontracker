// A document's library type and, for Works, its state (card c180, v1.1.0 contract § Library). Shared by the API and the UI.
// The type is a person's choice and only a person changes it (POST /api/library/type, human-only): no model, extraction, agent or
// MCP token sets one. It is set on every version row of a document; a new version inherits it; folders, archive, titles and
// kinds never change it.
// - works: the story's own text (book > part > chapter). Its state: draft | finished | published (a new Works document starts draft).
// - world: the story world's decided rules and history.
// - research: real-world knowledge. A separate realism axis: never a conflict (shared/utils/precedence.ts).
// - notes: information, not facts.
// documents.role (c168) is derived from the type for the code that reads it: works / world = canon (AI review reads it),
// research / notes = reference (never yields an AI candidate). The type is not the kind (scene, lore, character…).
import type { DocumentRole } from './document-role'

export const DOCUMENT_TYPES = ['works', 'world', 'research', 'notes'] as const
export type LibraryType = typeof DOCUMENT_TYPES[number]
export const WORK_STATES = ['draft', 'finished', 'published'] as const
export type WorkState = typeof WORK_STATES[number]

export const TYPE_LABELS: Record<LibraryType, string> = { works: 'Works', world: 'World', research: 'Research', notes: 'Notes' }
export const WORK_STATE_LABELS: Record<WorkState, string> = { draft: 'Draft', finished: 'Finished', published: 'Published' }

export const isDocumentType = (v: unknown): v is LibraryType => DOCUMENT_TYPES.includes(v as LibraryType)
export const isWorkState = (v: unknown): v is WorkState => WORK_STATES.includes(v as WorkState)

/** The role the c168 code paths read: Works and World are canon sources, Research and Notes reference. */
export const roleOfType = (t: LibraryType): DocumentRole => (t === 'works' || t === 'world' ? 'canon' : 'reference')

// Kinds that are the story's own text: a scene (a chapter in a prose project, every chapter of a split manuscript) or a recording.
export const WORKS_KINDS = ['scene', 'recording'] as const
/** A manuscript chapter's file name (shared/utils/manuscript.ts: `<book>-ch-NNN.md`; `-ch-000` is the front matter, not a chapter). */
const CHAPTER_NAME = /-ch-(?!000)\d{3}\.[a-z]+$/i

/** The type a document gets when no person chose one (the existing-data mapping, and an upload or save that names none):
 * reference = Notes; a canon source = Works when its kind is the story's own text (or it is a manuscript chapter), else World. */
export function defaultDocumentType(role: DocumentRole | null | undefined, kind: string, name = ''): LibraryType {
  if (role === 'reference') return 'notes'
  return (WORKS_KINDS as readonly string[]).includes(kind) || CHAPTER_NAME.test(name) ? 'works' : 'world'
}

/** The state stored with a type: Works keep the given one (default draft), every other type none. */
export const workStateFor = (type: LibraryType, state?: WorkState | null): WorkState | null => (type === 'works' ? state ?? 'draft' : null)

/** "Works · finished", "World". */
export const documentTypeText = (type: LibraryType, state?: WorkState | null) => (type === 'works' && state ? `${TYPE_LABELS.works} · ${WORK_STATE_LABELS[state].toLowerCase()}` : TYPE_LABELS[type])

/** A cited source's standing next to a fact (c191): "Works · finished", "World", "Notes", and "Research (not canon)", since a
 * Research document is real-world knowledge, never one side of a conflict (shared/utils/precedence.ts). */
export const sourceStandingText = (type: LibraryType, state?: WorkState | null) => (type === 'research' ? `${TYPE_LABELS.research} (not canon)` : documentTypeText(type, state))
