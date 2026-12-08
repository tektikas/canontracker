#!/usr/bin/env node
// c204: Create entity with more context, an offline-scored A/B. Manual tool, not a gate (the live mode calls a model).
//
//   1. Run a variant (live; the PM runs this on a trusted machine, 2 runs per variant):
//        CT_AB_BASE_URL=<OpenAI-compatible base, e.g. https://…/v1> CT_AB_API_KEY=<key> [CT_AB_MODEL=canontracker-extract] [CT_AB_EFFORT=low] \
//        node scripts/baseline-context-ab.mjs <A|B|C> --out <new dir> --docs <documents.json> --export <export.json> --document <filename>
//          [--language <code>, default the export's project language] [--medium prose] [--types <types.json>] [--known-names <names.json>]
//          [--world '^0[1-8]-'] [--context-max-chars 40000] [--summaries <json>] [--accepted <json>]
//      Both steps of Create entity: the names step on the variant's input, then one facts call per name the person KEPT in the
//      export's run (their entries as the names step offered them, so every variant reads facts for the same entities). Writes
//      <out>/run.json (setup, what the variant added, each call's status, usage and request sha256, the model's listed price),
//      <out>/requests/*.json (each request body exactly as sent) and <out>/replies/*.json (each reply exactly as received).
//      The key is read from the environment and never written or printed. No retries (the app makes none).
//   2. Ground it through the real app (offline): start a production build in live mode with NUXT_META_BASE_URL pointing at
//      the replay port and NUXT_MODEL_ID set to the run's model, then
//        node scripts/baseline-context-ab.mjs ground <run dir> --app <app url> --replay-port <port> --docs … --export … --document …
//      It serves the run's recorded replies (the names step's, and each entity's by its "Entity:" line) to a throwaway account's
//      project holding only the target document, runs Create entity there (names step with the variant's names; then the kept
//      names' facts), and writes <run dir>/grounded.json: what the app offered and stored. Grounding is therefore the app's own
//      (quote found in the target, the cleaner, the orchestration's checks, the in-run dedup). When the run's variant equals
//      the app's (or A), it also checks whether every request the app sends is byte-identical to the recorded one (byte_identity).
//   3. Turn the export's own stored run into the same shape (no model):
//        node scripts/baseline-context-ab.mjs prod --out <new dir> --docs … --export … --document …
//   Then score: node scripts/baseline-context-score.mjs <key.json> <run dirs…> (key: scripts/baseline-context-key.mjs).
//
// c205 levers (scripts/lib/levers.mjs), each ONE change against A, run and grounded the same way:
//   G   the names step lists only the entities the story carries;  V   a claim keeps the belief verb the text gives it;
//   G2  (c207) G's user line with a softer sentence: keeps role people, the places the story uses and a main character's own
//       things; still cuts passing objects, shifts and crowds, passing real-world mentions and parts of a listed entity;
//   G3  (c208) G2 + off-stage role mentions (a role/job person who matters to what happens counts even once or off-stage) and
//       a naming sentence (use the text's own words, language and spelling; never translate or paraphrase a name, role or title);
//   G4  (c208 step 3) G2 + off-stage role mentions (G3's updated sentence) and the naming sentence limited to named people and
//       roles (never translate; unnamed non-role entities keep the app's wording rule);
//   GV  G + V (GSV = S0 applied to GV's grounded run);  S1  one facts call per document, each fact tagged with its entities
//       (2 calls: names, then `facts-all`; `ground` splits that answer by each fact's main entity, so the app grounds it per
//       entity, and records the other tagged entities as links).
//   4. S0, no model call: node scripts/baseline-context-ab.mjs s0 <grounded run dir> --out <new dir> [--mode exact|near] [--near 0.5]
//      [--keeper named_first|subject] (subject = S0b: kept under the entity that opens the statement with its bare name)
//      Twins across entities in the grounded run kept once (lib/levers.mjs dedupeAcross), links instead; run.json copied.
//   `ground` checks which variant the app's own requests equal (app_variant; never calls a v2 app "A"), and for a
//   lever run that the recorded request differs from A (frozen v1) only in the lever's text (only_lever).
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { appFold, entityInput, ENTITY_FACTS_PROMPT, ENTITY_NAMES_PROMPT, ENTITY_NAMES_PROMPT_V1, estTokens, factsBody, loadInputs, namesBody, setupOf, sha256, variantInput, VARIANTS } from './lib/context-ab.mjs'
import { factShape } from '../shared/utils/attributes.ts'
import { session } from './lib/context-ab-app.mjs'
import { applyEdits, dedupeAcross, LEVER_VARIANTS, LEVERS, leverFactsBody, leverNamesBody, NAMES_SYSTEM_EDITS, NO_INSTRUCTION_A, NO_INSTRUCTION_G, s1Body, s1Split, V_SYSTEM_EDITS } from './lib/levers.mjs'

