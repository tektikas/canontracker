#!/usr/bin/env node
// c204: the context A/B harness against meta-fake (no live model). After `pnpm build`:
//   node scripts/baseline-context-ab-probe.mjs <port> [--docs <documents.json> --export <export.json> --document <filename>] [--keep <dir>]
// Starts its own servers (meta-fake on port+1; the production build in live mode on <port>, first against meta-fake, then
// against the harness's replay on port+2) in a temporary working directory, and stops them at the end. Without --docs it builds a
// small placeholder story and export of its own; with them it runs on that data (nothing leaves the temporary directory and
// --keep, where the diff and the runs are written).
//   1. The app's Create entity (names step, then the kept names' facts) and harness variant A (frozen entity-names-v1) answer
//      the same queued replies; A's facts requests are byte-identical to the app's while A's names request differs (the app now
//      ships G4 as entity-names-v2, verified byte-for-byte in step 5).
//   2. B and C send the same model, effort, temperature and system prompts as A; C's user messages are A's with one block before
//      "Document:"; B's document is the folder.
//   3. `ground` replays A, B and C through the app: `app_variant` reports G4 (never calls a v2 app "A"), A's names differ from
//      the v2 app while its facts match A's bytes, and what A's grounding stores equals what the app stored in step 1.
//   4. `prod` + the key + the scorer: the export's own run reproduces the person's decisions exactly.
// c205 levers (lib/levers.mjs), against the same queued replies:
//   5. G, G2, G3, G4, V, GV send A's (frozen v1) requests with only the lever's text changed (G, G2, G3, G4: the names system
//      prompt and its empty-box line; V: the facts system prompt; each system prompt exactly A's with the lever's replacements,
//      G2's exactly G's with its one sentence replaced, and G3's/G4's exactly G2's with G2's sentence updated and the naming
//      sentence added), every other request byte-identical to A's; G4's requests are byte-identical to the v2 app's (names and
//      facts); S1 sends A's names request and ONE facts request (the S1 prompt, every kept entity listed, A's document text).
//   6. `ground` replays them through the app: the app's own requests equal G4 (app_variant), G4's recorded requests are byte-
//      identical to the app's (byte_identity), the recorded lever requests differ from A (frozen v1) only in the lever
//      (only_lever); V and G..G4 store what A stored (same replies); S1's one answer, split by each fact's main entity, stores
//      A's facts once with the tagged links (placeholder data).
//   7. S0 (dedupeAcross) on a small grounded run: exact twins, a claim kept under its speaker, a near twin only in near mode, an
//      unnamed twin kept under the entity read first, a non-twin untouched; `s0` on ground A keeps every fact or links it; the
//      scorer's linked view and duplicate counts run on every variant.
// These are controlled replies in meta-fake's recorded envelope, not live model output.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { ENTITY_NAMES_PROMPT, ENTITY_NAMES_PROMPT_V1, kept, loadInputs } from './lib/context-ab.mjs'
import { session } from './lib/context-ab-app.mjs'
import { applyEdits, appNamesMatchesG4, dedupeAcross, G_SYSTEM_EDITS, G2_SYSTEM_EDITS, G3_FROM_G2_EDITS, G4_FROM_G2_EDITS, G4_SYSTEM_EDITS, LEVERS, NAMES_SYSTEM_EDITS, NO_INSTRUCTION_A, NO_INSTRUCTION_G, V_SYSTEM_EDITS } from './lib/levers.mjs'

const { positionals, values } = parseArgs({ allowPositionals: true, options: { docs: { type: 'string' }, export: { type: 'string' }, document: { type: 'string' }, keep: { type: 'string' } } })
const port = Number(positionals[0])
if (!port) throw new Error('usage: node scripts/baseline-context-ab-probe.mjs <port> [--docs … --export … --document …] [--keep <dir>]')
const root = resolve(new URL('..', import.meta.url).pathname)
const keep = values.keep ? resolve(values.keep) : null
if (keep) mkdirSync(keep, { recursive: true })
// With --keep (real data) everything stays inside that folder; the app databases are removed at the end, the logs kept.
const work = keep ? mkdtempSync(join(keep, 'work-')) : mkdtempSync(join(tmpdir(), 'c204-ab-'))
const out = keep ?? work
const check = (label, cond, detail = '') => { assert.ok(cond, `${label} ${detail}`); console.log(`ok  ${label}`) }
const MODEL = 'canontracker-extract'
check('app entity-names-v2 prompt equals G4 applied to frozen entity-names-v1, byte for byte', appNamesMatchesG4() && ENTITY_NAMES_PROMPT === applyEdits(ENTITY_NAMES_PROMPT_V1, G4_SYSTEM_EDITS, 'G4'))

