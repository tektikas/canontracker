import { isDetailPredicate } from './detail.ts'
import { parseStoryRange } from './story-time.ts'

// What a decision sheet showed for one candidate, as one comparable string: the wording and triple, the answer (value) and story
// time, each quote with the passage and document version it cites (and how far behind the latest version that is), and the merge
// mappings that rename it on accept. The page sends it with the id; the server rebuilds it from the database and refuses the
// decision if anything differs, so a bulk acceptance or a merge only ever covers what the person read.
export interface ShownCandidate {
  statement: string, subject: string, predicate: string, object: string | null
  // The detail's answer and the story time as stored (time_label is what the row shows; the numbers and precision are what rules read).
  value?: string | null, time_label?: string | null, t_from?: number | null, t_to?: number | null, precision?: string | null
  evidence: { id: string, passage_id: string | null, document_id: string, document_title: string, document_version: number, latest_version: number, start_line: number | null, quote: string, verified: number | boolean, support: string }[]
  identity: { role: string, from: string, to: string }[]
}
// Most candidates one accept-verified request takes; the bulk sheet sends a longer confirmed list in batches of this size.
export const BULK_MAX = 500
// The wording, citations and merge mappings: what the AI critic's opinion is stored against (`critic_opinions.seen`). Time and value
// are not in it on purpose: an opinion is about the wording, and every stored `seen` was made this way.
const wordingParts = (f: ShownCandidate) => [
  f.statement, f.subject, f.predicate, f.object ?? null,
  f.evidence.map(e => [e.id, e.passage_id, e.document_id, e.document_title, e.document_version, e.latest_version, e.start_line, e.quote, !!e.verified, e.support]),
  f.identity.map(i => [i.role, i.from, i.to]),
]
export const criticFingerprint = (f: ShownCandidate) => JSON.stringify(wordingParts(f))
// What a person decides on (accept-verified, merge): everything above plus the answer and the story time (a merge that only
// sets a time changes this fingerprint so a stale request never accepts a time its sender never saw). The AI critic's opinion
// is not part of it (c171): keeps narrow nothing, and current flags are skipped server-side before the fingerprint check (c221).
export const candidateFingerprint = (f: ShownCandidate) => JSON.stringify([
  ...wordingParts(f),
  [f.value ?? null, f.time_label ?? null, f.t_from ?? null, f.t_to ?? null, f.precision ?? null],
])

// The AI critic's opinion on a pending candidate (server/utils/critic.ts). Advice only: it never changes a fact.
export const CRITIC_VERDICTS = { keep: 'Keep', reject: 'Reject', needs_edit: 'Needs edit' } as const
export const CRITIC_REASONS = {
  figurative: 'Figurative',
  not_stated: 'Not stated in the passage',
  ambiguous_time_place: 'Ambiguous time or place',
  duplicate: 'Duplicate',
  wrong_subject: 'Wrong subject',
  ok: 'Stated in the passage',
} as const
export type CriticVerdict = keyof typeof CRITIC_VERDICTS
export type CriticReason = keyof typeof CRITIC_REASONS
export type CriticFlag = Exclude<CriticVerdict, 'keep'>
// A current AI flag (reject or needs edit) that takes a candidate out of bulk accept and shows a badge in the queue (c221).
// A keep proves nothing; a stale opinion (about an earlier form) shows no badge and does not count.
export const criticFlag = (critic?: { verdict: CriticVerdict, current: boolean } | null): CriticFlag | null =>
  (critic?.current && (critic.verdict === 'reject' || critic.verdict === 'needs_edit') ? critic.verdict : null)
// time: the corrected story time as a label ("D3 14:00", "~ D3", "D3 14:00 – D3 16:00"), null = no time.
export interface CriticSuggestion { statement: string, subject: string, predicate: string, object: string | null, time: string | null }
export interface CriticDraft { fact_id: string, verdict: CriticVerdict, reason: CriticReason, duplicate_of: string | null, explanation: string, suggestion: CriticSuggestion | null }
// What the Critic was asked about one candidate: its statement and structured fields, the canon ids it was shown, and the
// source text it read (kind and text: for the object rule in cleanOpinions).
export interface CriticAsked { statement: string, subject: string, predicate: string, object: string | null, time_label: string | null, canon: Set<string>, kind?: string, text?: string }

