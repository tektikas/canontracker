#!/usr/bin/env node
// c204: a person's Create entity decisions as an answer key for scripts/baseline-context-score.mjs.
//   node scripts/baseline-context-key.mjs --export <export.json> --document <filename> [--tags <tags.json>] --out <key.json>
// From the export's latest finished empty-box run on that document:
//   entities: every name the names step offered: kept = ticked and its page not deleted later; rejected = not ticked, or its page
//             deleted (an entity.deleted audit event on the page the run made);
//   facts:    every candidate the run made, with the person's decision: accepted | edited (corrected_and_accepted: `statement` is
//             what the AI proposed, `after` what the person accepted) | rejected (with their reason) | pending;
//   added_by_hand: facts with origin 'human' and pages made outside a run (what the AI missed, by the person's own hand).
// --tags (a judgement file, kept with the analysis, never committed when it holds a customer's text):
//   { "entities": { "<offered name>": { "lacks_context": "yes|no|borderline", "reason": "…", "kind": "…" } },
//     "facts": { "<fact id>": { … same … } } }
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { appFold, kept } from './lib/context-ab.mjs'
import { factShape } from '../shared/utils/attributes.ts'

const { values } = parseArgs({ options: { export: { type: 'string' }, document: { type: 'string' }, tags: { type: 'string' }, out: { type: 'string' } } })
if (!values.export || !values.document || !values.out) throw new Error('usage: node scripts/baseline-context-key.mjs --export <export.json> --document <filename> [--tags <tags.json>] --out <key.json>')
const exp = JSON.parse(readFileSync(resolve(values.export), 'utf8'))
const tags = values.tags ? JSON.parse(readFileSync(resolve(values.tags), 'utf8')) : { entities: {}, facts: {} }
const ids = new Set(exp.documents.filter(d => d.filename === values.document).map(d => d.id))
const run = exp.entity_runs.filter(r => ids.has(r.document_id) && r.status === 'done' && !r.instruction).sort((a, b) => a.created_at.localeCompare(b.created_at)).at(-1)
if (!run) throw new Error(`No finished empty-box Create entity run on ${values.document}.`)
const detail = a => { try { return JSON.parse(a.detail ?? '{}') } catch { return {} } }
const events = (type, id) => exp.audit.filter(a => a.event_type === type && a.target_id === id)
const results = JSON.parse(run.results)
const offered = JSON.parse(run.names)
const keptNames = kept(run)
const pageOf = name => results.find(r => appFold(r.name) === appFold(name))?.entity?.id ?? null
const deleted = id => !!id && exp.audit.some(a => /^entity\.(deleted|removed)$/.test(a.event_type) && a.target_id === id)

const entities = offered.map((n) => {
  const page = pageOf(n.name)
  const ticked = keptNames.some(k => appFold(k.name) === appFold(n.name))
  const gone = deleted(page)
  return { name: n.name, title: n.title, type: n.type, unnamed: n.unnamed, aliases: n.aliases, quote: n.quote,
    decision: ticked && !gone ? 'kept' : 'rejected', why: !ticked ? 'not ticked' : gone ? 'page deleted later' : null, page_id: page, tag: tags.entities?.[n.name] ?? null }
})
const made = new Set(results.flatMap(r => r.created_ids))
const entityOf = id => results.find(r => r.created_ids.includes(id))?.name ?? null
const quoteOf = id => exp.evidence.find(e => e.fact_id === id)?.quote ?? null
const facts = exp.facts.filter(f => made.has(f.id)).map((f) => {
  const edit = events('candidate.corrected_and_accepted', f.id).map(detail).at(-1)
  const rej = events('candidate.rejected', f.id).map(detail).at(-1)
  const decision = f.status === 'pending' ? 'pending' : edit ? 'edited' : f.status === 'rejected' ? 'rejected' : f.status === 'canon' ? 'accepted' : f.status
  return { id: f.id, entity: entityOf(f.id), shape: factShape(f), kind: f.kind, speaker: f.speaker ?? null,
    statement: edit?.before?.statement ?? f.statement, after: edit ? edit.after?.statement ?? f.statement : null, quote: quoteOf(f.id),
    decision, rationale: rej?.rationale ?? f.rationale ?? null, tag: tags.facts?.[f.id] ?? null }
})
const runEntities = new Set(results.map(r => r.entity?.id).filter(Boolean))
const added = {
  facts: exp.facts.filter(f => f.origin === 'human').map(f => ({ id: f.id, statement: f.statement, quote: quoteOf(f.id), status: f.status })),
  entities: exp.entities.filter(e => !runEntities.has(e.id) && e.origin !== 'stub' && e.created_at >= run.created_at).map(e => ({ id: e.id, name: e.name, kind: e.kind, origin: e.origin })),
}
const count = (list, k) => list.reduce((t, x) => { t[x[k]] = (t[x[k]] ?? 0) + 1; return t }, {})
const key = { document: values.document, run_id: run.id, made_at: run.created_at, entities, facts, added_by_hand: added,
  totals: { entities: count(entities, 'decision'), facts: count(facts, 'decision') } }
writeFileSync(resolve(values.out), `${JSON.stringify(key, null, 2)}\n`)
console.log(`key: ${entities.length} entities ${JSON.stringify(key.totals.entities)}, ${facts.length} facts ${JSON.stringify(key.totals.facts)}, by hand ${added.facts.length} facts / ${added.entities.length} pages`)