// ---------------------------------------------------------------------------------------------- Inputs
let docsPath = values.docs && resolve(values.docs), exportPath = values.export && resolve(values.export), filename = values.document
if (!docsPath) ({ docsPath, exportPath, filename } = placeholder())
const docs = JSON.parse(readFileSync(docsPath, 'utf8')), exp = JSON.parse(readFileSync(exportPath, 'utf8'))
const { run: prodRun } = loadInputs(docs, exp, filename)
const ticked = kept(prodRun)
const inputs = ['--docs', docsPath, '--export', exportPath, '--document', filename]

// The replies: the names step as the person's run offered them (plus what it dropped), and one facts answer for every entity
// (the run's stored facts, all entities in one answer; each entity's cleaner keeps its own), in c184's wire format.
const namesReply = JSON.stringify({ intent: 'create', names: [
  ...JSON.parse(prodRun.names).map(n => ({ name: n.name, type: n.type, aliases: n.aliases, unnamed: n.unnamed, quote: n.quote, same_as: n.same_as ?? [] })),
  ...JSON.parse(prodRun.dropped_names ?? '[]').filter(d => d.quote).map(d => ({ name: d.name, type: 'other', aliases: [], unnamed: false, quote: d.quote, same_as: [] })),
] })
const results = JSON.parse(prodRun.results)
const quoteOf = id => exp.evidence.find(e => e.fact_id === id)?.quote
const factsReply = JSON.stringify(results.reduce((o, r) => {
  for (const id of r.created_ids) {
    const f = exp.facts.find(x => x.id === id)
    const before = exp.audit.filter(a => a.event_type === 'candidate.corrected_and_accepted' && a.target_id === id).map(a => JSON.parse(a.detail).before.statement)[0]
    const statement = before ?? f.statement, quote = quoteOf(id)
    if (f.kind === 'claim') o.claims.push({ speaker: f.speaker === r.entity?.name ? r.name : f.speaker, about: r.name, statement, quote })
    else if (/_is$/.test(f.predicate) && f.value) o.attributes.push({ attribute: f.predicate.replace(/_is$/, ''), subject: r.name, value: f.value, statement, quote })
    else o.sentences.push({ subject: r.name, about: JSON.parse(f.participants ?? '[]'), statement, quote })
  }
  return o
}, { attributes: [], sentences: [], claims: [{ speaker: ticked[0].name, about: ticked[0].name, statement: 'A line nobody wrote.', quote: 'This sentence is not in the document.' }] }))
const queue = () => [{ fixture: 'chat-json-schema', content: namesReply }, ...ticked.map(() => ({ fixture: 'chat-json-schema', content: factsReply }))]
// S1's one answer: the same items, each tagged with its main entity (subject, or a claim's speaker); one sentence also names the
// second kept entity, so a link must come out of grounding.
const s1Reply = (() => {
  const r = JSON.parse(factsReply)
  for (const a of r.attributes) a.entities = [a.subject]
  for (const c of r.claims) c.entities = [c.speaker]
  r.sentences.forEach((x, i) => { x.entities = i === 0 && ticked[1] && ticked[1].name !== x.subject ? [x.subject, ticked[1].name] : [x.subject] })
  return JSON.stringify(r)
})()
const s1Queue = () => [{ fixture: 'chat-json-schema', content: namesReply }, { fixture: 'chat-json-schema', content: s1Reply }]
const LEVER_RUNS = Object.keys(LEVERS)

