// One-off operator tool: run extraction again on every latest canon-source document of a project, over that project's MCP
// with a member's agent token (ct_list_documents role canon, then ct_document extract, at most 3 at a time, then waits for each
// run to end through ct_document status). Each run adds only candidates the project doesn't already have in any status (exact
// identity, server/utils/importer.ts candidateIdentity); it never closes or rejects anything. Prints document ids, statuses and
// counts only (never a title, file name, statement or quote: customer text), and never the token.
//
//   CT_TOKEN=<sb_… token, read inline> node scripts/ops/reextract-project.mjs --url https://canontracker.com [--parallel 3] [--dry-run]
//
// --dry-run lists what it would extract and stops. Exit 0 every run done, 1 any run failed or was refused, 2 usage.
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({ options: { url: { type: 'string' }, parallel: { type: 'string', default: '3' }, 'dry-run': { type: 'boolean', default: false } } })
const token = process.env.CT_TOKEN
if (!args.url || !token) { console.error('usage: CT_TOKEN=<token> node scripts/ops/reextract-project.mjs --url <site> [--parallel 3] [--dry-run]'); process.exit(2) }
const endpoint = new URL('/mcp', args.url).href
const parallel = Math.max(1, Math.min(3, Number(args.parallel) || 3))
let rpcId = 0

async function rpc(method, params, version) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream', ...(version ? { 'MCP-Protocol-Version': version } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`)
  const body = text.startsWith('{') ? JSON.parse(text) : JSON.parse(text.split('\n').find(l => l.startsWith('data:')).slice(5))
  if (body.error) throw new Error(`${method}: ${body.error.code} ${body.error.message}`)
  return body.result
}

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'reextract-project', version: '1' } })
const version = init.protocolVersion
async function tool(name, a) {
  const r = await rpc('tools/call', { name, arguments: a }, version)
  const text = r.content?.find(c => c.type === 'text')?.text ?? '{}'
  let data; try { data = JSON.parse(text) } catch { data = { message: text } }
  if (r.isError) { const e = new Error(`${name}: ${data.code ?? data.error ?? 'error'}`); e.data = data; throw e }
  return data
}

const docs = []
let cursor
do {
  const page = await tool('ct_list_documents', { role: 'canon', limit: 100, ...(cursor ? { cursor } : {}) })
  docs.push(...(page.documents ?? []))
  cursor = page.next_cursor ?? page.cursor ?? undefined
} while (cursor)
console.log(`canon-source documents (latest versions): ${docs.length}`)
for (const d of docs) console.log(`  ${d.id} v${d.version}`)
if (args['dry-run']) process.exit(0)

const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
async function one(d) {
  try {
    const started = await tool('ct_document', { action: 'extract', document: d.id })
    let s = started.extraction ?? started
    const t0 = Date.now()
    while (!['done', 'failed'].includes(s.status) && Date.now() - t0 < 15 * 60_000) {
      await sleep(5000)
      s = await tool('ct_document', { action: 'status', document: d.id })
    }
    const created = s.created ?? null
    results.push({ id: d.id, version: d.version, status: s.status ?? 'unknown', created })
    console.log(`${d.id} v${d.version}: ${s.status}${created != null ? `, ${created} new candidates, ${s.skipped ?? 0} already in the project` : ''}${s.status === 'failed' && s.error_code ? ` (${s.error_code})` : ''}`)
  } catch (e) {
    results.push({ id: d.id, version: d.version, status: 'refused', created: null })
    console.log(`${d.id} v${d.version}: refused ${e.message}`)
  }
}
const queue = [...docs]
await Promise.all(Array.from({ length: parallel }, async () => { while (queue.length) await one(queue.shift()) }))
const done = results.filter(r => r.status === 'done')
console.log(`done ${done.length} / ${results.length}; new candidates ${done.reduce((n, r) => n + (Number(r.created) || 0), 0)}; failed or refused ${results.length - done.length}`)
process.exit(results.length === done.length ? 0 : 1)
