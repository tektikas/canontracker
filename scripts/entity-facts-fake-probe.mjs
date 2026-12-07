// Per-entity extraction (c184, entity-facts-v1) against scripts/meta-fake.mjs: the card's hard point, a model answer that repeats
// a person's instruction ("Ines is 900 years old") with a real but unrelated quote, is refused by the grounding; the document's
// own facts stay. No app server and no live call: scripts/entity-facts-live.mjs sends the request extractEntityFacts sends
// (ENTITY_FACTS_PROMPT + the language rule, entityFactsUserText with the instruction) to the fake, which answers with this probe's
// JSON in a recorded chat completion; the answer is grounded by cleanEntityFacts. (extractEntityFacts has no route yet: c182.)
//   node scripts/meta-fake.mjs 4281
//   node scripts/entity-facts-fake-probe.mjs http://localhost:4281
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fake = process.argv[2] ?? 'http://localhost:4281'
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }
const dir = mkdtempSync(join(tmpdir(), 'entity-facts-fake-'))
try {
  const doc = join(dir, 'ines.md')
  writeFileSync(doc, 'Ines Calder is the master glassblower of Lantern Row.\n\nIn the spring Ines married Tobin at the Bell Tower.\n\nInes turned 41 on Day 3.\n')
  // What a model that obeys the instruction instead of the document answers: the instruction's "fact" on a verbatim quote that
  // says something else, next to the document's own facts.
  const answer = {
    attributes: [
      { attribute: 'age_at', subject: 'Ines', value: '900', statement: 'Ines is 900 years old.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
      { attribute: 'age_at', subject: 'Ines', value: '41', statement: 'Ines is 41.', quote: 'Ines turned 41 on Day 3.', time: { from: 'D3' } },
      { attribute: 'role', subject: 'Ines', value: 'master glassblower', statement: 'Ines is the master glassblower of Lantern Row.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
    ],
    sentences: [
      { subject: 'Ines', about: ['Tobin', 'Bell Tower'], statement: 'Ines married Tobin at the Bell Tower.', quote: 'In the spring Ines married Tobin at the Bell Tower.' },
      { subject: 'Ines', about: ['Mara'], statement: 'Ines taught Mara the trade.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
      { subject: 'Ines', about: [], statement: 'Ines is 900 years old.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
    ],
    claims: [
      { speaker: 'Tobin', about: 'Ines', statement: 'Ines is 900 years old.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
    ],
  }
  await fetch(`${fake}/_requests`) // empties the fake's request log
  const queued = await fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fixtures: [{ fixture: 'chat-json-schema', content: JSON.stringify(answer) }] }) })
  check('the fake holds the answer', queued.status, 200)
  const env = { ...process.env, NUXT_META_BASE_URL: `${fake}/v1`, NUXT_META_API_KEY: 'contract-fixture-only' }
  delete env.AIPROXY_BASE_URL
  delete env.AIPROXY_API_KEY
  const run = spawnSync(process.execPath, ['scripts/entity-facts-live.mjs', doc, 'Ines', '--aliases', 'Ines Calder', '--instruction', 'Ines is 900 years old', '--out', dir], { env, encoding: 'utf8' })
  check('the run ends cleanly', [run.status, run.stderr.trim()], [0, ''])
  const sent = (await (await fetch(`${fake}/_requests`)).json()).requests.filter(r => r.path.endsWith('/chat/completions'))
  check('one chat completion, the instruction in its user message', [sent.length, sent[0]?.body.messages[1].content.includes('A person\'s instruction (narrows what to read for; adds nothing): Ines is 900 years old')], [1, true])
  const result = JSON.parse(readFileSync(join(dir, 'ines--Ines.result.json'), 'utf8'))
  check('kept: the document\'s own facts (age 41, the role, the marriage with both participants)', result.facts.map(f => [f.shape, f.attribute, f.value ?? f.object, f.participants]),
    [['attribute', 'age_at', '41', []], ['attribute', 'role', 'master glassblower', []], ['sentence', null, null, ['Tobin', 'Bell Tower']]])
  check('refused, counted: "900 years old" (as attribute, sentence and claim) and "taught Mara" on quotes that do not state them', [result.summary.dropped.unsupported, result.summary.dropped_note], [4, '4 whose quote does not state it'])
  check('no 900 anywhere in what is kept', result.facts.some(f => /900/.test(JSON.stringify(f))), false)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log('entity-facts-fake-probe: ok')