// ---------------------------------------------------------------------------------------------- Servers
const children = []
function start(cmd, args, env, log, cwd = root) {
  const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  const chunks = []
  child.stdout.on('data', c => chunks.push(c))
  child.stderr.on('data', c => chunks.push(c))
  child.on('exit', () => writeFileSync(join(work, log), Buffer.concat(chunks)))
  children.push(child)
  return child
}
async function ready(url) {
  for (let i = 0; i < 120; i++) { try { if ((await fetch(url)).status < 500) return } catch { /* not yet */ } await sleep(500) }
  throw new Error(`${url} did not start`)
}
const stop = async (child) => { if (child.exitCode === null) { child.kill('SIGTERM'); for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(250) } }
const appEnv = base => ({ HOST: 'localhost', PORT: String(port), NUXT_SESSION_PASSWORD: randomBytes(24).toString('hex'), NUXT_MODEL_MODE: 'live', NUXT_META_BASE_URL: base, NUXT_META_API_KEY: 'contract-fixture-only', NUXT_MODEL_ID: MODEL })
const app = `http://localhost:${port}`, fake = `http://localhost:${port + 1}`
function harness(args, env = {}) {
  return new Promise((ok, no) => {
    const c = spawn(process.execPath, ['scripts/baseline-context-ab.mjs', ...args, ...inputs], { cwd: root, env: { ...process.env, CT_AB_MODEL: MODEL, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''
    c.stdout.on('data', d => { text += d })
    c.stderr.on('data', d => { text += d })
    c.on('exit', code => (code === 0 ? ok(text) : no(new Error(`harness ${args.join(' ')} failed:\n${text}`))))
  })
}

try {
  const fakeProc = start(process.execPath, ['scripts/meta-fake.mjs', String(port + 1)], {}, 'meta-fake.log')
  await ready(`${fake}/_fixtures`)
  const appDir = join(work, 'app-1')
  mkdirSync(appDir)
  let server = start(process.execPath, [join(root, '.output/server/index.mjs')], appEnv(`${fake}/v1`), 'app-1.log', appDir)
  await ready(`${app}/api/health`)
  await sleep(1500) // the boot's model-list fetch is answered outside meta-fake's queue

  // 1. The app's own Create entity against meta-fake.
  const fakeCall = async (path, body, method = 'POST') => (await fetch(fake + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json()
  await fakeCall('/_queue', null, 'DELETE')
  await fakeCall('/_requests', null, 'GET')
  await fakeCall('/_queue', { fixtures: queue() })
  const s = session(app)
  const target = docs.documents.find(d => d.filename === filename)
  const { docId } = await s.project(target, { medium: 'prose', language: exp.project?.language ?? 'en' })
  const offered = await s.ok(`/api/documents/${docId}/entities`, { method: 'POST', body: {} })
  check('app: names step offered', offered.status === 'offered', offered.status)
  const names = ticked.map(t => offered.names.find(n => n.name === t.name)?.name)
  check('app: every kept name offered again', names.every(Boolean))
  const done = await s.ok(`/api/documents/${docId}/entities/extract`, { method: 'POST', body: { run: offered.id, names, answers: Object.fromEntries(offered.names.filter(n => n.question && names.includes(n.name)).map(n => [n.name, 'new'])) } })
  check('app: run done', done.status === 'done', done.status)
  const appReqs = (await fakeCall('/_requests', null, 'GET')).requests.filter(r => r.path.endsWith('/chat/completions'))
  check('app: one names request and one per kept name', appReqs.length === 1 + ticked.length, String(appReqs.length))
  const appStored = Object.fromEntries(done.results.map(r => [r.name, r.facts.map(f => `${f.statement} «${f.quote}»`).sort()]))

  // Harness A against the same replies.
  await fakeCall('/_queue', null, 'DELETE')
  await fakeCall('/_queue', { fixtures: queue() })
  const dirs = Object.fromEntries(['A', 'B', 'C', ...LEVER_RUNS].map(v => [v, join(out, 'runs', v)]))
  await harness(['A', '--out', dirs.A], { CT_AB_BASE_URL: `${fake}/v1`, CT_AB_API_KEY: 'contract-fixture-only' })
  const harnessReqs = (await fakeCall('/_requests', null, 'GET')).requests.filter(r => r.path.endsWith('/chat/completions'))
  const entityLine = r => r.body.messages[1].content.split('\n')[0]
  const keyOf = r => (r.body.messages[0].content.startsWith(ENTITY_NAMES_PROMPT) || r.body.messages[0].content.startsWith(ENTITY_NAMES_PROMPT_V1) ? 'names' : entityLine(r))
  const diffAgainstApp = reqs => reqs.map(h => {
    const a = appReqs.find(r => keyOf(r) === keyOf(h))
    return { request: keyOf(h), app_bytes: a?.raw.length ?? null, harness_bytes: h.raw.length, identical: !!a && a.raw === h.raw, first_difference: a && a.raw !== h.raw ? [...h.raw].findIndex((c, i) => c !== a.raw[i]) : null }
  })
  const diffA = diffAgainstApp(harnessReqs)
  check('A (frozen v1): names request differs from the v2 app, facts requests byte-identical to the app\'s',
    diffA.length === appReqs.length && diffA.find(d => d.request === 'names')?.identical === false && diffA.filter(d => d.request !== 'names').every(d => d.identical),
    JSON.stringify(diffA))

  // 2. B and C: only the input changes.
  for (const v of ['B', 'C']) {
    await fakeCall('/_queue', null, 'DELETE')
    await fakeCall('/_queue', { fixtures: queue() })
    await harness([v, '--out', dirs[v]], { CT_AB_BASE_URL: `${fake}/v1`, CT_AB_API_KEY: 'contract-fixture-only' })
    const reqs = (await fakeCall('/_requests', null, 'GET')).requests.filter(r => r.path.endsWith('/chat/completions'))
    check(`${v}: same number of requests`, reqs.length === harnessReqs.length)
    for (const r of reqs) {
      const a = harnessReqs.find(x => keyOf(x) === keyOf(r))
      const { messages: m1, ...rest1 } = r.body, { messages: m0, ...rest0 } = a.body
      assert.deepEqual(rest1, rest0, `${v}: model, temperature and effort as A`)
      assert.equal(m1[0].content, m0[0].content, `${v}: system prompt as A`)
      const at = m0[1].content.indexOf('Document: ')
      if (v === 'C') {
        const extra = m1[1].content.slice(at, m1[1].content.indexOf('Document: ', at))
        assert.ok(extra.startsWith('Project context (') && extra.endsWith('\n\n'), 'C: one context block before Document:')
        assert.equal(m1[1].content.replace(extra, ''), m0[1].content, 'C: A\'s message otherwise')
      } else {
        assert.ok(m1[1].content.slice(at).startsWith('The document below is a whole folder:'), 'B: the folder sentence before Document:')
        assert.ok(m1[1].content.includes(target.content), 'B: the target is in the folder text')
        assert.equal(m1[1].content.slice(0, at), m0[1].content.slice(0, at), 'B: A\'s message up to the document')
      }
    }
    check(`${v}: model, effort, temperature, system prompts as A; only the input changed`, true)
  }

  // 5. The levers: only the lever's text changes.
  for (const v of LEVER_RUNS) {
    const lever = LEVERS[v]
    await fakeCall('/_queue', null, 'DELETE')
    await fakeCall('/_queue', { fixtures: lever.s1 ? s1Queue() : queue() })
    await harness([v, '--out', dirs[v]], { CT_AB_BASE_URL: `${fake}/v1`, CT_AB_API_KEY: 'contract-fixture-only' })
    const reqs = (await fakeCall('/_requests', null, 'GET')).requests.filter(r => r.path.endsWith('/chat/completions'))
    const aNames = harnessReqs.find(x => keyOf(x) === 'names')
    if (lever.s1) {
      check('S1: two requests (names, one facts call)', reqs.length === 2, String(reqs.length))
      check('S1: the names request byte-identical to A\'s', reqs[0].raw === aNames.raw)
      const f = reqs[1].body, a0 = harnessReqs.find(x => keyOf(x) !== 'names').body
      const { messages: m1, ...rest1 } = f, { messages: m0, ...rest0 } = a0
      assert.deepEqual(rest1, rest0, 'S1: model, temperature and effort as A')
      assert.ok(m1[0].content.includes('for the entities listed') && m1[0].content.includes('"entities"') && m1[0].content !== m0[0].content, 'S1: the S1 system prompt')
      assert.ok(m1[1].content.startsWith('Entities:\n') && ticked.every(t => m1[1].content.includes(`- ${t.name}`)), 'S1: every kept entity listed')
      assert.equal(m1[1].content.slice(m1[1].content.indexOf('Document: ')), m0[1].content.slice(m0[1].content.indexOf('Document: ')), 'S1: A\'s document text')
      check('S1: one facts call listing every kept entity over A\'s document text; model, effort, temperature as A', true)
      continue
    }
    check(`${v}: same number of requests as A`, reqs.length === harnessReqs.length, String(reqs.length))
    for (const r of reqs) {
      const isNames = r.body.messages[1].content.includes(NO_INSTRUCTION_A) || r.body.messages[1].content.includes(NO_INSTRUCTION_G)
      const a = isNames ? aNames : harnessReqs.find(x => keyOf(x) === keyOf(r))
      const changed = isNames ? lever.names : lever.facts
      if (!changed) { assert.equal(r.raw, a.raw, `${v}: ${isNames ? 'names' : keyOf(r)} byte-identical to A`); continue }
      const { messages: m1, ...rest1 } = r.body, { messages: m0, ...rest0 } = a.body
      assert.deepEqual(rest1, rest0, `${v}: model, temperature and effort as A`)
      assert.notEqual(m1[0].content, m0[0].content, `${v}: the system prompt changed`)
      assert.equal(m1[0].content, applyEdits(m0[0].content, isNames ? NAMES_SYSTEM_EDITS[lever.names] : V_SYSTEM_EDITS, v), `${v}: the system prompt is A's with exactly the lever's replacements`)
      if (isNames && lever.names === 'G2') {
        const g = applyEdits(m0[0].content, G_SYSTEM_EDITS, 'G')
        assert.equal(m1[0].content, applyEdits(g, [[G_SYSTEM_EDITS[0][1], G2_SYSTEM_EDITS[0][1]]], 'G→G2'), 'G2: G\'s system prompt with only its one sentence replaced')
        check('G2: differs from G only in its one system sentence; the user message is G\'s', true)
      }
      if (isNames && lever.names === 'G3') {
        const g2 = applyEdits(m0[0].content, G2_SYSTEM_EDITS, 'G2')
        assert.equal(m1[0].content, applyEdits(g2, G3_FROM_G2_EDITS, 'G2→G3'), 'G3: G2\'s system prompt with only G2\'s sentence updated and the naming sentence added')
        check('G3: differs from G2 only in G2\'s sentence and the added naming sentence; the user message is G\'s', true)
      }
      if (isNames && lever.names === 'G4') {
        const g2 = applyEdits(m0[0].content, G2_SYSTEM_EDITS, 'G2')
        assert.equal(m1[0].content, applyEdits(g2, G4_FROM_G2_EDITS, 'G2→G4'), 'G4: G2\'s system prompt with only G2\'s sentence updated and the role-only naming sentence added')
        check('G4: differs from G2 only in G2\'s sentence and the added role-only naming sentence; the user message is G\'s', true)
      }
      assert.equal(isNames ? m1[1].content.replace(NO_INSTRUCTION_G, NO_INSTRUCTION_A) : m1[1].content, m0[1].content, `${v}: the user message as A's${isNames ? ' but its empty-box line' : ''}`)
    }
    if (v === 'G4') {
      const diff = diffAgainstApp(reqs)
      writeFileSync(join(out, 'byte-identity.json'), `${JSON.stringify({ variant: 'G4', app_requests: appReqs.length, harness_requests: reqs.length, diff }, null, 2)}\n`)
      console.log(diff.map(d => `   ${d.identical ? 'same' : 'DIFF'}  ${d.harness_bytes} bytes  ${d.request.slice(0, 70)}`).join('\n'))
      check('G4: request bodies byte-identical to the app\'s (entity-names-v2 = G4)', diff.length === appReqs.length && diff.every(d => d.identical), JSON.stringify(diff.filter(d => !d.identical)))
    }
    check(`${v}: only the lever's text differs from A (names ${lever.names ? 'changed' : 'byte-identical'}, facts ${lever.facts ? 'changed' : 'byte-identical'})`, true)
  }
  await stop(server)

  // 3. Ground the three runs through the app (its model calls answered by the harness's replay).
  const appDir2 = join(work, 'app-2')
  mkdirSync(appDir2)
  server = start(process.execPath, [join(root, '.output/server/index.mjs')], appEnv(`http://localhost:${port + 2}/v1`), 'app-2.log', appDir2)
  await ready(`${app}/api/health`)
  const storedOf = g => Object.fromEntries(g.entities.map(e => [e.name, e.facts.map(f => `${f.statement} «${f.quote}»`).sort()]))
  let groundedA = null
  for (const v of ['A', 'B', 'C', ...LEVER_RUNS]) {
    await harness(['ground', dirs[v], '--app', app, '--replay-port', String(port + 2)])
    const g = JSON.parse(readFileSync(join(dirs[v], 'grounded.json'), 'utf8'))
    check(`ground ${v}: every kept entity done`, g.entities.length === ticked.length && g.entities.every(e => e.status === 'done'), JSON.stringify(g.entities.map(e => [e.name, e.status, e.error_code])))
    check(`ground ${v}: the app's requests equal G4 (${g.app_variant.variant}, ${g.app_variant.identical}/${g.app_variant.checked})`, g.app_variant.all && g.app_variant.variant === 'G4' && g.app_variant.names === 'G4' && g.app_variant.facts === 'A', JSON.stringify(g.app_variant))
    if (LEVERS[v] && !LEVERS[v].s1) {
      check(`ground ${v}: the recorded requests differ from A's only in the lever (${g.only_lever.holds}/${g.only_lever.checked})`, g.only_lever.all && g.only_lever.checked === 1 + ticked.length, JSON.stringify(g.only_lever))
      assert.deepEqual(storedOf(g), storedOf(groundedA), `ground ${v}: same replies as A, same facts stored`)
      check(`ground ${v}: the same replies store what A stored`, true)
    }
    if (v === 'G4') {
      check(`ground G4: the app's requests byte-identical to the recorded ones (${g.byte_identity.identical}/${g.byte_identity.checked})`, g.byte_identity.all && g.byte_identity.checked === 2 + ticked.length, JSON.stringify(g.byte_identity))
    }
    if (LEVERS[v]?.s1) {
      check('ground S1: every item filed under a kept entity', g.s1?.unfiled === 0, JSON.stringify(g.s1))
      const linked = g.entities.flatMap(e => e.facts.filter(f => f.links?.length))
      check('ground S1: the tagged second entity comes out as a link', !ticked[1] || linked.length >= 1, JSON.stringify(linked))
      if (!values.docs) {
        assert.deepEqual(storedOf(g), storedOf(groundedA), 'ground S1 stores A\'s facts once each')
        check('ground S1: placeholder items each about one entity: the split stores exactly what A stored', true)
      }
    }
    if (v === 'A') {
      groundedA = g
      check('ground A: names differ from frozen A, facts match A\'s bytes',
        g.byte_identity.all === false && g.requests.filter(r => r.step.startsWith('names:')).every(r => r.same_bytes === false) && g.requests.filter(r => r.step === 'facts').every(r => r.same_bytes === true),
        JSON.stringify(g.byte_identity))
      const grounded = Object.fromEntries(g.entities.map(e => [e.name, e.facts.map(f => `${f.statement} «${f.quote}»`).sort()]))
      assert.deepEqual(grounded, appStored, 'ground A stores what the app stored')
      check('ground A: stores exactly what the app stored in step 1', true)
    }
  }
  await stop(server)
  await stop(fakeProc)

  // 7. S0: the decision rules on a small grounded run, then `s0` on ground A.
  s0Rules()
  const s0Dir = join(out, 'runs', 'S0')
  await harness(['s0', dirs.A, '--out', s0Dir, '--mode', 'near'])
  const s0 = JSON.parse(readFileSync(join(s0Dir, 'grounded.json'), 'utf8'))
  const nA = groundedA.entities.reduce((t, e) => t + e.facts.length, 0), nS = s0.entities.reduce((t, e) => t + e.facts.length, 0)
  check(`s0 on ground A: every fact kept or linked (${nS} kept + ${s0.s0.removed} linked = ${nA})`, nS + s0.s0.removed === nA && s0.s0.linked.length === s0.s0.removed)
  const again = dedupeAcross(groundedA, { mode: 'near' })
  assert.deepEqual(again.entities, s0.entities, 's0 is deterministic')
  check('s0 is deterministic (same input, same output)', true)

  // 4. The export's own run, the key and the scorer.
  const prodDir = join(out, 'runs', 'prod')
  await harness(['prod', '--out', prodDir])
  const keyPath = join(out, 'key.json')
  await new Promise((ok, no) => spawn(process.execPath, ['scripts/baseline-context-key.mjs', '--export', exportPath, '--document', filename, '--out', keyPath], { cwd: root, stdio: 'inherit' }).on('exit', c => (c ? no(new Error('key')) : ok())))
  const scoreJson = join(out, 'score.json')
  await new Promise((ok, no) => spawn(process.execPath, ['scripts/baseline-context-score.mjs', keyPath, prodDir, dirs.A, dirs.B, dirs.C, ...LEVER_RUNS.map(v => dirs[v]), s0Dir, '--json', scoreJson, '--table'], { cwd: root, stdio: 'inherit' }).on('exit', c => (c ? no(new Error('score')) : ok())))
  const score = JSON.parse(readFileSync(scoreJson, 'utf8'))
  check('score: the export\'s own run reproduces the person\'s decisions', score.results[0].self_check.reproduces_decisions, JSON.stringify(score.results[0].self_check))
  const byRun = Object.fromEntries(score.results.map(r => [r.run, r]))
  check('score: G4\'s replayed run is scored (byte identity carried)', byRun.G4?.byte_identity?.all === true)
  check('score: A\'s replayed run reports non-identity for names (app is G4)', byRun.A?.byte_identity?.all === false)
  check('score: every lever run and S0 scored, with duplicate counts and edits', [...LEVER_RUNS, 'S0'].every(v => byRun[v] && Number.isInteger(byRun[v].duplicates.exact) && Array.isArray(byRun[v].edits)))
  check('score: S1\'s links give it a linked view', !ticked[1] || (byRun.S1.linked && byRun.S1.linked.links >= 1), JSON.stringify(byRun.S1.linked))
  console.log(`\nc204 context A/B probe: all checks passed (${keep ? `kept in ${keep}` : 'placeholder data'})`)
} finally {
  for (const c of children) await stop(c)
  for (const d of ['app-1', 'app-2', 'placeholder']) rmSync(join(work, d), { recursive: true, force: true })
  if (!keep) rmSync(work, { recursive: true, force: true })
  else console.log(`server logs in ${work}`)
}

// ---------------------------------------------------------------------------------------------- S0 decision rules
function s0Rules() {
  const f = (statement, quote, extra = {}) => ({ id: null, shape: extra.shape ?? 'sentence', kind: extra.shape ?? 'sentence', subject: null, speaker: extra.speaker ?? null, statement, quote })
  const q1 = 'The ferryman Oskar brought her bread on Tuesdays.', q2 = '"The fog comes early this year," Oskar said.', q3 = 'Mira kept the lighthouse on Gull Rock.', q4 = 'She lit the lamp every night at nine.'
  const g = { variant: 'A', names: { offered: [{ name: 'Mira', aliases: ['Mira Holm'] }, { name: 'Oskar', aliases: [] }, { name: 'Gull Rock', aliases: [] }] }, entities: [
    { name: 'Mira', title: 'Mira', facts: [f('Oskar brings Mira bread on Tuesdays.', q1), f('The fog comes early this year.', q2, { shape: 'claim', speaker: 'Oskar' }), f('Mira keeps the lighthouse on Gull Rock.', q3), f('The lamp is lit every night at nine.', q4), f('Mira is alone.', q3)] },
    { name: 'Oskar', title: 'Oskar', facts: [f('Oskar brings Mira bread on Tuesdays.', q1), f('The fog comes early this year.', q2, { shape: 'claim', speaker: 'Oskar' })] },
    { name: 'Gull Rock', title: 'Gull Rock', facts: [f('The lighthouse on Gull Rock is kept by Mira.', q3), f('The lamp is lit every night at nine.', q4), f('Mira is alone.', q4)] },
  ] }
  const view = r => Object.fromEntries(r.entities.map(e => [e.name, e.facts.map(x => `${x.statement}${x.links ? ` →${x.links.join(',')}` : ''}`)]))
  const exact = dedupeAcross(g, { mode: 'exact' })
  assert.deepEqual(view(exact), {
    Mira: ['Mira keeps the lighthouse on Gull Rock.', 'The lamp is lit every night at nine. →Gull Rock', 'Mira is alone.'],
    Oskar: ['Oskar brings Mira bread on Tuesdays. →Mira', 'The fog comes early this year. →Mira'],
    'Gull Rock': ['The lighthouse on Gull Rock is kept by Mira.', 'Mira is alone.'],
  }, 's0 exact')
  assert.deepEqual(exact.s0.by_rule, { speaker: 1, named_first: 1, read_first: 1 }, 's0 exact rules')
  check('s0 exact: a sentence kept under the entity it names first, a claim under its speaker, an unnamed twin under the entity read first, near twins and a different quote untouched', true)
  const near = dedupeAcross(g, { mode: 'near' })
  assert.deepEqual(view(near).Mira[0], 'Mira keeps the lighthouse on Gull Rock. →Gull Rock', 's0 near keeps the near twin under Mira')
  assert.ok(!view(near)['Gull Rock'].includes('The lighthouse on Gull Rock is kept by Mira.'), 's0 near links the reworded twin')
  check('s0 near: a reworded twin of the same quote kept once, under the entity named first', true)
  // S0b: the grammatical subject (the statement opens with the bare name); a possessive opening is not the subject.
  const q5 = 'Gull Rock was hers.'
  const g2 = { ...g, entities: g.entities.map(e => ({ ...e, facts: [...e.facts, ...(e.name === 'Oskar' ? [] : [f("Gull Rock's keeper is Mira.", q5)])] })) }
  const named = dedupeAcross(g2, { mode: 'exact' }), subj = dedupeAcross(g2, { mode: 'exact', keeper: 'subject' })
  assert.ok(view(named)['Gull Rock'].includes("Gull Rock's keeper is Mira. →Mira"), 'named first: the possessive name counts')
  assert.ok(view(subj).Mira.includes("Gull Rock's keeper is Mira. →Gull Rock"), 'subject: a possessive opening is not the subject; read first')
  assert.ok(view(subj).Oskar.includes('Oskar brings Mira bread on Tuesdays. →Mira') && view(subj).Oskar.includes('The fog comes early this year. →Mira'), 'subject: bare opening name and speaker')
  assert.deepEqual(subj.s0.by_rule, { speaker: 1, subject: 1, read_first: 2 }, 's0b rules')
  check('s0b: kept under the entity whose bare name opens the statement; a possessive opening falls to the entity read first', true)
}

// ---------------------------------------------------------------------------------------------- Placeholder data
// A small invented story in the export's shape: one folder with two chapters, one World note, a Create entity run on chapter 1
// with a person's decisions (kept/unticked names; accepted, edited and rejected facts).
function placeholder() {
  const dir = join(work, 'placeholder')
  mkdirSync(dir)
  const ch1 = 'Chapter 1\n\nMira kept the lighthouse on Gull Rock. She lit the lamp every night at nine.\n\nThe ferryman Oskar brought her bread on Tuesdays. "The fog comes early this year," Oskar said.\n\nA stranger in a grey coat watched the lamp from the pier.'
  const ch2 = 'Chapter 2\n\nThe fog came early. Mira lit the lamp at eight.'
  const world = '# Gull Rock\n\nGull Rock is an island in the northern sea. Mira Holm is its keeper; she came there in her twenties.'
  const docs = { folders: [{ id: 'fld_a', name: 'Book 1', parent_id: null }, { id: 'fld_world', name: 'World', parent_id: null }], documents: [
    { id: 'doc_ch1', filename: 'ch1.md', title: 'Chapter 1 — The lamp', version: 1, folder_id: 'fld_a', archived_at: null, content: ch1 },
    { id: 'doc_ch2', filename: 'ch2.md', title: 'Chapter 2 — Fog', version: 1, folder_id: 'fld_a', archived_at: null, content: ch2 },
    { id: 'doc_w', filename: '01-gull-rock.md', title: 'Gull Rock', version: 1, folder_id: 'fld_world', archived_at: null, content: world },
  ] }
  const name = (n, type, quote, unnamed = false) => ({ name: n, aliases: [], type, unnamed, title: unnamed ? `${n} (unnamed)` : n, quote, passage_id: 'p', line: 1, same_as: [], match: null, question: null })
  const names = [name('Mira', 'character', 'Mira kept the lighthouse on Gull Rock.'), name('Oskar', 'character', 'The ferryman Oskar brought her bread on Tuesdays.'),
    name('Gull Rock', 'location', 'Mira kept the lighthouse on Gull Rock.'), name('Stranger in a grey coat', 'character', 'A stranger in a grey coat watched the lamp from the pier.', true)]
  const f = (id, kind, predicate, statement, quote, extra = {}) => ({ id, kind, subject: extra.subject ?? 'Mira', predicate, object: null, value: extra.value ?? null, statement, status: extra.status ?? 'canon', origin: 'entity-run:erun_p', speaker: extra.speaker ?? null, participants: '[]', rationale: extra.rationale ?? null, quote })
  const facts = [
    f('fact_1', 'sentence', 'states', 'Mira keeps the lighthouse on Gull Rock.', 'Mira kept the lighthouse on Gull Rock.'),
    f('fact_2', 'sentence', 'states', 'Mira lights the lamp every night at nine.', 'She lit the lamp every night at nine.'),
    f('fact_3', 'character', 'role_is', 'Mira is the keeper.', 'Mira kept the lighthouse on Gull Rock.', { value: 'kept the lighthouse' }),
    f('fact_4', 'sentence', 'states', 'Oskar brings Mira bread on Tuesdays.', 'The ferryman Oskar brought her bread on Tuesdays.', { subject: 'Oskar' }),
    f('fact_5', 'claim', 'says', 'The fog comes early this year.', '"The fog comes early this year," Oskar said.', { subject: 'Oskar', speaker: 'Oskar', status: 'rejected', rationale: 'Too trivial' }),
  ]
  const ev = facts.map(x => ({ id: `ev_${x.id}`, fact_id: x.id, document_id: 'doc_ch1', passage_id: 'p', quote: x.quote, verified: 1, support: null, repinned_to: null }))
  const results = [{ name: 'Mira', entity: { id: 'ent_m', name: 'Mira', created: true }, status: 'done', created_ids: ['fact_1', 'fact_2', 'fact_3'], facts: facts.slice(0, 3).map(x => ({ id: x.id, statement: x.statement, quote: x.quote })), same: 0, merged: 0, dropped: {} },
    { name: 'Oskar', entity: { id: 'ent_o', name: 'Oskar', created: true }, status: 'done', created_ids: ['fact_4', 'fact_5'], facts: facts.slice(3).map(x => ({ id: x.id, statement: x.statement, quote: x.quote })), same: 0, merged: 0, dropped: {} }]
  const at = '2026-12-01T10:00:00.000Z'
  const exp = {
    project: { id: 'prj_p', name: 'Placeholder', language: 'en' },
    documents: docs.documents.map(d => ({ id: d.id, filename: d.filename, version: 1 })),
    entity_runs: [{ id: 'erun_p', document_id: 'doc_ch1', version: 1, instruction: null, mode: 'names', status: 'done', names: JSON.stringify(names), dropped_names: '[]', ticked: JSON.stringify(['Mira', 'Oskar']), answers: '{}', results: JSON.stringify(results), model_id: MODEL, prompt_versions: JSON.stringify({ names: 'entity-names-v1', facts: 'entity-facts-v1' }), created_at: at }],
    entities: [{ id: 'ent_m', name: 'Mira', kind: 'character', origin: 'generated', created_at: at }, { id: 'ent_o', name: 'Oskar', kind: 'character', origin: 'generated', created_at: at }],
    facts: facts.map(({ quote: _q, ...x }) => ({ ...x, statement: x.id === 'fact_2' ? 'Mira lights the lighthouse lamp every night at nine.' : x.statement })),
    evidence: ev,
    audit: [
      { id: 'a1', event_type: 'candidate.corrected_and_accepted', target_type: 'fact', target_id: 'fact_2', actor: 'usr_p', detail: JSON.stringify({ before: { statement: 'Mira lights the lamp every night at nine.' }, after: { statement: 'Mira lights the lighthouse lamp every night at nine.' } }), created_at: at },
      { id: 'a2', event_type: 'candidate.rejected', target_type: 'fact', target_id: 'fact_5', actor: 'usr_p', detail: JSON.stringify({ rationale: 'Too trivial', statement: 'The fog comes early this year.' }), created_at: at },
    ],
    model_calls: [],
  }
  writeFileSync(join(dir, 'docs.json'), JSON.stringify(docs))
  writeFileSync(join(dir, 'export.json'), JSON.stringify(exp))
  return { docsPath: join(dir, 'docs.json'), exportPath: join(dir, 'export.json'), filename: 'ch1.md' }
}
