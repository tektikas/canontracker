// Research: shared by the API (research agent, notes) and the UI (verdict badges, the project's research profile).

export const VERDICTS = {
  established: { label: 'Established', tone: 'good' },
  speculative: { label: 'Plausible but speculative', tone: 'warn' },
  contradicts: { label: 'Contradicts known science or history', tone: 'bad' },
  unknown: { label: 'Unknown', tone: 'neutral' },
} as const
export type Verdict = keyof typeof VERDICTS

// The model said "established" but `weak` of its `claims` have no verified source or calculation, so the app shows it as
// speculative. A structured field the (English) UI words; the AI's own text (answer, why) stays in the project's language.
export interface VerdictSettled { weak: number, claims: number }
export const settledText = (s: VerdictSettled) =>
  `${s.claims ? `${s.weak} of ${s.claims} claim${s.claims === 1 ? '' : 's'}` : 'The answer'} ${s.weak === 1 || !s.claims ? 'has' : 'have'} no verified source or calculation, so it is not shown as established.`
// What backs a research answer, counted: for the line under it (UI chrome, never in the AI's text).
export interface SourceTally { verified: number, unverified: number, not_checked: number, model_claims: number }
export const tallyText = (t: SourceTally) => {
  const parts = [t.verified && `${t.verified} verified`, t.unverified && `${t.unverified} unverified`, t.not_checked && `${t.not_checked} not text-checked`].filter(Boolean)
  return [parts.length ? `Sources: ${parts.join(', ')}.` : 'No sources.', t.model_claims ? `${t.model_claims} claim${t.model_claims === 1 ? '' : 's'} from model knowledge, unverified.` : ''].filter(Boolean).join(' ')
}

// verified: the quote was found on the fetched page. unverified: the page could not be read or the quote is not on it.
// not_checked: the page is a PDF (no text extraction without a heavy dependency).
export type SourceStatus = 'verified' | 'unverified' | 'not_checked'
// kind 'reference': a passage of one of the project's reference documents (c168; research material the team uploaded: not canon,
// not the web). url is '' and document_id / passage_id / line say where; verified = the quote is word for word in that passage.
export interface ResearchSource { n: number, url: string, title: string, quote: string, status: SourceStatus, reason: string | null, kind?: 'reference', document_id?: string, passage_id?: string | null, line?: number | null }
// basis: source (cited pages), calculator (a tool this run called), model (no source: model knowledge, unverified).
export interface ResearchClaim { text: string, basis: 'source' | 'calculator' | 'model', sources: number[], tool: string | null }
/** A source address we store, fetch and link: https only (a model-cited javascript: or data: URL must never become a link)
 * and no user:password@ part (a download never sends URL-derived credentials). '' for anything else. */
export function sourceHref(raw: string) {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''
  } catch {
    return ''
  }
}
export interface ResearchCalculation { name: string, args: Record<string, unknown>, result: unknown, assumptions: string[], error: string | null }

export const RESEARCH_FIELDS = { '': 'Not set', history: 'History', crime: 'Crime', science_fiction: 'Science fiction', other: 'Other' } as const
export interface ResearchProfile { field: keyof typeof RESEARCH_FIELDS, period: string, place: string, legal_system: string, notes: string }
export const PROFILE_LIMITS = { period: 200, place: 200, legal_system: 200, notes: 2000 } as const

export function researchProfile(raw: string | null | undefined): ResearchProfile {
  let p: Record<string, unknown> = {}
  try {
    p = JSON.parse(raw || '{}') ?? {}
  } catch { /* an unreadable profile reads as empty */ }
  const text = (k: keyof typeof PROFILE_LIMITS) => (typeof p[k] === 'string' ? p[k] as string : '')
  const field = typeof p.field === 'string' && Object.hasOwn(RESEARCH_FIELDS, p.field) ? p.field as ResearchProfile['field'] : ''
  return { field, period: text('period'), place: text('place'), legal_system: text('legal_system'), notes: text('notes') }
}
