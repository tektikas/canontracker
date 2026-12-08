#!/usr/bin/env node
// c204: score Create entity runs against a person's decisions (scripts/baseline-context-key.mjs).
//   node scripts/baseline-context-score.mjs <key.json> <run dir>… [--json <out.json>] [--examples 5]
// A run dir holds grounded.json (what the app offered and stored: `ground`, or `prod` for the export's own run) and run.json.
//
// Matching rule (written down; checked on the person's own run, which must score exactly as decided):
//   fold(x): NFKC, Turkish-aware lower case, accents off, "(unnamed)" and a leading article dropped, an apostrophe ending cut
//            ("Lena'nın" → "lena"), anything but letters and digits a space (lib/context-ab.mjs).
//   Entities, one to one, in this order of tiers:
//     1 identity   a folded name, title or alias equal on both sides;
//     2 name words both named, types compatible (equal, or either "other"), and one side's name words (3+ letters) all among the
//                  other side's ("Lena" / "Dr. Lena Holm");
//     3 mention    types compatible, mention quotes the same sentence (one folded quote holds the other) and the two names share
//                  a content stem (unnamed descriptions: "old fisherman" / "old fisherman at the pier").
//   Facts, one to one, greedy by score:
//     quote   = 1 when one folded quote holds the other, else the overlap (Jaccard) of their words;
//     stmt    = overlap (Jaccard) of content-word stems (folded words of 3+ letters, function words aside, cut to 5 letters),
//               against the proposed statement and, for an edited fact, its accepted wording (the better of the two);
//     a pair counts when quote ≥ 0.5 and stmt ≥ 0.3; score = quote + stmt + 0.25 when both sit under the same entity.
//     An edited fact matched closer to its accepted wording than to the proposed one is "after form" (the edit is no longer needed).
//     A run's fact that would have matched a key fact another of its facts already took is a repeat, not a new item.
// Per run: kept / accepted rate on judged items, the person's rejected items still proposed, edits needed (before vs after
// form), lacks-context items still proposed, new unjudged items (count and examples), tokens and cost; in --json, per key item
// tagged lacks-context yes or borderline (`tagged`), its match and every proposed item citing the same quote.
// c205 additions:
//   duplicates  twin copies across entities in the stored facts (lib/levers.mjs duplicateCount): `exact` = equal folded quote and
//               statement (the card's rule), `near` = one quote holds the other and ≥ 0.5 of the statement stems shared.
//   linked view (runs whose facts carry `links`: S0, S1): each link is a virtual copy of its fact under the linked entity; a key
//               fact accepted under that entity and matched by the copy counts as recalled ("the fact exists once, on the right
//               page"); a copy never counts as proposed, as new, or as a rejected item still proposed.
//   edits       every edited key fact: the run's match and its form (before / after / missing).
//   --table     mean and spread (|max − min|) per variant over its runs.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { parseArgs } from 'node:util'
import { fold, foldWords, quoteSim, statementSim, stems } from './lib/context-ab.mjs'
import { duplicateCount } from './lib/levers.mjs'

const { positionals, values } = parseArgs({ allowPositionals: true, options: { json: { type: 'string' }, examples: { type: 'string', default: '5' }, table: { type: 'boolean' } } })
if (positionals.length < 2) throw new Error('usage: node scripts/baseline-context-score.mjs <key.json> <run dir>… [--json <out.json>]')
const key = JSON.parse(readFileSync(resolve(positionals[0]), 'utf8'))
const EXAMPLES = Number(values.examples)

const compatible = (a, b) => a === b || a === 'other' || b === 'other'
const nameSet = e => [...new Set([e.name, e.title, ...(e.aliases ?? [])].map(fold).filter(Boolean))]
const nameWords = e => new Set(foldWords(e.title ?? e.name).filter(w => w.length >= 3))
const subset = (a, b) => a.size > 0 && [...a].every(w => b.has(w))

