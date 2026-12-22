// What POST /api/library/type answers (server/utils/document-role.ts typePreview / setDocumentTypes), as the Library and the
// document page read it (LibraryTypeDialog).
export type WorldKindChoice = WorldKind | null | 'keep'
export interface TypeChoice { type: LibraryType, state?: WorkState, kind?: WorldKindChoice }
export function typeFields({ type, state, kind }: TypeChoice) {
  if (type === 'works') return { type, work_state: state }
  if (type === 'world' && kind !== undefined && kind !== 'keep') return { type, kind }
  return { type }
}

export interface TypePreview { documents: number, changing: number, unchanged: number, resuming: number, closing: number, keeping: number, canon_citing: number, reading: number, not_read: number, role_changing: number, unpublishing?: number, unprotecting_facts?: number, unquoted_facts?: number }
export interface TypeChange {
  documents: number, failed: number, closed: number
  changed: { id: string, title: string, outcome: string, reason?: string, from: 'canon' | 'reference', to: 'canon' | 'reference', kind_to: string, type_to: LibraryType, state_to: WorkState | null, closed: number, read?: boolean, extraction?: { status: string, queued_at: string } }[]
}

/** The words for what POST /api/library/type did, one sentence per kind of outcome, so a failing document never hides the others:
 * `ok` is what worked (null when nothing did), `failed` names each document that didn't change and why. Library and document page. */
export function typeChangeText(r: TypeChange, medium?: string | null): { ok: string | null, failed: string | null } {
  const done = r.changed.filter(c => c.outcome !== 'failed')
  const targets = new Set(done.map(c => typeLabel({ type: c.type_to, work_state: c.state_to, kind: c.kind_to }, medium)))
  const failed = r.changed.filter(c => c.outcome === 'failed')
  const names = (list: typeof done) => (list.length <= 2 ? list.map(c => `“${c.title}”`).join(' and ') : counted(list.length, 'document'))
  const be = (n: number) => (n === 1 ? 'is' : 'are')
  const reading = done.filter(c => c.outcome === 'queued')
  const resumed = done.filter(c => c.outcome === 'resumed')
  const running = done.filter(c => c.outcome === 'already_running')
  const after = done.filter(c => c.outcome === 'queued_after_current')
  // Back to Works or World in a project where the AI doesn't read new sources by itself (c203): nothing was read.
  const notRead = done.filter(c => c.read === false && c.from === 'reference' && c.to === 'canon')
  return {
    ok: done.length ? [
      `Set ${counted(done.length, 'document')} to ${[...targets].join(' and ')}.`,
      r.closed ? `${counted(r.closed, 'waiting candidate')} closed.` : '',
      reading.length ? `The AI is reading ${names(reading)} now.` : '',
      resumed.length ? `${names(resumed)} ${be(resumed.length)} read again: an earlier read was cut off before it finished. The AI is reading ${resumed.length === 1 ? 'it' : 'them'} now.` : '',
      running.length ? `${names(running)} ${be(running.length)} already being read.` : '',
      after.length ? `${names(after)} ${be(after.length)} still being read; ${after.length === 1 ? 'it is' : 'they are'} read again when that ends.` : '',
      notRead.length ? `AI won’t read ${notRead.length === 1 ? 'it' : 'them'} now. Use Create entity or Re-extract when you’re ready.` : '',
    ].filter(Boolean).join(' ') : null,
    failed: failed.length ? failed.map(c => `“${c.title}” didn’t change: ${c.reason}`).join(' ') : null,
  }
}
