// Offline scoring/validation checks using the complete recorded Ashbell candidate
// shapes, plus deliberate mutations. These are NOT live provider verification.
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { z } from 'zod'
import { score, compare, totals, statementMatch } from './lib/baseline-score.mjs'

const root = new URL('../', import.meta.url)
const json = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'))
const key = await json('docs/baseline/ashbell.draft.json')
const schema = z.fromJSONSchema(await json('docs/baseline/answer-key.schema.json'))
schema.parse(key)
assert.equal(schema.safeParse({ ...key, written_before_output: false }).success, false)
const recording = await json('server/assets/ashbell-pass/candidates.json')
const doc = key.documents.find(d => d.id === 'world-ashbell')
const source = await readFile(new URL('server/assets/ashbell-pass/docs/lore-the-ashbell.md', root), 'utf8')
// Keep all recorded fields. The runner separately verifies actual passage IDs in SQLite.
const fact = { ...recording['lore-the-ashbell.md'].find(f => f.predicate === 'is' && f.subject === 'Corin'), passage_id: 'unit-test-passage' }
assert.equal(score([fact], doc, source).correct, 1, 'exact source-backed entity/statement match')
assert.equal(score([{ ...fact, subject: 'Someone else' }], doc, source).unjudged, 1, 'wrong entity')
assert.equal(score([{ ...fact, quote: 'invented quote' }], doc, source).correct, 0, 'invented quote')
assert.equal(score([{ ...fact, quote: 'The Ashbell is the great bell of Kettlehold.' }], doc, source).correct, 0, 'unrelated but real quote')
assert.equal(score([{ ...fact, passage_id: null }], doc, source).correct, 0, 'missing passage')
assert.equal(score([{ ...fact, statement: 'Corin Ashdown is not the current Bellwarden.' }], doc, source).correct, 0, 'negation must not become correct')
assert.equal(statementMatch('Corin Ashdown is the current Bellwarden of Kettlehold.', doc.must_have.find(i => i.id === 'keeper')).score >= 0.72, true, 'fuzzy statement rule')
assert.equal(statementMatch('Corin Ashdown is Bellwarden at 22:00 on Day 2.', { statement: 'Corin Ashdown is Bellwarden at 21:00 on Day 2.' }), null, 'different time must not fuzzy-match')
assert.equal(statementMatch('Ysolde killed Corin', { statement: 'Corin killed Ysolde' }), null, 'reversed actor/recipient must not fuzzy-match')
assert.equal(statementMatch('Corin stayed from 08:00 to 07:00 on Day 4', { statement: 'Corin stayed from 07:00 to 08:00 on Day 4' }), null, 'reversed time bounds must not fuzzy-match')
assert.equal(statementMatch('The Silent Bell can be skipped', { statement: "The Silent Bell can't be skipped" }), null, 'contracted negation')
const forbidden = { ...fact, subject: 'Ashbell', statement: doc.known_non_facts[0].statement, quote: 'not a real quote' }
assert.equal(score([forbidden], doc, source).incorrect, 1, 'known non-fact wins without a source quote')
const conflictDoc = { ...doc, known_non_facts: [{ id: 'forbidden', entity: 'Corin', statement: fact.statement }] }
assert.equal(score([fact], conflictDoc, source).incorrect, 1, 'negative match wins over positive')
const mixed = score([fact, fact, { ...fact, statement: 'A wholly unkeyed proposition.' }, forbidden], doc, source)
assert.deepEqual([mixed.correct, mixed.incorrect, mixed.unjudged, mixed.precision, mixed.recall], [2, 1, 1, 0.5, 0.2], 'unjudged denominator and duplicate recall')
assert.equal(score([], doc, source).precision, null)
assert.equal(score([], doc, source).recall, 0)
const row = { id: doc.id, ...mixed, found_count: mixed.found.length }
const a = { id: 'a', documents: [row], overall: totals([row]) }
assert.equal(compare(a, a).documents[0].proposal_jaccard, 1)
const missed = { ...row, ...score([], doc, source), found_count: 0 }
const b = { id: 'b', documents: [missed], overall: totals([missed]) }
assert.equal(compare(a, b).documents[0].matched_item_agreement, 0.8)
assert.equal(compare(a, b).documents[0].proposal_jaccard, 0)
assert.equal(compare(a, b).margin.recall, 0.2)

const dir = await mkdtemp(resolve(tmpdir(), 'ct-baseline-score-'))
try {
  const bad = structuredClone(key)
  for (const d of bad.documents) d.filename = new URL(d.filename, new URL('docs/baseline/ashbell.draft.json', root)).pathname
  for (const pair of bad.held_back) for (const field of ['before', 'after']) pair[field] = new URL(pair[field], new URL('docs/baseline/ashbell.draft.json', root)).pathname
  bad.documents[0].instructions = ['Create only Ves.']
  const path = resolve(dir, 'key.json')
  await writeFile(path, JSON.stringify(bad))
  const result = spawnSync(process.execPath, [new URL('scripts/baseline.mjs', root).pathname, 'http://localhost:4386', path, '--db', resolve(dir, 'nonexistent.db')], { encoding: 'utf8' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /nonexistent\.db/)
  assert.doesNotMatch(result.stderr, /supports only empty instructions|cannot run a filled instruction/)
  console.log('baseline-score-check: schema, grounded matches, fuzzy guards, visible unjudged, negative priority, unique recall, run comparison, and filled-instruction validation passed (0 failures).')
} finally { await rm(dir, { recursive: true, force: true }) }