export function matchEntities(proposed, judged) {
  const pairs = []
  for (const [i, p] of proposed.entries()) for (const [j, k] of judged.entries()) {
    const pn = nameSet(p), kn = nameSet(k)
    let tier = 0
    if (pn.some(n => kn.includes(n))) tier = 1
    else if (!p.unnamed && !k.unnamed && compatible(p.type, k.type) && (subset(nameWords(k), nameWords(p)) || subset(nameWords(p), nameWords(k)))) tier = 2
    else if (compatible(p.type, k.type) && quoteSim(p.quote, k.quote) === 1 && stems(p.name).some(s => stems(k.name).includes(s))) tier = 3
    if (tier) pairs.push({ i, j, tier })
  }
  pairs.sort((a, b) => a.tier - b.tier || a.i - b.i || a.j - b.j)
  const usedP = new Set(), usedK = new Set(), out = []
  for (const x of pairs) if (!usedP.has(x.i) && !usedK.has(x.j)) { usedP.add(x.i); usedK.add(x.j); out.push(x) }
  return out
}

export function matchFacts(proposed, judged) {
  const pairs = []
  for (const [i, p] of proposed.entries()) for (const [j, k] of judged.entries()) {
    const q = quoteSim(p.quote, k.quote)
    if (q < 0.5) continue
    const before = statementSim(p.statement, k.statement), after = k.after ? statementSim(p.statement, k.after) : -1
    const s = Math.max(before, after)
    if (s < 0.3) continue
    pairs.push({ i, j, score: q + s + (fold(p.entity) === fold(k.entity) ? 0.25 : 0), form: k.after ? (after > before ? 'after' : 'before') : null })
  }
  pairs.sort((a, b) => b.score - a.score || a.i - b.i || a.j - b.j)
  const usedP = new Set(), usedK = new Set(), out = []
  for (const x of pairs) if (!usedP.has(x.i) && !usedK.has(x.j)) { usedP.add(x.i); usedK.add(x.j); out.push(x) }
  const repeats = [...new Set(pairs.filter(x => !usedP.has(x.i)).map(x => x.i))].map(i => ({ i, of: pairs.find(x => x.i === i).j }))
  return { pairs: out, repeats }
}

