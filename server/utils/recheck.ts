// Canon citations on an older version of their source, checked against the latest version. Derived on every read, never
// stored, so a later version (or one that restores the sentence) re-classifies at once:
//   unchanged: the quote still appears exactly once in the latest version (matched like findQuotePassage, so a change of
//              typography alone, curly to straight quotes or a line break, is unchanged).
//   outdated:  the quote is gone (count 0) or appears more than once (count > 1, so no single passage holds it): the fact has
//              LOST SUPPORT (facts.support_lost, derived). A person decides, citation by citation: propose a change, or keep it.
//   kept:      outdated, and a person kept it after checking it against the latest version (evidence.checked_version).
// c181: importing a new version re-pins every `unchanged` citation in its own transaction (repinCitations): a NEW evidence row on
// the new version (verified) and the old row stays, named `repinned_to` the new one, so the old quote still opens the revision it
// came from. Only a row with repinned_to null is a current citation: it is the only kind judged here. A re-pinned citation is
// always looked for with the ORIGINAL quote (`cited_quote`, the quote of the first row of its re-pin chain), never with a later
// row's, so an edit that put emphasis around the words ("herring at dawn" read as "_red herring_ at dawn") never widens what a
// later version must hold: restoring the first text finds the first quote again. Canon is never rejected, superseded or deleted by a version; POST /api/facts/recheck (a person) re-pins the
// `unchanged` ones that predate this (or whose version arrived by another road) the same way, and keeps outdated ones.
export type RecheckState = 'unchanged' | 'outdated' | 'kept'

export interface StaleCitation {
  evidence_id: string, fact_id: string, quote: string, cited_quote: string, document_id: string, document_key: string, version: number
  passage_id: string | null, start_line: number | null, checked_version: number | null
  latest_id: string, latest_version: number, state: RecheckState, to: { passage_id: string, start_line: number, quote: string } | null
  count: number // how many times the quote appears in the latest version: 1 = unchanged, 0 = gone, 2+ = ambiguous
}

/** How many times `quote` appears across `passages`, matched like findQuotePassage (quoteMatches: typography folded, each hit
 * still verbatim in its passage), and, when that is exactly once, the passage and the quote as that passage writes it.
 * `fold`: the caller's folds of the passages (each folded once, however many quotes are looked up). */
export function quoteOccurrences<T extends { text: string }>(passages: T[], quote: string, fold?: (p: T) => ReturnType<typeof foldQuoteText>): { count: number, passage?: T, quote?: string } {
  let count = 0
  let found: { passage: T, quote: string } | undefined
  for (const hit of passageQuoteHits(passages, quote, { recheck: true, fold })) {
    count++
    found ??= { passage: hit.passage, quote: hit.quote }
  }
  return count === 1 ? { count, ...found } : { count }
}

// A document version is immutable (new text = new id), so where a quote sits in it never changes: remembered per
// (latest document id, quote) across requests. Bounded: the oldest entry goes first.
type Occurrence = { count: number, to: StaleCitation['to'] }
const OCCURRENCES_MAX = 20_000
const occurrences = new Map<string, Occurrence>()

/** Every verified citation of a canon fact in this project that points at an older version than its source's latest.
 * `factIds`: only these facts (a page listing a few facts classifies only theirs, not the whole project). `documentKey`: only
 * citations of this document (documents.filename), as an import of its next version asks. Rows a re-pin replaced are history, never listed. */