const ALL_VARIANTS = [...VARIANTS, ...LEVER_VARIANTS]
const usage = 'node scripts/baseline-context-ab.mjs <A|B|C|G|G2|G3|G4|V|GV|S1|prod> --out <dir> --docs <documents.json> --export <export.json> --document <filename> [options]\n'
  + '       node scripts/baseline-context-ab.mjs ground <run dir> --app <url> --replay-port <port> --docs … --export … --document …\n'
  + '       node scripts/baseline-context-ab.mjs s0 <grounded run dir> --out <dir> [--mode exact|near] [--near 0.5] --docs … --export … --document …'
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  out: { type: 'string' }, docs: { type: 'string' }, export: { type: 'string' }, document: { type: 'string' },
  language: { type: 'string' }, medium: { type: 'string', default: 'prose' }, types: { type: 'string' }, 'known-names': { type: 'string' },
  world: { type: 'string', default: '^0[1-8]-' }, 'context-max-chars': { type: 'string', default: '40000' }, summaries: { type: 'string' }, accepted: { type: 'string' },
  app: { type: 'string' }, 'replay-port': { type: 'string' }, mode: { type: 'string', default: 'exact' }, near: { type: 'string', default: '0.5' }, keeper: { type: 'string', default: 'named_first' }, help: { type: 'boolean' },
} })
if (values.help || !positionals.length) { console.log(usage); process.exit(values.help ? 0 : 1) }
const mode = positionals[0]
const json = p => JSON.parse(readFileSync(resolve(p), 'utf8'))
if (!values.docs || !values.export || !values.document) throw new Error(`--docs, --export and --document are required.\n${usage}`)
const docs = json(values.docs), exp = json(values.export)
const { target, run: prodRun, ticked } = loadInputs(docs, exp, values.document)
const write = (dir, name, data) => writeFileSync(join(dir, name), typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`)
const freshDir = (dir) => {
  if (!dir) throw new Error('--out <dir> is required.')
  const d = resolve(dir)
  if (existsSync(d) && readdirSync(d).length) throw new Error(`${d} is not empty: every run gets its own folder, so no measurement is overwritten.`)
  mkdirSync(join(d, 'requests'), { recursive: true })
  mkdirSync(join(d, 'replies'), { recursive: true })
  return d
}
const setup = setupOf({
  model: process.env.CT_AB_MODEL || prodRun.model_id || 'canontracker-extract', effort: process.env.CT_AB_EFFORT ?? 'low',
  language: values.language ?? exp.project?.language ?? 'en', medium: values.medium, types: values.types ? json(values.types) : undefined,
  knownNames: values['known-names'] ? json(values['known-names']) : [],
})

if (ALL_VARIANTS.includes(mode)) await runVariant(mode)
else if (mode === 'prod') fromExport()
else if (mode === 's0') applyS0(positionals[1])
else if (mode === 'ground') await ground(positionals[1])
else throw new Error(`Unknown mode ${mode}.\n${usage}`)

// ------------------------------------------------------------------------------------------------ 1. A variant, live
async function runVariant(variant) {
  const base = (process.env.CT_AB_BASE_URL ?? '').replace(/\/$/, '')
  const key = process.env.CT_AB_API_KEY
  if (!base || !key) throw new Error('Set CT_AB_BASE_URL and CT_AB_API_KEY (the key is never printed or stored).')
  const out = freshDir(values.out)
  const input = variantInput(LEVERS[variant] ? 'A' : variant, docs, target, { // a lever reads the document alone, as A
    world: values.world, contextMaxChars: Number(values['context-max-chars']),
    summaries: values.summaries ? json(values.summaries) : [], accepted: values.accepted ? json(values.accepted) : [],
  })
  const host = new URL(base).host
  const meta = { variant, target: { filename: target.filename, id: target.id, title: target.title, chars: target.content.length }, base_host: host,
    setup: { ...setup, knownNames: setup.knownNames.length }, added: input.added, started_at: new Date().toISOString(), calls: [], price: await listedPrice(base, key, setup.model) }
  if (variant === 'C' && !(input.added.summaries || input.added.accepted)) meta.note = 'C adds World documents only: no earlier chapter summaries and no accepted entities were given (none existed before this run for the first chapter).'
  const call = async (file, step, entity, body) => {
    const raw = JSON.stringify(body)
    write(out, `requests/${file}.json`, raw)
    const started = Date.now()
    const rec = { file, step, entity, request_sha256: sha256(raw), request_est_tokens: estTokens(body.messages[0].content + body.messages[1].content) }
    try {
      const res = await fetch(`${base}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' }, body: raw, signal: AbortSignal.timeout(180_000) })
      const text = await res.text()
      write(out, `replies/${file}.json`, text)
      let parsed = null
      try { parsed = JSON.parse(text) } catch { /* recorded as is */ }
      Object.assign(rec, { status: res.status, latency_ms: Date.now() - started, answered_model: typeof parsed?.model === 'string' ? parsed.model : null, usage: parsed?.usage ?? null })
    } catch (e) {
      Object.assign(rec, { status: 0, latency_ms: Date.now() - started, error: e.name === 'TimeoutError' ? 'timeout' : String(e.cause?.code ?? e.message).slice(0, 200) })
    }
    meta.calls.push(rec)
    console.log(`${step}${entity ? ` ${entity}` : ''}: HTTP ${rec.status} in ${rec.latency_ms} ms`)
    return rec
  }
  const lever = LEVERS[variant]
  if (lever) meta.lever = { names_prompt_changed: lever.names, facts_prompt_changed: lever.facts, one_facts_call: !!lever.s1 }
  await call('names', 'names', null, lever ? leverNamesBody(variant, setup, input.doc) : namesBody(setup, input.doc, input.extra))
  if (lever?.s1) await call('facts-all', 'facts', null, s1Body(setup, input.doc, ticked.map(n => entityInput(n, setup))))
  else {
    const queue = ticked.map((n, i) => ({ i, n }))
    const body = n => (lever ? leverFactsBody(variant, setup, input.doc, entityInput(n, setup)) : factsBody(setup, input.doc, entityInput(n, setup), input.extra))
    const worker = async () => { for (let job = queue.shift(); job; job = queue.shift()) await call(`facts-${String(job.i).padStart(2, '0')}`, 'facts', job.n.name, body(job.n)) }
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker)) // three at a time, as the app reads them
  }
  meta.calls.sort((a, b) => a.file.localeCompare(b.file))
  meta.finished_at = new Date().toISOString()
  meta.tokens = tokensOf(meta.calls)
  write(out, 'run.json', meta)
  console.log(`wrote ${out} (${meta.calls.filter(c => c.status !== 200).length} failed calls; ground it next)`)
}
/** The model's price as the connection lists it (OpenRouter-style USD per token), or null. */
async function listedPrice(base, key, model) {
  try {
    const res = await fetch(`${base}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) })
    const list = (await res.json())?.data ?? []
    const m = list.find(x => x?.id === model) ?? list.find(x => x?.id?.replace(/^meta\//, '') === model.replace(/^meta\//, ''))
    if (!m?.pricing) return { listed: !!m, prompt: null, completion: null }
    const n = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
    return { listed: true, prompt: n(m.pricing.prompt), completion: n(m.pricing.completion), unit: 'USD per token' }
  } catch (e) { return { listed: false, error: String(e.message).slice(0, 120) } }
}
function tokensOf(calls) {
  const sum = (k, step) => calls.filter(c => !step || c.step === step).reduce((t, c) => t + (Number(c.usage?.[k]) || 0), 0)
  return { input: sum('prompt_tokens'), output: sum('completion_tokens'), names_input: sum('prompt_tokens', 'names'), facts_input: sum('prompt_tokens', 'facts'), reasoning: calls.reduce((t, c) => t + (Number(c.usage?.completion_tokens_details?.reasoning_tokens) || 0), 0) }
}

// ------------------------------------------------------------------------------------------------ 3. The export's own run
function fromExport() {
  const out = freshDir(values.out)
  const facts = new Map(exp.facts.map(f => [f.id, f]))
  const results = JSON.parse(prodRun.results)
  const offered = JSON.parse(prodRun.names)
  const calls = exp.model_calls.filter(c => c.target_type === 'entity_run' && (c.target_id === prodRun.id || c.target_id.startsWith(`${prodRun.id}/`)))
    .map(c => ({ file: c.target_id === prodRun.id ? 'names' : `facts-${c.target_id.split('/')[1]}`, step: c.target_id === prodRun.id ? 'names' : 'facts', status: c.status === 'ok' ? 200 : 0, latency_ms: c.latency_ms, answered_model: c.answered_model, usage: { prompt_tokens: c.input_tokens, completion_tokens: c.output_tokens }, cost_usd: c.cost_usd }))
  write(out, 'run.json', { variant: 'prod', source: 'export', run_id: prodRun.id, target: { filename: target.filename, id: target.id, title: target.title }, model: prodRun.model_id, prompt_versions: JSON.parse(prodRun.prompt_versions), calls, tokens: tokensOf(calls), cost_usd: calls.reduce((t, c) => t + (c.cost_usd ?? 0), 0) })
  write(out, 'grounded.json', {
    variant: 'prod', source: 'export',
    names: { offered: offered.map(nameView), dropped: JSON.parse(prodRun.dropped_names ?? '[]') },
    entities: results.map(r => ({ name: r.name, title: r.entity?.name ?? null, status: r.status, same: r.same, merged: r.merged, dropped: r.dropped,
      facts: r.facts.map(x => factView(facts.get(x.id), x)) })),
  })
  console.log(`wrote ${out} from run ${prodRun.id}`)
}
function nameView(n) { return { name: n.name, title: n.title, type: n.type, unnamed: n.unnamed, aliases: n.aliases, quote: n.quote, question: !!n.question } }
function factView(f, r) {
  return { id: f?.id ?? r?.id ?? null, shape: f ? factShape(f) : null, kind: f?.kind ?? null, subject: f?.subject ?? null, speaker: f?.speaker ?? null, statement: r?.statement ?? f?.statement, quote: r?.quote ?? f?.evidence?.[0]?.quote ?? null }
}

// ------------------------------------------------------------------------------------------------ 4. S0 on a grounded run
function applyS0(dir) {
  if (!dir) throw new Error(`s0 needs <grounded run dir> --out <dir>.\n${usage}`)
  const from = resolve(dir)
  const g = json(join(from, 'grounded.json'))
  if (!['exact', 'near'].includes(values.mode)) throw new Error('--mode is exact or near.')
  const out = freshDir(values.out)
  if (!['named_first', 'subject'].includes(values.keeper)) throw new Error('--keeper is named_first (the card\'s rule) or subject (S0b).')
  const s = dedupeAcross(g, { mode: values.mode, near: Number(values.near), keeper: values.keeper })
  const variant = g.variant === 'GV' ? 'GSV' : g.variant === 'A' ? 'S0' : `${g.variant}+S0`
  write(out, 'grounded.json', { ...s, variant: `${variant}${values.keeper === 'subject' ? 'b' : ''}${values.mode === 'near' ? '~near' : ''}`, source: `${g.source}+s0`, from_run: from })
  if (existsSync(join(from, 'run.json'))) write(out, 'run.json', { ...json(join(from, 'run.json')), s0_of: from })
  console.log(`wrote ${out}: S0 (${values.mode}) on ${g.variant}: ${s.s0.twin_groups} twin groups, ${s.s0.removed} copies linked instead (${JSON.stringify(s.s0.by_rule)})`)
}

// ------------------------------------------------------------------------------------------------ 2. Ground through the app
async function ground(dir) {
  if (!dir || !values.app || !values['replay-port']) throw new Error(`ground needs <run dir> --app <url> --replay-port <port>.\n${usage}`)
  const runDir = resolve(dir)
  const meta = json(join(runDir, 'run.json'))
  if (!ALL_VARIANTS.includes(meta.variant)) throw new Error(`${runDir} is not a variant run.`)
  if (existsSync(join(runDir, 'grounded.json'))) throw new Error(`${runDir} is already grounded.`)
  const runSetup = setupOf({ ...meta.setup, knownNames: setup.knownNames })
  const reply = file => existsSync(join(runDir, 'replies', `${file}.json`)) ? readFileSync(join(runDir, 'replies', `${file}.json`), 'utf8') : null
  const request = file => readFileSync(join(runDir, 'requests', `${file}.json`), 'utf8')
  const callOf = file => meta.calls.find(c => c.file === file)
  // The kept names' facts replies by their "Entity:" line (the facts message's first line, the same for every variant).
  // A (frozen v1) and every single-doc lever's names/facts bytes for this document, so ground identifies which variant the app's
  // own requests equal (app_variant) and checks that a lever run differs from A only in the lever (only_lever).
  const doc = { title: target.title, text: target.content }
  const aNames = JSON.stringify(namesBody(runSetup, doc, ''))
  const namesVariants = [['A', aNames], ...['G', 'G2', 'G3', 'G4'].map(v => [v, JSON.stringify(leverNamesBody(v, runSetup, doc))])]
  const aFacts = n => JSON.stringify(factsBody(runSetup, doc, entityInput(n, runSetup), ''))
  const vFacts = n => JSON.stringify(leverFactsBody('V', runSetup, doc, entityInput(n, runSetup)))
  const s1 = meta.variant === 'S1'
  const split = s1 && reply('facts-all') && callOf('facts-all')?.status === 200 ? s1Split(reply('facts-all'), ticked.map(n => entityInput(n, runSetup))) : null
  const byEntity = new Map(ticked.map((n, i) => {
    const file = `facts-${String(i).padStart(2, '0')}`
    const line = (s1 ? JSON.parse(aFacts(n)) : JSON.parse(request(file))).messages[1].content.split('\n')[0]
    return [line, { file, name: n.name, n }]
  }))
  // A lever run's recorded request is A's (frozen v1) with only the lever's text changed (G..G4: the names system prompt and
  // empty-box line; V: the facts system prompt). S1's one request is checked in the probe.
  const lever = LEVERS[meta.variant]
  const onlyLever = (recorded, a, step) => {
    const r = JSON.parse(recorded), x = JSON.parse(a)
    const changed = step === 'names' ? lever.names : lever.facts
    const sameRest = JSON.stringify({ ...r, messages: null }) === JSON.stringify({ ...x, messages: null })
    if (!changed) return recorded === a
    // The system prompt must be A's with exactly the lever's replacements applied (c207: not merely "different").
    if (step === 'names') return sameRest && r.messages[0].content === applyEdits(x.messages[0].content, NAMES_SYSTEM_EDITS[lever.names], lever.names) && r.messages[1].content.replace(NO_INSTRUCTION_G, NO_INSTRUCTION_A) === x.messages[1].content
    return sameRest && r.messages[0].content === applyEdits(x.messages[0].content, V_SYSTEM_EDITS, 'V') && r.messages[1].content === x.messages[1].content
  }
  const syntheticNames = JSON.stringify({ intent: 'create', names: ticked.map(n => ({ name: n.name, type: n.type, aliases: n.aliases, unnamed: n.unnamed, quote: n.quote, same_as: n.same_as ?? [] })) })
  const seen = []
  let phase = 'names'
  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)) }
  const envelope = content => ({ id: 'replay', object: 'chat.completion', model: runSetup.model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    const path = new URL(req.url, 'http://x').pathname.replace(/^\/v1/, '')
    if (req.method === 'GET' && path === '/models') return send(res, 200, { object: 'list', data: [] })
    if (req.method !== 'POST' || path !== '/chat/completions') return send(res, 404, { error: { message: 'replay: not served' } })
    let body
    try { body = JSON.parse(raw) } catch { return send(res, 400, { error: { message: 'replay: not JSON' } }) }
    const system = body.messages?.[0]?.content ?? '', user = body.messages?.[1]?.content ?? ''
    if (system.startsWith(ENTITY_NAMES_PROMPT) || system.startsWith(ENTITY_NAMES_PROMPT_V1)) {
      // Phase "names": the variant's own names reply (as received); phase "facts": the kept entries, as the person's run offered them.
      const appNamesVar = namesVariants.find(([, b]) => raw === b)?.[0] ?? null
      seen.push({ step: `names:${phase}`, sha256: sha256(raw), same_bytes: !s1 ? raw === request('names') : null, app_variant: appNamesVar, only_lever: lever && phase === 'names' ? onlyLever(request('names'), aNames, 'names') : null })
      if (phase === 'facts') return send(res, 200, envelope(syntheticNames))
      const r = reply('names')
      return r && callOf('names')?.status === 200 ? send(res, 200, r) : send(res, 503, { error: { message: 'replay: the recorded names call failed' } })
    }
    if (system.startsWith(ENTITY_FACTS_PROMPT)) {
      const hit = byEntity.get(user.split('\n')[0])
      const appFactsVar = hit ? (raw === aFacts(hit.n) ? 'A' : raw === vFacts(hit.n) ? 'V' : null) : null
      seen.push({ step: 'facts', entity: hit?.name ?? null, sha256: sha256(raw), same_bytes: !s1 && hit ? raw === request(hit.file) : null, app_variant: appFactsVar, only_lever: lever && !s1 && hit ? onlyLever(request(hit.file), aFacts(hit.n), 'facts') : null })
      if (s1) return split && hit ? send(res, 200, envelope(JSON.stringify(split.per.get(hit.name)))) : send(res, 503, { error: { message: 'replay: no successful recorded S1 answer' } })
      const r = hit && reply(hit.file)
      return r && callOf(hit.file)?.status === 200 ? send(res, 200, r) : send(res, 503, { error: { message: 'replay: no successful recorded reply for this entity' } })
    }
    return send(res, 400, { error: { message: 'replay: not a Create entity request' } })
  })
  await new Promise(r => server.listen(Number(values['replay-port']), 'localhost', r))
  try {
    const app = session(values.app)
    const { docId } = await app.project(target, { medium: setup.medium, language: setup.language })
    // Phase 1: the variant's names, grounded on the target alone.
    const first = await app.ok(`/api/documents/${docId}/entities`, { method: 'POST', body: {} })
    if (first.status !== 'offered') throw new Error(`names step: ${first.status} ${first.error ?? ''}`)
    // Phase 2: the kept names (the person's run's entries) and the variant's facts replies.
    phase = 'facts'
    const second = await app.ok(`/api/documents/${docId}/entities`, { method: 'POST', body: {} })
    const names = second.names.map(n => n.name)
    const missing = ticked.filter(t => !names.some(n => appFold(n) === appFold(t.name)))
    if (missing.length) throw new Error(`The kept names were not offered again: ${missing.map(m => m.name).join(', ')}`)
    const answers = Object.fromEntries(second.names.filter(n => n.question).map(n => [n.name, 'new']))
    const done = await app.ok(`/api/documents/${docId}/entities/extract`, { method: 'POST', body: { run: second.id, names, answers } })
    const pending = await app.ok(`/api/facts?status=pending&entity_run=${second.id}`)
    const byId = new Map((Array.isArray(pending) ? pending : pending.facts ?? []).map(f => [f.id, f]))
    // S1: the other entities the model tagged on a stored fact (matched by entity and folded statement), as links.
    const withLinks = (f, entity) => {
      const l = split?.links.find(x => x.entity === entity && appFold(x.statement) === appFold(f.statement ?? ''))
      return l ? { ...f, links: l.links } : f
    }
    // c206: the app stores a sentence once and links the other entities' pages to it (result `linked`): those entities become the
    // kept fact's `links`, the scorer's linked view, exactly as S0's and S1's are.
    const appLinks = new Map()
    for (const r of done.results) for (const l of r.linked ?? []) appLinks.set(l.id, [...(appLinks.get(l.id) ?? []), r.name])
    const withAppLinks = f => (appLinks.has(f.id) ? { ...f, links: [...new Set([...(f.links ?? []), ...appLinks.get(f.id)])] } : f)
    const unique = list => { const u = [...new Set(list)]; return u.length === 1 ? u[0] : null }
    const namesSeen = seen.filter(s => s.step.startsWith('names:'))
    const factsSeen = seen.filter(s => s.step === 'facts')
    const namesVar = namesSeen.length ? unique(namesSeen.map(s => s.app_variant)) : null
    const factsVar = factsSeen.length ? unique(factsSeen.map(s => s.app_variant)) : null
    const APP_BY_PAIR = { 'A+A': 'A', 'G+A': 'G', 'G2+A': 'G2', 'G3+A': 'G3', 'G4+A': 'G4', 'A+V': 'V', 'G+V': 'GV' }
    const appVariant = namesVar && factsVar ? (APP_BY_PAIR[`${namesVar}+${factsVar}`] ?? null) : null
    const matchesApp = s => appVariant !== null && (s.step.startsWith('names:') ? s.app_variant === namesVar : s.app_variant === factsVar)
    const checkBytes = !s1 && (meta.variant === appVariant || meta.variant === 'A')
    const grounded = {
      variant: meta.variant, source: 'app-replay', app_run: { names: first.id, facts: second.id }, answers,
      names: { offered: first.names.map(nameView), dropped: first.dropped_names },
      entities: done.results.map(r => ({ name: r.name, title: r.entity?.name ?? null, status: r.status, error_code: r.error_code ?? null, same: r.same, merged: r.merged, dropped: r.dropped,
        linked: (r.linked ?? []).map(l => ({ id: l.id, statement: l.statement, from: l.from?.name ?? null })),
        facts: r.facts.map(x => withAppLinks(withLinks(factView(byId.get(x.id), x), r.name))) })),
      requests: seen,
      byte_identity: checkBytes ? { checked: seen.length, identical: seen.filter(s => s.same_bytes).length, all: seen.length > 0 && seen.every(s => s.same_bytes) } : null,
      app_variant: { variant: appVariant, names: namesVar, facts: factsVar, checked: seen.length, identical: seen.filter(matchesApp).length, all: seen.length > 0 && appVariant !== null && seen.every(matchesApp) },
      only_lever: lever && !s1 ? { checked: seen.filter(s => s.only_lever !== null).length, holds: seen.filter(s => s.only_lever).length, all: seen.filter(s => s.only_lever !== null).every(s => s.only_lever) } : null,
      ...(split && { s1: { unfiled: split.unfiled, linked_items: split.links.length } }),
    }
    write(runDir, 'grounded.json', grounded)
    console.log(`grounded ${runDir}: ${grounded.names.offered.length} names offered, ${grounded.entities.reduce((t, e) => t + e.facts.length, 0)} facts stored; app=${appVariant ?? 'unknown'}${grounded.byte_identity ? `; byte identity ${grounded.byte_identity.identical}/${grounded.byte_identity.checked}` : ''}`)
  } finally { server.close() }
}
