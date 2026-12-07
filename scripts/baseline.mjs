#!/usr/bin/env node
// Manual LIVE tool. All entity generation uses the shared c182 adapter.
import { readFile, mkdir, writeFile, realpath } from 'node:fs/promises'
import { resolve, dirname, join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { entityGenerationAdapter } from './lib/baseline-entity-adapter.mjs'
import { z } from 'zod'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { RULE, score, totals, compare } from './lib/baseline-score.mjs'

const usage = 'node scripts/baseline.mjs <app url> <key.json> --db <isolated server db> [--runs 2] [--out <dir>] [--token env:TOKEN_FOR_RUN_1 --token env:TOKEN_FOR_RUN_2]'
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  runs: { type: 'string', default: '1' }, out: { type: 'string' }, db: { type: 'string' },
  token: { type: 'string', multiple: true }, help: { type: 'boolean' },
} })
if (values.help) { console.log(usage); process.exit(0) }
if (positionals.length !== 2 || !values.db) throw new Error(usage)
const base = new URL(positionals[0])
if (base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error('Use an app origin without credentials, query, fragment or path.')
const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
if (!local && !values.token) throw new Error('Throwaway signup is allowed only on a local server; use --token for a prepared isolated project.')
const runs = Number(values.runs)
if (![1, 2].includes(runs)) throw new Error('--runs must be 1 or 2.')
if (values.token && values.token.length !== runs) throw new Error('Provide a separate fresh-project --token for each run; MCP cannot create projects.')
const keyPath = resolve(positionals[1]), keyBytes = await readFile(keyPath)
const hash = s => createHash('sha256').update(s).digest('hex')
const schema = JSON.parse(await readFile(new URL('../docs/baseline/answer-key.schema.json', import.meta.url), 'utf8'))
const key = z.fromJSONSchema(schema).parse(JSON.parse(keyBytes))
const ids = new Set()
const sources = new Map(), paths = new Set()
for (const doc of key.documents) {
  if (ids.has(doc.id)) throw new Error(`Duplicate document id: ${doc.id}`)
  ids.add(doc.id)
  if ((doc.type === 'works') !== (doc.state !== null)) throw new Error(`${doc.id}: only Works has a state.`)
  const path = await realpath(resolve(dirname(keyPath), doc.filename))
  if (paths.has(path)) throw new Error(`Repeated source: ${doc.id}`)
  paths.add(path)
  const bytes = await readFile(path), source = bytes.toString('utf8')
  if (hash(bytes) !== doc.sha256) throw new Error(`${doc.id}: source hash changed; author a new key before looking at output.`)
  const itemIds = new Set()
  for (const item of [...doc.must_have, ...doc.known_non_facts]) {
    if (itemIds.has(item.id)) throw new Error(`${doc.id}: duplicate item id ${item.id}`)
    itemIds.add(item.id)
    if (item.quote && !source.includes(item.quote)) throw new Error(`${doc.id}/${item.id}: anchor not in source; unsupported missing notes belong in author_decisions.`)
  }
  sources.set(doc.id, { source, path })
}
for (const pair of key.held_back) for (const file of [pair.before, pair.after]) {
  const path = await realpath(resolve(dirname(keyPath), file))
  if (paths.has(path)) throw new Error(`${pair.id}: held-back revision is also a baseline input.`)
}
const dbPath = await realpath(resolve(values.db)) // Refuse missing DBs; never create one.
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
const batchId = `baseline-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`
const out = resolve(values.out ?? join('.orka-evidence', batchId))
await mkdir(out, { recursive: true })
// Unique batch subdirectory protects prior measurements even when --out is reused.
const batchDir = join(out, batchId)
await mkdir(batchDir)
await writeFile(join(batchDir, 'key.json'), keyBytes)
const save = (name, data) => writeFile(join(batchDir, name), JSON.stringify(data, null, 2) + '\n')
let cookie = '', client
async function api(path, { method = 'GET', body, form } = {}) {
  const res = await fetch(new URL(path, base), { method, headers: { cookie, ...(form ? {} : { 'content-type': 'application/json' }) },
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)), signal: AbortSignal.timeout(600_000) })
  const cookies = res.headers.getSetCookie().map(c => c.split(';')[0])
  if (cookies.length) cookie = cookies.join('; ')
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} (see isolated server log)`)
  return res.json()
}
async function mcp(name, args) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 })
  if (result.isError) throw new Error(`MCP ${name} refused (see isolated server log).`)
  const content = result.content?.find(c => c.type === 'text')
  if (!content) throw new Error(`MCP ${name} returned no JSON text.`)
  return JSON.parse(content.text)
}

const adapter = () => entityGenerationAdapter({ api, mcp, client, db, sources })
const percent = n => n === null ? 'n/a' : `${(n * 100).toFixed(1)}%`
function table(run) {
  console.log(`\nRun ${run.id} | ${run.date}`)
  console.log(`model / prompt_version: ${run.pipeline.join(', ')}`)
  console.log('| Document | Proposed | Correct | Incorrect | Unjudged | Precision* | Must-have recall |')
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const d of [...run.documents, { ...run.overall, id: 'OVERALL' }]) console.log(`| ${d.id} | ${d.proposed} | ${d.correct} | ${d.incorrect} | ${d.unjudged} | ${percent(d.precision)} | ${d.found_count}/${d.must_have} (${percent(d.recall)}) |`)
  console.log('* Confirmed precision = correct / ALL proposed; unjudged are unresolved, not silently judged correct or incorrect.')
  for (const d of run.documents) for (const p of d.proposals.filter(p => p.judgment.verdict === 'unjudged'))
    console.log(`UNJUDGED ${d.id} #${p.fact.index}: ${JSON.stringify(p.fact.statement)} | ${p.fact.subject} | ${JSON.stringify(p.fact.quote)}`)
}
const completed = []
try {
  const health = await api('/api/health')
  if (health.model !== 'meta') throw new Error('Baseline requires a live meta-mode server; recorded mode is not a baseline.')
  console.log(`Key ${key.id} sha256 ${hash(keyBytes)} | ${RULE.version}`)
  console.log(RULE.description)
  console.log(`Adapter ${adapter().id}: ${adapter().limitation}`)
  console.log(`Author decisions excluded from recall: ${key.documents.reduce((n, d) => n + d.author_decisions.length, 0)}; held-back pairs: ${key.held_back.length}`)
  const projectIds = new Set()
  for (let index = 0; index < runs; index++) {
    const run = { id: `${batchId}-r${index + 1}`, date: new Date().toISOString(), key_id: key.id, key_sha256: hash(keyBytes),
      adapter: { id: adapter().id, limitation: adapter().limitation }, rule: RULE, documents: [] }
    if (values.token) {
      const arg = values.token[index]
      const token = arg.startsWith('env:') ? process.env[arg.slice(4)] : arg
      if (!token) throw new Error('Token environment variable is empty.')
      client = new Client({ name: 'canontracker-baseline', version: '1.0.0' })
      await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
      run.project_id = (await mcp('ct_project', { action: 'get' })).project.id
    } else {
      cookie = ''
      await api('/api/auth/signup', { method: 'POST', body: { name: 'Baseline runner', email: `baseline-${randomBytes(10).toString('hex')}@baseline.test`, password: randomBytes(24).toString('hex') } })
      const studio = await api('/api/studios', { method: 'POST', body: { name: 'Baseline measurement' } })
      const project = await api('/api/projects', { method: 'POST', body: { name: run.id, studio_id: studio.id, medium: 'game' } })
      run.project_id = project.id
      await api(`/api/projects/${project.id}/language`, { method: 'PUT', body: { language: 'en' } })
      await api(`/api/projects/${project.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } })
    }
    if (!db.prepare('select 1 from projects where id = ?').get(run.project_id)) throw new Error('--db does not belong to the target app/project.')
    if (projectIds.has(run.project_id)) throw new Error('Each run needs a distinct fresh project.')
    projectIds.add(run.project_id)
    for (const table of ['documents', 'facts', 'entities', 'entity_runs', 'model_calls']) {
      if (db.prepare(`select count(*) n from ${table} where project_id = ?`).get(run.project_id).n) throw new Error(`Project must be empty: existing ${table}.`)
    }
    for (const doc of key.documents) {
      const uploaded = await adapter().upload(doc)
      if (uploaded.status !== 'imported' || !uploaded.document_id || uploaded.extraction_error) throw new Error(`${doc.id}: import failed; no score emitted.`)
      for (const [instructionIndex, instruction] of doc.instructions.entries()) {
        const proposal = await adapter().generate(uploaded.document_id, instruction)
        const trace = adapter().trace(proposal, run.project_id)
        if (trace.status !== 'ok') throw new Error(`Run ${proposal.id}: a model call failed; no score emitted.`)
        // Confirm the quote belongs to the passage cited, not just anywhere in the document.
        for (const f of proposal.facts) {
          const p = db.prepare('select text from passages where id = ? and document_id = ? and project_id = ?').get(f.passage_id, uploaded.document_id, run.project_id)
          if (!p || !p.text.includes(f.quote)) throw new Error(`${doc.id}: proposal quote is not verbatim in its cited passage.`)
        }
        const scored = score(proposal.facts, doc, sources.get(doc.id).source)
        run.documents.push({ id: doc.instructions.length > 1 ? `${doc.id}:instruction-${instructionIndex + 1}` : doc.id, source_id: doc.id,
          filename: doc.filename, sha256: doc.sha256, type: doc.type, state: doc.state, instruction,
          document_id: uploaded.document_id, proposal_id: proposal.id, proposal, trace, ...scored, found_count: scored.found.length })
        await save(`run-${index + 1}.partial.json`, run)
      }
    }
    run.pipeline = [...new Set(run.documents.map(d => `${d.trace.model_id} / ${d.trace.prompt_version}`))].sort()
    run.overall = totals(run.documents)
    completed.push(run)
    await save(`run-${index + 1}.json`, run)
    table(run)
    if (client) { await client.close(); client = undefined }
  }
  if (completed.length === 2) {
    if (JSON.stringify(completed[0].documents.map(d => [d.trace.model_id, d.trace.prompt_version])) !== JSON.stringify(completed[1].documents.map(d => [d.trace.model_id, d.trace.prompt_version])))
      throw new Error('Model/prompt changed between runs; comparison refused.')
    const comparison = compare(...completed)
    await save('comparison.json', comparison)
    console.log('\n| Document | Matched-item agreement | Proposal Jaccard |')
    console.log('| --- | ---: | ---: |')
    for (const row of comparison.documents) console.log(`| ${row.id} | ${percent(row.matched_item_agreement)} | ${percent(row.proposal_jaccard)} |`)
    const pp = n => n === null ? 'n/a' : `${(100 * n).toFixed(1)} pp`
    console.log(`Observed overall margin: precision ${pp(comparison.margin.precision)}; must-have recall ${pp(comparison.margin.recall)}.`)
    console.log(`Maximum document margin: precision ${pp(comparison.max_document_margin.precision)}; must-have recall ${pp(comparison.max_document_margin.recall)}.`)
  }
  console.log(`Artifacts: ${batchDir}`)
} catch (error) {
  // Do not serialize request headers, credentials or provider error bodies.
  const message = error instanceof Error ? error.message : 'Baseline failed.'
  await save('failure.json', { batch_id: batchId, date: new Date().toISOString(), error: message, completed_runs: completed.map(r => r.id) })
  console.error(`FAIL: ${message}\nArtifacts: ${batchDir}`)
  process.exitCode = 1
} finally {
  if (client) await client.close()
  db.close()
}