export function staleCanonCitations(factIds?: string[], documentKey?: string): StaleCitation[] {
  const db = useDb()
  const rows = db.prepare(`select e.id evidence_id, e.fact_id, e.quote, e.document_id, d.filename document_key, d.version, e.passage_id,
      p.start_line, e.checked_version, l.id latest_id, l.version latest_version
    from evidence e join facts f on f.id = e.fact_id join documents d on d.id = e.document_id left join passages p on p.id = e.passage_id
    join documents l on l.project_id = d.project_id and l.filename = d.filename
      and l.version = (select max(x.version) from documents x where x.project_id = d.project_id and x.filename = d.filename)
    where f.project_id = ?1 and f.status = 'canon' and e.verified = 1 and d.version < l.version and e.repinned_to is null
      and (?2 is null or f.id in (select value from json_each(?2))) and (?3 is null or d.filename = ?3)
    order by f.rowid, e.rowid`).all(pid(), factIds ? JSON.stringify(factIds) : null, documentKey ?? null) as unknown as Omit<StaleCitation, 'state' | 'to' | 'count' | 'cited_quote'>[]
  // The re-pin chains of these facts (history rows): each current row's first ancestor holds the quote as it was first cited.
  const before = new Map<string, { id: string, quote: string }>()
  if (rows.length) {
    for (const h of db.prepare(`select e.id, e.quote, e.repinned_to from evidence e join facts f on f.id = e.fact_id
        where f.project_id = ?1 and f.status = 'canon' and e.repinned_to is not null and (?2 is null or f.id in (select value from json_each(?2)))
        order by e.rowid`).all(pid(), factIds ? JSON.stringify(factIds) : null) as { id: string, quote: string, repinned_to: string }[])
      if (!before.has(h.repinned_to)) before.set(h.repinned_to, h) // rows collapsed into one: the oldest is its ancestor
  }
  const citedQuote = (id: string, quote: string) => {
    const seen = new Set<string>()
    for (let b = before.get(id); b && !seen.has(b.id); b = before.get(b.id)) {
      seen.add(b.id)
      quote = b.quote
    }
    return quote
  }
  type Passage = { id: string, text: string, start_line: number }
  const passages = new Map<string, Passage[]>()
  const passagesOf = (id: string) => {
    if (!passages.has(id)) passages.set(id, db.prepare('select id, text, start_line from passages where document_id = ? order by ordinal').all(id) as Passage[])
    return passages.get(id)!
  }
  // Each passage is folded at most once per call, by passage id; only quotes not remembered yet need it.
  const folds = new Map<string, ReturnType<typeof foldQuoteText>>()
  const fold = (p: Passage) => folds.get(p.id) ?? folds.set(p.id, foldQuoteText(p.text)).get(p.id)!
  const occurrence = (documentId: string, q: string): Occurrence => {
    const key = `${documentId}\0${q}`
    let o = occurrences.get(key)
    if (!o) {
      const { count, passage: hit, quote } = quoteOccurrences(passagesOf(documentId), q, fold)
      o = { count, to: hit ? { passage_id: hit.id, start_line: hit.start_line, quote: quote! } : null }
      if (occurrences.size >= OCCURRENCES_MAX) occurrences.delete(occurrences.keys().next().value!)
      occurrences.set(key, o)
    }
    return o
  }
  return rows.map((r) => {
    const cited_quote = citedQuote(r.evidence_id, r.quote)
    const { count, to } = occurrence(r.latest_id, cited_quote)
    const state: RecheckState = to ? 'unchanged' : (r.checked_version ?? 0) >= r.latest_version ? 'kept' : 'outdated'
    return { ...r, cited_quote, state, count, to }
  })
}

/** Per fact: outdated if any of its citations is, else unchanged if any is; kept and current citations need nothing. */
export function recheckByFact(citations: StaleCitation[]) {
  const out = new Map<string, 'outdated' | 'unchanged'>()
  for (const c of citations) {
    if (c.state === 'outdated') out.set(c.fact_id, 'outdated')
    else if (c.state === 'unchanged' && !out.has(c.fact_id)) out.set(c.fact_id, 'unchanged')
  }
  return out
}

/** Re-pins citations (c181): for each `unchanged` citation, a new evidence row on the latest version (verified, same support and
 * fact), and the old row's `repinned_to` names it. The old row stays. The new row keeps the quote as it was first cited
 * (`cited_quote`) whenever the new passage holds those characters; only when it can't (an edit put emphasis inside the words, so
 * no stretch of the passage spells them) does it store the passage's own characters, as every citation does (the reader marks a
 * quote by plain search, and a verified quote is the passage's exact text). Later versions are still searched with `cited_quote`.
 * One current citation per fact, passage and quote: citations of one fact that land on the same passage with the same words
 * (two old rows of a late extraction, or a row already current there) become ONE current row, the others pointing at it.
 * One audit event per fact, with both versions (`citation.repinned` for 'import', `citation.confirmed` for a person's 'recheck').
 * Runs in the caller's transaction. `via` says which road: 'import' (the import of the new version, the actor is whoever stored
 * it) or 'recheck' (a person's confirm). Returns the facts it re-pinned, with the evidence rows it made or joined. Never touches an
 * outdated citation, a fact's status or its statement. */
