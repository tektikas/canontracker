// A document's role (card c168), shared by the API and the UI. Not its kind (scene, lore, character…: what the text IS): the
// role says whether automatic AI review reads it.
// - canon: a canon source. Extraction reads it and proposes candidates for Review (the default; every older document).
// - reference: research material. Searchable, read by Research (labelled as the project's reference, not canon, not the
//   web), never extracted: no AI candidate ever comes from it. A person may still add a fact from a selection.
export const DOCUMENT_ROLES = ['canon', 'reference'] as const
export type DocumentRole = typeof DOCUMENT_ROLES[number]
export const ROLE_LABELS: Record<DocumentRole, string> = { canon: 'Canon source', reference: 'Reference' }
export const isDocumentRole = (v: unknown): v is DocumentRole => DOCUMENT_ROLES.includes(v as DocumentRole)
/** The rationale a role switch writes on the pending candidates it closes ("Source set to reference by Ada on 2026-12-05"). */
export const roleClosedRationale = (name: string, at: string) => `Source set to reference by ${name} on ${at.slice(0, 10)}`