// A time label as stored or shown ("D3 14:00", "~ D3", "D3 14:00 – D3 16:00", "until D3 10:00") → its From / Until parts and
// whether it is approximate: the form the edit fields and parseStoryRange take.
export function splitTimeLabel(label?: string | null) {
  const s = (label ?? '').trim()
  const approximate = s.startsWith('~')
  const rest = s.replace(/^~\s*/, '')
  if (/^until\s/i.test(rest)) return { from: '', to: rest.replace(/^until\s+/i, ''), approximate }
  const [from = '', to = ''] = rest.split(/\s+(?:–|—|-|to)\s+/)
  return { from, to, approximate }
}
// The story time a label means, comparable across spellings ("D3" = "D3 – D3"); undefined when it doesn't parse.
const timeKey = (label: string | null) => {
  const { from, to, approximate } = splitTimeLabel(label)
  const r = parseStoryRange(from, to)
  if (r.bad) return undefined
  if (r.from != null && r.to != null && r.to < r.from) return 'reversed' // reversed range: the whole suggestion is dropped
  return r.from == null && r.to == null ? 'none' : JSON.stringify([r.from, r.to, approximate])
}
// A batch flag (reject / needs edit) after its two single-candidate rereads (null = the call failed, [] = nothing usable):
// a keep from either reread wins (that reread's opinion); the flag stands, with its first opinion, only if both rereads
// returned a flagging opinion. Anything else is unconfirmed: no opinion is stored, and `why` goes in model_calls.
export function confirmFlag(first: CriticDraft, rereads: (CriticDraft[] | null)[]): { draft: CriticDraft | null, why: string } {
  const got = rereads.map(r => r?.[0])
  const keep = got.find(o => o?.verdict === 'keep')
  if (keep) return { draft: keep, why: '' }
  if (got.length >= 2 && got.every(o => o)) return { draft: first, why: '' }
  return { draft: null, why: `unconfirmed ${first.verdict}: ${got.filter(o => !o).length} of ${got.length} rereads failed or gave no opinion` }
}
const norm = (v: string | null) => (v ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const same = (a: string | null, b: string | null) => norm(a) === norm(b)
export const WORDING_ONLY = 'Suggested a wording change only; who, what, where and when stay as they are.'
export const OTHER_PARTY = 'Suggested another party of the same fact as its object; the one the candidate names is in the passage too.'
// Facts the conflict rules read by their object (shared/../server/utils/analysis.ts): there, a different object is a different fact.
const conflictRead = (c: CriticAsked) => ['located_at', 'travel_time', 'rule'].includes(c.predicate) || isDetailPredicate(c.predicate) || ['relationship', 'rule'].includes(c.kind ?? '')

// Model output → opinions we can show. One per asked candidate; anything that doesn't hold together is dropped and counted:
// an unknown id or label, an opinion whose echoed statement isn't the candidate's (it was written about another candidate in
// the batch), keep without reason "ok" (or "ok" without keep), "duplicate" without a canon id the Critic was actually shown
// for that candidate, "needs edit" without a full suggestion or with a time that doesn't parse. "Needs edit" is for corrections
// conflicts and impact read: a suggestion that leaves subject, predicate, object and time as they are is a wording nit, so it
// becomes a keep (counted as softened). So does one that only swaps the object for another party when the candidate's own
// object is named in the text the Critic read, unless the conflict rules read that fact by its object (place, travel,
// relationship, rule): "refuses Ysolde" and "refuses the bridge" are the same refusal. A suggestion carries no quote: the quote stays the verified one.
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '')
export function cleanOpinions(raw: unknown, asked: Map<string, CriticAsked>) {
  const list = Array.isArray(raw) ? raw : []
  const seen = new Set<string>()
  let softened = 0
  const why: string[] = [] // why each dropped one was dropped, for the model_calls trace
  const drop = (reason: string) => { why.push(reason); return [] }
  const kept = list.flatMap((o): CriticDraft[] => {
    const id = text(o?.id, 80), reason = text(o?.reason, 40) as CriticReason
    let verdict = text(o?.verdict, 20) as CriticVerdict
    let explanation = text(o?.explanation, 300)
    const c = asked.get(id)
    if (!c) return drop('not asked')
    if (seen.has(id)) return drop('second opinion')
    if (!Object.hasOwn(CRITIC_VERDICTS, verdict) || !Object.hasOwn(CRITIC_REASONS, reason) || !explanation) return drop('malformed')
    if (!same(text(o?.statement, 600), c.statement)) return drop('about another candidate')
    if ((verdict === 'keep') !== (reason === 'ok')) return drop('verdict and reason disagree')
    const dup = text(o?.duplicate_of, 80)
    if (reason === 'duplicate' && !c.canon.has(dup)) return drop('duplicate of no canon shown')
    let suggestion: CriticSuggestion | null = null
    if (verdict === 'needs_edit') {
      const s = o?.suggestion
      suggestion = { statement: text(s?.statement, 500), subject: text(s?.subject, 120), predicate: text(s?.predicate, 80), object: text(s?.object, 120) || null, time: text(s?.time, 60).replace(/^(?:-|none|null|n\/a)$/i, '') || null }
      if (!suggestion.statement || !suggestion.subject || !suggestion.predicate) return drop('incomplete suggestion')
      const time = timeKey(suggestion.time)
      if (!time) return drop('suggested time unreadable')
      if (time === 'reversed') return drop('suggested time range runs backwards')
      const rest = same(suggestion.subject, c.subject) && same(suggestion.predicate, c.predicate) && time === timeKey(c.time_label)
      const wording = rest && same(suggestion.object, c.object)
      const party = rest && !!c.object && !conflictRead(c) && ` ${norm(c.text ?? '')} `.includes(` ${norm(c.object)} `)
      if (wording || party) {
        softened++
        verdict = 'keep'
        suggestion = null
        explanation = wording ? WORDING_ONLY : OTHER_PARTY
        seen.add(id)
        return [{ fact_id: id, verdict, reason: 'ok', duplicate_of: null, explanation, suggestion }]
      }
    }
    seen.add(id)
    return [{ fact_id: id, verdict, reason, duplicate_of: reason === 'duplicate' ? dup : null, explanation, suggestion }]
  })
  return { kept, dropped: list.length - kept.length, softened, why }
}