export function repinCitations(citations: StaleCitation[], via: 'import' | 'recheck') {
  const db = useDb()
  const nameOf = db.prepare('select name from documents where id = ?')
  const supportOf = db.prepare('select support from evidence where id = ?')
  const textOf = db.prepare('select text from passages where id = ?')
  const currentHere = db.prepare('select id, quote from evidence where fact_id = ? and passage_id = ? and verified = 1 and repinned_to is null order by rowid')
  const ins = db.prepare('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, support, project_id) values (?, ?, ?, ?, ?, 1, ?, ?)')
  const mark = db.prepare('update evidence set repinned_to = ? where id = ? and repinned_to is null')
  // Joined citations keep the stronger support: an earlier-wording row never takes the lock off a quote that states the fact.
  const states = db.prepare("update evidence set support = ? where id = ? and support = 'prior_source'")
  const same = (a: string, b: string) => foldQuoteText(a).str === foldQuoteText(b).str
  const byFact = new Map<string, StaleCitation[]>()
  for (const c of citations) if (c.state === 'unchanged' && c.to) byFact.set(c.fact_id, [...(byFact.get(c.fact_id) ?? []), c])
  const out: { fact_id: string, evidence: { from: string, to: string }[] }[] = []
  for (const [factId, cs] of byFact) {
    const made = cs.map((c) => {
      const passage = (textOf.get(c.to!.passage_id) as { text: string }).text
      const quote = isVerbatimQuote(passage, c.cited_quote) ? c.cited_quote : c.to!.quote
      // A current row of this fact on that passage with the same words (made a moment ago for another old row, or there already).
      const there = (currentHere.all(factId, c.to!.passage_id) as { id: string, quote: string }[]).find(r => same(r.quote, quote))
      const to = there?.id ?? newId('ev')
      const { support } = supportOf.get(c.evidence_id) as { support: string }
      if (!there) ins.run(to, factId, c.latest_id, c.to!.passage_id, quote, support, pid())
      else if (support !== 'prior_source') states.run(support, to)
      mark.run(to, c.evidence_id)
      return { from: c.evidence_id, to, quote, joined: !!there, c }
    })
    // The import re-pins by itself (citation.repinned, the actor is whoever stored the version); a person's confirm is citation.confirmed.
    audit(via === 'import' ? 'citation.repinned' : 'citation.confirmed', 'fact', factId, { via, citations: made.map(({ from, to, quote, joined, c }) => ({
      evidence_id: from, new_evidence_id: to, filename: (nameOf.get(c.latest_id) as { name: string }).name, quote: c.quote,
      ...(quote !== c.quote && { new_quote: quote }), ...(joined && { joined: true }),
      from: { document_id: c.document_id, version: c.version, passage_id: c.passage_id, line: c.start_line },
      to: { document_id: c.latest_id, version: c.latest_version, passage_id: c.to!.passage_id, line: c.to!.start_line },
    })) })
    out.push({ fact_id: factId, evidence: made.map(({ from, to }) => ({ from, to })) })
  }
  return out
}

type CitationRow = { id: string, document_id: string, passage_id: string | null, quote: string, verified: number, support: string, checked_version: number | null, absent_version: number | null, repinned_to: string | null }

/** A fact's evidence rows with, for each, the current citation its re-pin chain ends at (itself when current). */
function citationChains(factId: string) {
  const rows = useDb().prepare('select id, document_id, passage_id, quote, verified, support, checked_version, absent_version, repinned_to from evidence where fact_id = ? order by rowid').all(factId) as CitationRow[]
  const byId = new Map(rows.map(r => [r.id, r]))
  const tipOf = (r: CitationRow) => {
    const seen = new Set<string>()
    while (r.repinned_to && byId.has(r.repinned_to) && !seen.has(r.id)) {
      seen.add(r.id)
      r = byId.get(r.repinned_to)!
    }
    return r
  }
  return { rows, tipOf }
}

/** Writes the chains of `rows` that end at one of `tips` onto fact `toId`: every row with a new id, `repinned_to` pointing at the
 * copy of the row it pointed at, so the copy has the same current citations AND the same history (the quote as first cited and
 * the passage it came from, which later versions, the reader and the gold scoring read). `support`: the support each chain gets
 * (by its tip), else the row's own; `checked`: keep checked_version and absent_version (a person's "keep" and "the text doesn't say this"). Runs in the caller's transaction. */
