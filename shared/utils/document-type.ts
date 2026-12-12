// A document's library type and, for Works, its state (card c180, v1.1.0 contract § Library). Shared by the API and the UI.
// A person or a full-access agent chooses the type. Only a person may change it when that would close pending candidates.
// It is set on every version row of a document; a new version inherits it; folders, archive, titles and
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

const TYPE_LABELS = { world: 'World', research: 'Research', notes: 'Notes' }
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

// One visible type, including for older rows where kind and type were picked independently.
export const WORLD_KINDS = ['lore', 'character', 'location', 'quest', 'dialogue', 'other'] as const
export type WorldKind = typeof WORLD_KINDS[number]
export const isWorldKind = (kind: unknown): kind is WorldKind => WORLD_KINDS.includes(kind as WorldKind)
export const WORLD_LABELS = {
  lore: 'Lore', character: 'Character', location: 'Location', quest: 'Quest', dialogue: 'Dialogue', other: 'Other',
} as const
const WORLD_ICONS = { lore: 'canon', character: 'character', location: 'location', quest: 'quest', dialogue: 'dialogue', other: 'file' } as const
export interface DocumentTypeInfo { type: LibraryType, work_state?: WorkState | null, kind?: string | null }

function displayType({ type, work_state, kind }: DocumentTypeInfo, medium?: string | null) {
  if (type === 'works') {
    const recording = kind === 'recording'
    const name = recording ? 'Recording' : medium === 'prose' ? 'Chapter' : 'Scene'
    return { label: work_state ? `${name} · ${work_state}` : name, icon: recording ? 'mic' : 'scene', order: recording ? 1 : 0 } as const
  }
  if (type === 'world') {
    if (isWorldKind(kind)) return { label: `World · ${WORLD_LABELS[kind]}`, icon: WORLD_ICONS[kind], order: 3 + WORLD_KINDS.indexOf(kind) } as const
    return { label: 'World', icon: 'canon', order: 2 } as const
  }
  return { label: TYPE_LABELS[type], icon: type === 'research' ? 'research' : 'note', order: 3 + WORLD_KINDS.length + Number(type === 'notes') } as const
}
export const typeLabel = (doc: DocumentTypeInfo, medium?: string | null) => displayType(doc, medium).label
export const typeIcon = (doc: DocumentTypeInfo) => displayType(doc).icon
/** Group current document labels without disturbing the order inside a group or the stored impact paths. */
export function impactGroups<T extends Partial<DocumentTypeInfo>>(docs: T[], medium?: string | null) {
  const groups = new Map<string, { label: string, icon: ReturnType<typeof typeIcon>, order: number, items: T[] }>()
  for (const doc of docs) {
    const info = doc.type ? displayType({ ...doc, type: doc.type }, medium) : { label: 'Document', icon: 'file' as const, order: Infinity }
    if (!groups.has(info.label)) groups.set(info.label, { ...info, items: [] })
    groups.get(info.label)!.items.push(doc)
  }
  return [...groups.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label))
}

export const sourceStandingText = (doc: DocumentTypeInfo, medium?: string | null) => doc.type === 'research' ? 'Research (not canon)' : typeLabel(doc, medium)