function scoreRun(dir) {
  const g = JSON.parse(readFileSync(join(dir, 'grounded.json'), 'utf8'))
  const run = existsSync(join(dir, 'run.json')) ? JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) : {}
  const ents = g.names.offered
  const em = matchEntities(ents, key.entities)
  const facts = g.entities.flatMap(e => e.facts.map(f => ({ ...f, entity: e.name })))
  const fm = matchFacts(facts, key.facts)
  const kOf = j => key.facts[j], eOf = j => key.entities[j]
  const matchedE = em.map(x => ({ ...x, k: eOf(x.j) }))
  const matchedF = fm.pairs.map(x => ({ ...x, k: kOf(x.j) }))
  const by = (list, d) => list.filter(x => x.k.decision === d)
  const tag = (list, v) => list.filter(x => x.k.tag?.lacks_context === v)
  const keptE = by(matchedE, 'kept').length, rejE = by(matchedE, 'rejected').length
  const acc = by(matchedF, 'accepted').length, edited = by(matchedF, 'edited'), rejF = by(matchedF, 'rejected').length
  const judgedF = acc + edited.length + rejF
  const unjudged = facts.filter((_, i) => !fm.pairs.some(x => x.i === i) && !fm.repeats.some(x => x.i === i))
  const unjudgedE = ents.filter((_, i) => !em.some(x => x.i === i))
  const totals = { kept: key.entities.filter(e => e.decision === 'kept').length, accepted: key.facts.filter(f => f.decision === 'accepted' || f.decision === 'edited').length }
  const tokens = run.tokens ?? null
  const price = run.price ?? null
  const cost = run.cost_usd ?? (tokens && price?.prompt != null && price?.completion != null ? tokens.input * price.prompt + tokens.output * price.completion : null)
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null)
  const out = {
    run: basename(dir), variant: g.variant, source: g.source,
    byte_identity: g.byte_identity ?? null,
    entities: {
      proposed: ents.length, judged: keptE + rejE, kept: keptE, rejected_still_proposed: rejE, kept_rate_pct: pct(keptE, keptE + rejE),
      kept_recall_pct: pct(keptE, totals.kept), new: unjudgedE.length, new_examples: unjudgedE.slice(0, EXAMPLES).map(e => `${e.title ?? e.name} (${e.type})`),
      by_tier: [1, 2, 3].map(t => em.filter(x => x.tier === t).length),
      lacks_context_still_proposed: tag(matchedE.filter(x => x.k.decision === 'rejected'), 'yes').length,
    },
    facts: {
      proposed: facts.length, judged: judgedF, accepted: acc, edited: edited.length, rejected_still_proposed: rejF,
      accepted_rate_pct: pct(acc + edited.length, judgedF), accepted_recall_pct: pct(acc + edited.length, totals.accepted),
      edits_needed_before_form: edited.filter(x => x.form === 'before').length, edits_in_after_form: edited.filter(x => x.form === 'after').length,
      lacks_context_still_proposed: tag(matchedF.filter(x => x.k.decision === 'rejected' || (x.k.decision === 'edited' && x.form === 'before')), 'yes').length,
      lacks_context_fixed: tag(matchedF.filter(x => x.k.decision === 'edited' && x.form === 'after'), 'yes').length,
      borderline_still_proposed: tag(matchedF.filter(x => x.k.decision === 'rejected' || (x.k.decision === 'edited' && x.form === 'before')), 'borderline').length,
      repeats: fm.repeats.length, new: unjudged.length, new_examples: unjudged.slice(0, EXAMPLES).map(f => `${f.entity}: ${f.statement}`),
    },
    duplicates: { exact: duplicateCount(facts, 'exact'), near: duplicateCount(facts, 'near') },
    edits: key.facts.map((k, j) => ({ k, j })).filter(({ k }) => k.decision === 'edited').map(({ k, j }) => {
      const m = fm.pairs.find(x => x.j === j)
      return { id: k.id, entity: k.entity, form: m ? m.form : 'missing', statement: m ? facts[m.i].statement : null }
    }),
    linked: linkedView(facts, totals),
    tokens, cost_usd: cost, price,
    // Each key item tagged lacks-context yes or borderline: what the run proposed for it (the match, and every proposed item
    // citing the same quote, so a corrected wording that matched another key item, or none, is still in view).
    tagged: [
      ...key.entities.map((k, j) => ({ k, j })).filter(({ k }) => k.tag?.lacks_context === 'yes' || k.tag?.lacks_context === 'borderline').map(({ k, j }) => {
        const m = em.find(x => x.j === j)
        return { item: 'entity', name: k.name, decision: k.decision, tag: k.tag.lacks_context, matched: m ? { name: ents[m.i].title ?? ents[m.i].name, tier: m.tier } : null,
          near: ents.filter(e => quoteSim(e.quote, k.quote) >= 0.5).map(e => e.title ?? e.name) }
      }),
      ...key.facts.map((k, j) => ({ k, j })).filter(({ k }) => k.tag?.lacks_context === 'yes' || k.tag?.lacks_context === 'borderline').map(({ k, j }) => {
        const m = fm.pairs.find(x => x.j === j)
        return { item: 'fact', id: k.id, entity: k.entity, decision: k.decision, tag: k.tag.lacks_context, matched: m ? { entity: facts[m.i].entity, statement: facts[m.i].statement, form: m.form } : null,
          near: facts.filter(f => quoteSim(f.quote, k.quote) >= 0.5).map(f => `${f.entity}: ${f.statement}`) }
      }),
    ],
  }
  // The person's own run must score as decided: every item matched to itself.
  if (g.source === 'export') {
    const wrongF = facts.map((f, i) => ({ f, m: fm.pairs.find(x => x.i === i) })).filter(({ f, m }) => !m || kOf(m.j).id !== f.id).map(({ f, m }) => ({ id: f.id, statement: f.statement, matched: m ? kOf(m.j).id : null }))
    const wrongE = ents.map((e, i) => ({ e, m: em.find(x => x.i === i) })).filter(({ e, m }) => !m || eOf(m.j).name !== e.name).map(({ e, m }) => ({ name: e.name, matched: m ? eOf(m.j).name : null }))
    const ok = !wrongF.length && !wrongE.length && acc === key.facts.filter(f => f.decision === 'accepted').length && edited.length === key.facts.filter(f => f.decision === 'edited').length
      && rejF === key.facts.filter(f => f.decision === 'rejected').length && keptE === totals.kept && rejE === key.entities.filter(e => e.decision === 'rejected').length
    out.self_check = { reproduces_decisions: ok, fact_mismatches: wrongF, entity_mismatches: wrongE }
  }
  return out
}

