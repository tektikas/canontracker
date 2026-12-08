// Entity generation against a live AI (manual tool, not a gate; c182). On a throwaway account and project of a running server in
// live mode, it uploads one text file (as reference, so the upload makes no extraction call) and records every step's raw answer:
//   1. names step, box empty → names.json (the tick-list, matches, questions, dropped names);
//   2. extraction of every offered name → extract.json (a question is answered with its first page option, else "new", unless
//      ANSWER=new: every question "new");
//   3. the same document again (names, then every name) → again-names.json, again-extract.json, and it fails when the second pass
//      made any new candidate or page (zero duplicates);
//   4. each instruction given after the file → scoped-<n>.json (names step + its extraction when no question waits; a question is
//      answered as in 2 and extracted → scoped-<n>-extract.json).
// Raw output goes to OUT (default .orka-evidence/c182/raw/live-<time>). It prints a short summary per step.
//   NUXT_MODEL_MODE=live NUXT_META_BASE_URL=<openai-compatible base> NUXT_META_API_KEY=<key> NUXT_MODEL_ID=<model> node .output/server/index.mjs
//   node scripts/entity-generation-live.mjs http://localhost:4382 <file.md> ["Create Thomas's entity from this document" …]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const [base0, file, ...instructions] = process.argv.slice(2)
if (!base0 || !file) throw new Error('Usage: node scripts/entity-generation-live.mjs <url> <file> [<instruction> …]')
const base = base0.replace(/\/$/, '')
const out = process.env.OUT ?? join('.orka-evidence', 'c182', 'raw', `live-${new Date().toISOString().replace(/[:.]/g, '-')}`)
mkdirSync(out, { recursive: true })
const save = (name, data) => writeFileSync(join(out, `${name}.json`), JSON.stringify(data, null, 2))
const jar = { cookie: '' }
async function call(path, { method = 'GET', body, form } = {}) {
  const res = await fetch(base + path, { method, headers: { ...(form ? {} : { 'content-type': 'application/json' }), cookie: jar.cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
  if (set.length) jar.cookie = set.join('; ')
  const text = await res.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data).slice(0, 500)}`)
  return data
}
const run = Date.now().toString(36)
await call('/api/auth/signup', { method: 'POST', body: { name: 'Live Run', email: `live-${run}@entity-generation-live.test`, password: 'correct horse battery staple' } })
const studio = await call('/api/studios', { method: 'POST', body: { name: 'Live studio' } })
const project = await call('/api/projects', { method: 'POST', body: { name: `Entity live ${run}`, studio_id: studio.id, medium: 'prose' } })
const cur = (await call(`/api/projects/${project.id}`)).project
await call(`/api/projects/${project.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' }, calendar_version: cur.calendar_version } })
const form = new FormData()
form.append('files', new Blob([readFileSync(file, 'utf8')], { type: 'text/markdown' }), basename(file))
form.append('keep_whole', '1')
form.append('role', 'reference')
const doc = (await call('/api/documents', { method: 'POST', form })).results[0]
const answerOf = n => (process.env.ANSWER === 'new' && n.question.options.some(o => o.value === 'new') ? 'new' : (n.question.options.find(o => o.kind === 'entity') ?? n.question.options.find(o => o.value === 'new') ?? n.question.options[0]).value)
const answers = names => Object.fromEntries(names.filter(n => n.question).map(n => [n.name, answerOf(n)]))
const summary = (label, r) => console.log(`${label}: ${r.status} mode=${r.mode} names=${r.names.length} [${r.names.map(n => `${n.title}${n.match ? ` → ${n.match.name}` : ''}${n.question ? ` (? ${n.question.text})` : ''}`).join('; ')}] dropped=${r.dropped_names.length} entities=${r.results.length} made=${r.results.reduce((s, x) => s + x.created_ids.length, 0)} same=${r.results.reduce((s, x) => s + x.same, 0)} ${r.results.map(x => `${x.entity?.name}:${x.created_ids.length}${x.error ? ` ERROR ${x.error}` : ''} dropped=${JSON.stringify(x.dropped)}`).join(' | ')}`)
const t = () => Date.now()
const timed = async (label, fn) => { const s = t(); const r = await fn(); console.log(`${label} took ${Math.round((t() - s) / 1000)} s`); return r }
const pagesCount = async () => (await call('/api/entities')).length
const pendingFacts = async () => call('/api/facts?status=pending')
const pendingCount = async () => (await pendingFacts()).length

const names = await timed('names', () => call(`/api/documents/${doc.document_id}/entities`, { method: 'POST', body: {} }))
save('names', names)
summary('names', names)
if (names.names.length) {
  const ex = await timed('extract', () => call(`/api/documents/${doc.document_id}/entities/extract`, { method: 'POST', body: { run: names.id, names: names.names.map(n => n.name), answers: answers(names.names) } }))
  save('extract', ex)
  summary('extract', ex)
}
const before = { pages: await pagesCount(), pending: await pendingCount() }
const beforeIds = new Set((await pendingFacts()).map(x => x.id))
const again = await timed('again names', () => call(`/api/documents/${doc.document_id}/entities`, { method: 'POST', body: {} }))
save('again-names', again)
summary('again names', again)
if (again.names.length) {
  const ex2 = await timed('again extract', () => call(`/api/documents/${doc.document_id}/entities/extract`, { method: 'POST', body: { run: again.id, names: again.names.map(n => n.name), answers: answers(again.names) } }))
  save('again-extract', ex2)
  summary('again extract', ex2)
}
const after = { pages: await pagesCount(), pending: await pendingCount() }
console.log(`second pass: pages ${before.pages} → ${after.pages}, pending ${before.pending} → ${after.pending}`)
// Each candidate the second pass made, with its quote, so a person can judge it: a repeat, or a fact the first reading missed.
const added = (await pendingFacts()).filter(x => !beforeIds.has(x.id)).map(x => ({ id: x.id, statement: x.statement, quote: x.evidence?.[0]?.quote ?? null }))
for (const x of added) console.log(`  added: ${x.statement} | quote: ${x.quote}`)
for (const [i, instruction] of instructions.entries()) {
  const r = await timed(`scoped ${i + 1}`, () => call(`/api/documents/${doc.document_id}/entities`, { method: 'POST', body: { instruction } }))
  save(`scoped-${i + 1}`, r)
  summary(`scoped ${i + 1} "${instruction}"`, r)
  if (r.status === 'offered' && r.names.length) {
    const ex = await timed(`scoped ${i + 1} extract`, () => call(`/api/documents/${doc.document_id}/entities/extract`, { method: 'POST', body: { run: r.id, names: r.names.map(n => n.name), answers: answers(r.names) } }))
    save(`scoped-${i + 1}-extract`, ex)
    summary(`scoped ${i + 1} extract`, ex)
  }
}
save('summary', { project: project.id, document: doc.document_id, second_pass: { before, after, added } })
console.log(`raw output: ${out}`)
if (after.pages !== before.pages || after.pending !== before.pending) { console.error('FAIL: the second pass added pages or candidates'); process.exit(1) }
