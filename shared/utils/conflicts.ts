// Shared conflict counting, formatting, and "Make this a change" side selection.
// One counting function (`countOpenConflicts`) is used by /api/stats and every page that counts open conflict severities.

export interface OpenConflictCounts {
  open_conflicts: number
  open_hard: number
  open_soft: number
  open_between_drafts: number
}

/** Counts open conflicts by severity, keeping draft-vs-draft possible dependencies apart from ordinary hard/soft conflicts. */
export function countOpenConflicts(
  list: { status: string, severity: string, between_drafts?: boolean }[],
): OpenConflictCounts {
  let open_hard = 0
  let open_soft = 0
  let open_between_drafts = 0
  for (const c of list) {
    if (c.status !== 'open') continue
    if (c.between_drafts) open_between_drafts++
    else if (c.severity === 'hard') open_hard++
    else open_soft++
  }
  return {
    open_conflicts: open_hard + open_soft + open_between_drafts,
    open_hard,
    open_soft,
    open_between_drafts,
  }
}

/** "2 hard · 3 soft" or "2 hard · 3 soft · 4 between drafts" (Home workflow and Conflicts header). */
export function formatOpenConflictCounts(
  c: Pick<OpenConflictCounts, 'open_hard' | 'open_soft' | 'open_between_drafts'>,
): string {
  const base = `${c.open_hard} hard · ${c.open_soft} soft`
  return c.open_between_drafts ? `${base} · ${c.open_between_drafts} between drafts` : base
}

/** Sidebar sub-line under Conflicts: omits zero parts; undefined when nothing is open. */
export function sidebarConflictCounts(
  c?: Pick<OpenConflictCounts, 'open_hard' | 'open_soft' | 'open_between_drafts'> | null,
): string | undefined {
  if (!c) return undefined
  const parts = [
    c.open_hard && `${c.open_hard} hard`,
    c.open_soft && `${c.open_soft} soft`,
    c.open_between_drafts && `${c.open_between_drafts} between drafts`,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : undefined
}

/** True only when at least one ordinary (non-between-drafts) conflict is open (controls red badge in sidebar). */
export function hasOrdinaryOpenConflicts(
  c?: Pick<OpenConflictCounts, 'open_hard' | 'open_soft'> | null,
): boolean {
  return !!(c && (c.open_hard > 0 || c.open_soft > 0))
}

export interface ConflictSideRef {
  id: string
  status: string
  statement: string
}

export interface ConflictChangeOption {
  side: 'left' | 'right'
  fact: ConflictSideRef
  other: ConflictSideRef
}

/** Which side(s) of an open conflict to offer for "Make this a change":
 * - when one side stands by precedence (and they are not both published), offer only the other side;
 * - when neither stands, or both are published, offer both sides;
 * - a side whose fact is no longer canon is never offered. */
export function conflictChangeTargets(c: {
  left: ConflictSideRef
  right: ConflictSideRef
  precedence?: {
    left_published?: boolean
    right_published?: boolean
    stands?: 'left' | 'right' | 'tie' | null
  } | null
}): { mode: 'single' | 'both', options: ConflictChangeOption[] } {
  const leftCanon = c.left.status === 'canon'
  const rightCanon = c.right.status === 'canon'
  const bothPublished = !!(c.precedence?.left_published && c.precedence?.right_published)
  const stands = c.precedence?.stands

  if (!bothPublished && stands === 'left') {
    return { mode: 'single', options: rightCanon ? [{ side: 'right', fact: c.right, other: c.left }] : [] }
  }
  if (!bothPublished && stands === 'right') {
    return { mode: 'single', options: leftCanon ? [{ side: 'left', fact: c.left, other: c.right }] : [] }
  }
  const options: ConflictChangeOption[] = []
  if (leftCanon) options.push({ side: 'left', fact: c.left, other: c.right })
  if (rightCanon) options.push({ side: 'right', fact: c.right, other: c.left })
  return { mode: 'both', options }
}

/** Short leading words of a fact statement for "Change A: …" / "Change B: …" buttons. */
export function firstWords(statement: string, maxChars = 34): string {
  const clean = statement.trim().replace(/\s+/g, ' ')
  if (clean.length <= maxChars) return clean
  const cut = clean.slice(0, maxChars)
  const sp = cut.lastIndexOf(' ')
  return `${(sp >= 12 ? cut.slice(0, sp) : cut).replace(/[.,;:!?-]+$/, '')}…`
}

/** Prefilled rationale for a change started from an open conflict (editable, capped at the server's 2,000 char limit). */
export function conflictPrefillRationale(rationale: string | null | undefined, otherStatement: string): string {
  const parts = [rationale?.trim(), `Conflicts with: ${otherStatement.trim()}`].filter(Boolean)
  const text = parts.join(' ')
  return text.length > 2000 ? `${text.slice(0, 1999)}…` : text
}
