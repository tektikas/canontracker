// Precedence between sources (card c180, v1.1.0 contract § Library): the one place the rule lives.
//   published Works > finished Works > draft Works > World > Notes
// Between two published Works the earlier in reading order wins. Research is a separate realism axis: it has no rank and is
// never one side of a conflict (null). Equal ranks otherwise tie (0): how they are told apart is the caller's (v1.2.0 warnings).
// A fact's standing comes from its source's type and state, read from the cited document's latest version: derived on read,
// never stored on the fact, and never from how the fact was accepted (accept means "the text says this").
import type { LibraryType, WorkState } from './document-type'

export interface SourceStanding {
  type: LibraryType
  work_state?: WorkState | null
  /** Reading order position (lower = earlier), used only between two published Works. */
  order?: number | null
}

const RANK: Record<string, number> = { 'works:published': 5, 'works:finished': 4, 'works:draft': 3, 'world': 2, 'notes': 1 }

/** How binding a source is: 5 published Works … 1 Notes; null for Research (no rank, never a conflict). A Works document with
 * no state reads as a draft (a new Works document starts draft). */
export function precedenceRank(s: Pick<SourceStanding, 'type' | 'work_state'>): number | null {
  if (s.type === 'research') return null
  return RANK[s.type === 'works' ? `works:${s.work_state ?? 'draft'}` : s.type] ?? null
}

/** > 0: `a` wins; < 0: `b` wins; 0: equal standing; null: Research on either side (a realism note, never a conflict). */
export function comparePrecedence(a: SourceStanding, b: SourceStanding): number | null {
  const ra = precedenceRank(a)
  const rb = precedenceRank(b)
  if (ra == null || rb == null) return null
  if (ra !== rb) return ra - rb
  // Two published Works: the earlier in reading order wins (a later book can't silently retcon an earlier one).
  if (ra === RANK['works:published'] && a.order != null && b.order != null && a.order !== b.order) return b.order - a.order
  return 0
}

/** The source that wins, or null when they tie or Research is involved. */
export function prevailing<T extends SourceStanding>(a: T, b: T): T | null {
  const c = comparePrecedence(a, b)
  return c == null || c === 0 ? null : c > 0 ? a : b
}