function writeChains(from: ReturnType<typeof citationChains>, tips: Map<string, string | undefined>, toId: string, checked: boolean, mergedFrom: string | null = null) {
  const picked = from.rows.map(r => ({ r, tip: from.tipOf(r).id })).filter(x => tips.has(x.tip))
  const ids = new Map(picked.map(({ r }) => [r.id, newId('ev')]))
  const ins = useDb().prepare('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, support, project_id, checked_version, absent_version, repinned_to, merged_from) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  for (const { r, tip } of picked)
    ins.run(ids.get(r.id)!, toId, r.document_id, r.passage_id, r.quote, r.verified, tips.get(tip) ?? r.support, pid(), checked ? r.checked_version : null, checked ? r.absent_version : null, r.repinned_to ? ids.get(r.repinned_to) ?? null : null, mergedFrom)
  return picked.length
}

/** A new canon version of a fact (an applied change, a confirmed translation) or a merged survivor (facts/merge) gets the
 * citations of `fromId` with their whole re-pin chains (c181): the current ones and their history, so the copy still opens the
 * revisions its quotes came from, a later version of the source is searched with the quote as first cited, and the gold scoring
 * reads the sample's own line. `support` overrides every copied row's support (an applied change: 'prior_source'); `checked`
 * keeps a person's "keep"; `onlyTips` narrows to selected current evidence ids; `mergedFrom` tags every copied row with the
 * absorbed candidate id (reopen removes them); `dedupe` skips any tip whose (passage_id, folded quote) is already a current
 * citation of `toId` (never a second current row for the same fact, passage and quote). Returns the number of current citations
 * (chains) copied. */
export function copyCitations(fromId: string, toId: string, opts: { support?: string, checked?: boolean, onlyTips?: Set<string>, mergedFrom?: string, dedupe?: boolean } = {}) {
  const from = citationChains(fromId)
  const seen = new Set<string>()
  if (opts.dedupe) {
    const existing = useDb().prepare('select passage_id, quote from evidence where fact_id = ? and repinned_to is null').all(toId) as { passage_id: string | null, quote: string }[]
    for (const e of existing) seen.add(`${e.passage_id ?? ''}\0${foldQuoteText(e.quote).str}`)
  }
  const tips = new Map<string, string | undefined>()
  for (const r of from.rows) {
    if (r.repinned_to) continue
    if (opts.onlyTips && !opts.onlyTips.has(r.id)) continue
    if (opts.dedupe) {
      const k = `${r.passage_id ?? ''}\0${foldQuoteText(r.quote).str}`
      if (seen.has(k)) continue
      seen.add(k)
    }
    tips.set(r.id, opts.support)
  }
  if (!tips.size) return 0
  writeChains(from, tips, toId, !!opts.checked, opts.mergedFrom ?? null)
  return tips.size
}

/** The citations a revert gives back (c181). A change's new fact got a copy of each of the old fact's citations; a version
 * imported since re-pinned those copies, not the old (superseded) fact's rows. So each current citation of `originalId` is followed
 * to its copy on `currentId` (same document, passage and quote) and on to the citation that copy's chain is current at now; that
 * whole chain is written onto `toId` (the current citation AND its history: the original quote and passage), with the original's
 * support. A citation with no copy is given back with its own chain. One chain per document, passage and quote. */
export function carryCitations(originalId: string, currentId: string, toId: string) {
  const orig = citationChains(originalId)
  const cur = citationChains(currentId)
  const seen = new Set<string>()
  const fromCurrent = new Map<string, string | undefined>(), fromOriginal = new Map<string, string | undefined>()
  for (const o of orig.rows.filter(r => !r.repinned_to)) {
    const copy = cur.rows.find(m => m.document_id === o.document_id && m.passage_id === o.passage_id && m.quote === o.quote)
    const at = copy ? cur.tipOf(copy) : o
    const key = `${at.document_id}\0${at.passage_id}\0${foldQuoteText(at.quote).str}`
    if (seen.has(key)) continue
    seen.add(key)
    if (copy) fromCurrent.set(at.id, o.support)
    else fromOriginal.set(o.id, o.support)
  }
  return writeChains(cur, fromCurrent, toId, false) + writeChains(orig, fromOriginal, toId, false)
}
