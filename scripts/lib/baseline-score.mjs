// Deliberately conservative lexical judging. Every positive includes the rule and scores;
// source overlap alone never makes a proposal correct. No provider/model is used as a judge.
export const RULE = {
  version: 'baseline-match-v1', statement_jaccard: 0.72, statement_sequence: 0.72, quote_overlap: 0.6,
  description: 'Exact folded entity/alias on subject or object; verified quote in source; quote/anchor token overlap >= 0.60; exact statement or content-token Jaccard AND ordered-token LCS/max-length >= 0.72 with equal ordered numeric/polarity/time/claim markers. Known non-facts take precedence, without a quote requirement. Everything else is unjudged.',
}
export const fold = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const stop = new Set('a an the is are was were be been being of in on at to for from and with as has have had it its his her their this that'.split(' '))
const tokens = s => fold(s).split(' ').filter(w => w && !stop.has(w))
const words = s => new Set(tokens(s))
const intersect = (a, b) => [...a].filter(x => b.has(x)).length
export const jaccard = (a, b) => a.size || b.size ? intersect(a, b) / new Set([...a, ...b]).size : 1
const overlap = (a, b) => a.size && b.size ? intersect(a, b) / Math.min(a.size, b.size) : 0
const marked = new Set('no not never neither without cannot only until before after says said claims claimed believes believed zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand'.split(' '))
const markers = s => tokens(s.replace(/\b(can't|won't|isn't|doesn't|didn't|wasn't|aren't|weren't)\b/gi, 'not')).filter(w => /^\d+$/.test(w) || marked.has(w)).join('|')
const sequence = (actual, expected) => {
  const a = tokens(actual), b = tokens(expected), row = Array(b.length + 1).fill(0)
  for (const word of a) {
    let diagonal = 0
    for (let j = 1; j <= b.length; j++) {
      const old = row[j]
      row[j] = word === b[j - 1] ? diagonal + 1 : Math.max(row[j], row[j - 1])
      diagonal = old
    }
  }
  return a.length || b.length ? row[b.length] / Math.max(a.length, b.length) : 1
}
export function statementMatch(actual, item) {
  const variants = [item.statement, ...(item.variants ?? [])]
  return variants.map(expected => ({ expected, score: jaccard(words(actual), words(expected)), sequence: sequence(actual, expected), exact: fold(actual) === fold(expected), guards: markers(actual) === markers(expected) }))
    .filter(m => m.exact || (m.guards && m.score >= RULE.statement_jaccard && m.sequence >= RULE.statement_sequence)).sort((a, b) => b.score - a.score)[0] ?? null
}
const entityMatch = (fact, item) => [item.entity, ...(item.aliases ?? [])].some(n => [fact.subject, fact.object].some(x => x && fold(x) === fold(n)))
export function judge(fact, doc, source) {
  for (const item of doc.known_non_facts) {
    const match = entityMatch(fact, item) && statementMatch(fact.statement, item)
    if (match) return { verdict: 'incorrect', item: item.id, rule: 'known-non-fact', ...match }
  }
  // The API shape includes passage_id and quote; validate the quote ourselves as well.
  if (!fact.quote || !fact.passage_id || !source.includes(fact.quote)) return { verdict: 'unjudged', reason: 'Quote is not verbatim in the source or passage is missing.' }
  const hits = []
  for (const item of doc.must_have) {
    if (!entityMatch(fact, item)) continue
    const quoteScore = overlap(words(fact.quote), words(item.quote))
    if (quoteScore < RULE.quote_overlap) continue
    const match = statementMatch(fact.statement, item)
    if (match) hits.push({ verdict: 'correct', item: item.id, rule: match.exact ? 'entity+anchor+exact-statement' : 'entity+anchor+fuzzy-statement', quote_score: quoteScore, ...match })
  }
  return hits.sort((a, b) => b.score - a.score)[0] ?? { verdict: 'unjudged', reason: 'No entity + anchor + statement match in the frozen key.' }
}
export function score(facts, doc, source) {
  const proposals = facts.map(fact => ({ fact, judgment: judge(fact, doc, source) }))
  const found = [...new Set(proposals.filter(p => p.judgment.verdict === 'correct').map(p => p.judgment.item))].sort()
  const correct = proposals.filter(p => p.judgment.verdict === 'correct').length
  const incorrect = proposals.filter(p => p.judgment.verdict === 'incorrect').length
  return { proposed: facts.length, correct, incorrect, unjudged: facts.length - correct - incorrect, found,
    must_have: doc.must_have.length, missing: doc.must_have.filter(i => !found.includes(i.id)).map(i => i.id),
    precision: facts.length ? correct / facts.length : null, recall: found.length / doc.must_have.length, proposals }
}
export function totals(rows) {
  const sum = key => rows.reduce((n, r) => n + r[key], 0)
  const proposed = sum('proposed'), correct = sum('correct'), mustHave = sum('must_have'), found = sum('found_count')
  return { proposed, correct, incorrect: sum('incorrect'), unjudged: sum('unjudged'), found_count: found, must_have: mustHave,
    precision: proposed ? correct / proposed : null, recall: found / mustHave }
}
export function compare(a, b) {
  const rows = a.documents.map(left => {
    const right = b.documents.find(d => d.id === left.id)
    if (!right) throw new Error(`Comparison missing document ${left.id}`)
    const l = new Set(left.found), r = new Set(right.found)
    // Exact normalized subject/object/statement/quote; IDs and timestamps are intentionally excluded.
    const fingerprints = d => new Set(d.proposals.map(({ fact: f }) => JSON.stringify([f.subject, f.object, f.statement, f.quote, f.predicate, f.value, f.time].map(fold))))
    return { id: left.id, matched_item_agreement: 1 - (l.size + r.size - 2 * intersect(l, r)) / left.must_have,
      proposal_jaccard: jaccard(fingerprints(left), fingerprints(right)),
      precision_delta: left.precision === null || right.precision === null ? null : Math.abs(left.precision - right.precision),
      recall_delta: Math.abs(left.recall - right.recall) }
  })
  return { runs: [a.id, b.id], documents: rows,
    margin: { precision: a.overall.precision === null || b.overall.precision === null ? null : Math.abs(a.overall.precision - b.overall.precision), recall: Math.abs(a.overall.recall - b.overall.recall) },
    max_document_margin: { precision: Math.max(...rows.map(r => r.precision_delta ?? 0)), recall: Math.max(...rows.map(r => r.recall_delta)) } }
}