/** The linked view (S0, S1): links as virtual copies under the linked entity; null when no fact carries links. */
function linkedView(facts, totals) {
  const copies = facts.flatMap(f => (f.links ?? []).map(e => ({ ...f, entity: e, link: true, links: undefined })))
  if (!copies.length && !facts.some(f => f.links)) return null
  const all = [...facts, ...copies]
  const fm = matchFacts(all, key.facts)
  const real = fm.pairs.filter(x => !all[x.i].link), viaLink = fm.pairs.filter(x => all[x.i].link)
  const dec = (list, d) => list.filter(x => key.facts[x.j].decision === d).length
  const acc = dec(fm.pairs, 'accepted') + dec(fm.pairs, 'edited'), rej = dec(real, 'rejected')
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null)
  return { links: copies.length, accepted_matched: acc, via_link: dec(viaLink, 'accepted') + dec(viaLink, 'edited'), rejected_still_proposed: rej,
    rejected_matched_by_link_only: dec(viaLink, 'rejected'), accepted_rate_pct: pct(acc, acc + rej), accepted_recall_pct: pct(acc, totals.accepted) }
}

const results = positionals.slice(1).map(d => scoreRun(resolve(d)))
const row = r => `| ${r.run} | ${r.variant} | ${r.entities.proposed} | ${r.entities.kept}/${r.entities.judged} (${r.entities.kept_rate_pct ?? '–'}%) | ${r.entities.rejected_still_proposed} | ${r.entities.kept_recall_pct ?? '–'}% | ${r.entities.new} | ${r.facts.proposed} | ${r.facts.accepted + r.facts.edited}/${r.facts.judged} (${r.facts.accepted_rate_pct ?? '–'}%) | ${r.facts.rejected_still_proposed} | ${r.facts.edits_needed_before_form}/${r.facts.edits_in_after_form} | ${r.facts.lacks_context_still_proposed}/${r.facts.lacks_context_fixed} | ${r.facts.accepted_recall_pct ?? '–'}% | ${r.facts.repeats} | ${r.facts.new} | ${r.tokens ? `${r.tokens.input}/${r.tokens.output}` : '–'} | ${r.cost_usd == null ? '–' : `$${r.cost_usd.toFixed(4)}`} |`
console.log('| run | variant | names offered | entities kept/judged | his rejected still offered | kept recall | new entities | facts stored | accepted/judged | his rejected still proposed | edits before/after form | lacks-context still/fixed | accepted recall | repeats | new facts | tokens in/out | cost |')
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
for (const r of results) console.log(row(r))
for (const r of results) {
  if (r.byte_identity) console.log(`\n${r.run}: byte identity with the app ${r.byte_identity.identical}/${r.byte_identity.checked} requests${r.byte_identity.all ? ' (all identical)' : ' (NOT all identical)'}`)
  if (r.self_check) console.log(`\n${r.run}: reproduces the person's decisions: ${r.self_check.reproduces_decisions ? 'yes' : 'NO'}${r.self_check.fact_mismatches.length || r.self_check.entity_mismatches.length ? `\n  mismatches: ${JSON.stringify({ facts: r.self_check.fact_mismatches, entities: r.self_check.entity_mismatches })}` : ''}`)
  if (r.facts.new_examples.length) console.log(`\n${r.run} new facts (first ${r.facts.new_examples.length}):\n${r.facts.new_examples.map(x => `  - ${x}`).join('\n')}`)
  if (r.entities.new_examples.length) console.log(`${r.run} new entities: ${r.entities.new_examples.join('; ')}`)
}
for (const r of results) {
  console.log(`\n${r.run}: duplicates across entities exact ${r.duplicates.exact}, near ${r.duplicates.near}; edits ${r.facts.edits_needed_before_form > -1 ? r.edits.map(e => `${e.id.slice(5, 9)} ${e.form}`).join(', ') : ''}`)
  if (r.linked) console.log(`${r.run} linked view: ${r.linked.links} links; recall ${r.linked.accepted_recall_pct}% (${r.linked.via_link} via a link), accepted rate ${r.linked.accepted_rate_pct}%, his rejected still proposed ${r.linked.rejected_still_proposed} (${r.linked.rejected_matched_by_link_only} more only as a link)`)
}
if (values.table) {
  const groups = new Map()
  for (const r of results) (groups.get(r.variant) ?? groups.set(r.variant, []).get(r.variant)).push(r)
  const rows = [
    ['entities offered', r => r.entities.proposed], ['kept-match (of 12)', r => r.entities.kept], ['rejected-match (of 14)', r => r.entities.rejected_still_proposed],
    ['new entities', r => r.entities.new], ['kept rate on judged %', r => r.entities.kept_rate_pct],
    ['facts stored', r => r.facts.proposed], ['accepted-match (of 47)', r => r.facts.accepted + r.facts.edited], ['rejected-match (of 11)', r => r.facts.rejected_still_proposed],
    ['accepted rate on judged %', r => r.facts.accepted_rate_pct], ['recall of his 47 %', r => r.facts.accepted_recall_pct],
    ['recall, linked view %', r => r.linked?.accepted_recall_pct ?? r.facts.accepted_recall_pct], ['rejected-match, linked view', r => r.linked?.rejected_still_proposed ?? r.facts.rejected_still_proposed],
    ['accepted rate, linked view %', r => r.linked?.accepted_rate_pct ?? r.facts.accepted_rate_pct],
    ['duplicates exact', r => r.duplicates.exact], ['duplicates near', r => r.duplicates.near],
    ['edits before form', r => r.facts.edits_needed_before_form], ['edits after form', r => r.facts.edits_in_after_form],
    ['new unjudged facts', r => r.facts.new], ['tokens in', r => r.tokens?.input ?? null], ['tokens out', r => r.tokens?.output ?? null], ['cost $', r => r.cost_usd],
  ]
  const fmt = n => (n == null ? '–' : Number.isInteger(n) ? String(n) : n.toFixed(1))
  const stat = (list, f) => {
    const v = list.map(f).filter(x => x != null)
    if (!v.length) return '–'
    const mean = v.reduce((a, b) => a + b, 0) / v.length
    return v.length > 1 ? `${fmt(Math.round(mean * 10) / 10)} (±${fmt(Math.round((Math.max(...v) - Math.min(...v)) * 10) / 10)})` : fmt(mean)
  }
  const vs = [...groups.keys()]
  console.log(`\n| | ${vs.map(v => `${v} (${groups.get(v).map(r => r.run).join(', ')})`).join(' | ')} |\n|---|${vs.map(() => '---').join('|')}|`)
  for (const [label, f] of rows) console.log(`| ${label} | ${vs.map(v => stat(groups.get(v), f)).join(' | ')} |`)
  console.log('\nCells: mean (±spread = max − min over the runs).')
}
if (values.json) writeFileSync(resolve(values.json), `${JSON.stringify({ key: { document: key.document, run_id: key.run_id, totals: key.totals }, results }, null, 2)}\n`)
