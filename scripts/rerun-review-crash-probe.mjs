// Review re-run crash-window probe (c139): node scripts/rerun-review-crash-probe.mjs <port> <fake url>
// Needs `pnpm build` and scripts/meta-fake.mjs running at <fake url>. Starts its own server (meta mode against the fake, a throwaway
// cwd and session secret) on <port>, so it can kill it. A re-run stores a document's candidates in one transaction and then waits
// for the AI critic; the server is killed exactly there (the critic's reply is held by the fake's delay_ms), restarted on the same
// database, and the run resumed. The document's counts were written with its candidates (review_rerun_docs, extractInto onStored),
// so nothing is lost or counted twice: created = the run's candidates in the database, the document is not read again (no second
// extraction request), the critic reads them on resume, and no candidate is pending twice. The contradictions with canon are
// recorded in that same transaction too (attempt 3): a person who accepts the contradicting candidate while the critic still reads
// it gets its conflict at once, and after the restart and Resume the run still reports it (1 conflict, its id, one open conflict).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const [portArg, fake] = process.argv.slice(2)
const port = Number(portArg)
if (!port || !fake) throw new Error('usage: node scripts/rerun-review-crash-probe.mjs <port> <fake url>')
const root = fileURLToPath(new URL('..', import.meta.url))
const base = `http://localhost:${port}`
const dir = mkdtempSync(join(tmpdir(), 'sb-rerun-crash-'))
const secret = randomBytes(24).toString('hex')
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual).slice(0, 120)})`) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

let server = null
async function start() {
  server = spawn(process.execPath, [join(root, '.output/server/index.mjs')], { cwd: dir, stdio: 'ignore', env: {
    ...process.env, PORT: String(port), HOST: 'localhost', NUXT_SESSION_PASSWORD: secret, NUXT_MODEL_MODE: 'meta', NUXT_META_API_KEY: 'fixture',
    NUXT_META_BASE_URL: `${fake}/v1`, NUXT_CRITIC_EFFORT: 'low', NUXT_SIGNUP_OPEN: 'true',
  } })
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return } catch {}
    if (i > 300) throw new Error('server did not start')
    await sleep(100)
  }
}
async function kill() {
  const done = new Promise(r => server.once('exit', r))
  server.kill('SIGKILL')
  await done
  server = null
}
let cookie = ''
async function c(path, { method = 'GET', body, form } = {}) {
  const res = await fetch(base + path, { method, headers: form ? { cookie } : { 'content-type': 'application/json', cookie }, body: form ?? (body && JSON.stringify(body)) })
  const set = res.headers.getSetCookie().map(x => x.split(';')[0]).filter(x => x.includes('='))
  if (set.length) cookie = set.join('; ')
  return { status: res.status, data: await res.json().catch(() => null) }
}
const queue = fixtures => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures }) }).then(r => r.json())
const requests = async () => (await (await fetch(`${fake}/_requests`)).json()).requests
const isExtraction = r => JSON.stringify(r.body ?? '').includes('document_kind')

const L1 = 'Mara is at the harbour at 22:00 on Day 1.'
const L2 = 'Odo rings the harbour bell at noon on Day 1.'
const L3 = 'Mara is at the lighthouse at 22:00 on Day 1.'
const TEXT = `# Arrival\n\n${L1}\n\n${L2}\n\n${L3}\n\nThe wind turned south before anyone noticed.\n`
const cand = (line, subject, object, from) => ({ kind: 'event', subject, predicate: 'located_at', object, statement: line, quote: line, subject_type: 'character', object_type: 'location', confidence: 0.9, ...(from && { time: { from, precision: 'exact' } }) })
const extractReply = (cands, extra = {}) => ({ fixture: 'chat-json-schema', content: JSON.stringify({ document_kind: 'story', candidates: cands }), ...extra })
const peek = (sql, ...a) => { const d = new DatabaseSync(join(dir, '.data/storybible.db'), { readOnly: true }); try { return d.prepare(sql).all(...a) } finally { d.close() } }

try {
  await fetch(`${fake}/_queue`, { method: 'DELETE' })
  await requests()
  await start()
  check('signup', (await c('/api/auth/signup', { method: 'POST', body: { name: 'Kai', email: `kai-${Date.now().toString(36)}@probe.test`, password: 'correct horse' } })).status, 200)
  const studio = (await c('/api/studios', { method: 'POST', body: { name: 'Crash Studio' } })).data
  const project = (await c('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Crash window', studio_id: studio.id } })).data
  // Only to keep this probe's request counts stable: a person keeps story days before the first import, so the AI's calendar
  // suggestion (c145, tested in calendar-suggest-probe) makes no model call here.
  check('story days kept', (await c(`/api/projects/${project.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } })).status, 200)
  // One source; its candidate "Mara at the harbour, D1 22:00" becomes canon.
  await queue([extractReply([cand(L1, 'Mara', 'harbour', 'D1 22:00')]), 'chat-critic-schema'])
  const f = new FormData()
  f.append('files', new Blob([TEXT], { type: 'text/markdown' }), 'arrival.md')
  const up = (await c('/api/documents', { method: 'POST', form: f })).data.results[0]
  check('the source is imported with one candidate', [up.status, up.candidates], ['imported', 1])
  const first = (await c('/api/facts?status=pending')).data[0]
  check('it is accepted into canon', (await c(`/api/facts/${first.id}/review`, { method: 'POST', body: { decision: 'accept' } })).status, 200)
  const openConflicts = async () => (await c('/api/conflicts')).data.filter(x => x.status === 'open')
  check('no conflict yet', (await openConflicts()).length, 0)
  await requests()

  // The re-run: extraction answers at once with the canon fact again (merged), "Mara at the lighthouse, D1 22:00" (contradicts it)
  // and an unrelated one; the critic's reply is held for a minute.
  await queue([extractReply([cand(L1, 'Mara', 'harbour', 'D1 22:00'), cand(L3, 'Mara', 'lighthouse', 'D1 22:00'), cand(L2, 'Odo', 'harbour')]), { fixture: 'chat-critic-schema', delay_ms: 60_000 }])
  const started = await c(`/api/projects/${project.id}/rerun-review`, { method: 'POST', body: {} })
  check('the re-run starts (nothing pending to close)', [started.status, started.data.run?.closed], [200, 0])
  let x
  for (let i = 0; i < 200; i++) {
    x = (await c('/api/extractions')).data.find(r => r.document_id === up.document_id)
    if (x?.status === 'critic') break
    await sleep(100)
  }
  check('the candidates are stored and the critic is reading (the crash window)', x?.status, 'critic')
  const runId = started.data.run.id
  const pend = (await c('/api/facts?status=pending')).data
  const lighthouse = pend.find(p => p.statement === L3)
  const odo = pend.find(p => p.statement === L2)
  check('two new candidates; the canon fact was not made again', [pend.length, !!lighthouse, !!odo], [2, true, true])
  const before = peek(`select stored, created, merged, conflicts, conflict_fact_ids, created_ids, status from review_rerun_docs where run_id = ?`, runId)[0]
  check('the document row already holds its counts and its contradiction (written with the candidates)',
    [before.stored, before.created, before.merged, before.conflicts, JSON.parse(before.conflict_fact_ids), JSON.parse(before.created_ids).length, before.status],
    [1, 2, 1, 1, [lighthouse.id], 2, 'reading'])
  // A person accepts the contradicting candidate while the critic still reads it: the conflict opens at once.
  check('accept the contradicting candidate during the critic', (await c(`/api/facts/${lighthouse.id}/review`, { method: 'POST', body: { decision: 'accept' } })).status, 200)
  let open = await openConflicts()
  check('…its conflict is open at once', open.map(o => [o.rule, [o.left_fact_id, o.right_fact_id].sort()]), [['EXACT_TIME_LOCATION_OVERLAP', [first.id, lighthouse.id].sort()]])
  await kill()
  await fetch(`${fake}/_queue`, { method: 'DELETE' })

  await start()
  let run = (await c(`/api/projects/${project.id}/rerun-review`)).data.run
  check('after the restart: failed INTERRUPTED, resumable, nothing lost', [run.status, run.error_code, run.resumable, run.created, run.merged, run.conflicts, run.conflict_fact_ids],
    ['failed', 'INTERRUPTED', true, 2, 1, 1, [lighthouse.id]])
  await requests()
  await queue(['chat-critic-schema'])
  const resumed = await c(`/api/projects/${project.id}/rerun-review`, { method: 'POST', body: { resume: true } })
  check('resume', [resumed.status, resumed.data.run?.status], [200, 'running'])
  for (let i = 0; i < 300 && run.status !== 'done'; i++) {
    await sleep(100)
    run = (await c(`/api/projects/${project.id}/rerun-review`)).data.run
  }
  check('the run finishes with the same counts: 2 created, 1 merged, 1 conflict, its id', [run.status, run.documents.done, run.created, run.merged, run.conflicts, run.conflict_fact_ids],
    ['done', 1, 2, 1, 1, [lighthouse.id]])
  open = await openConflicts()
  check('one open conflict, no duplicate', open.length, 1)
  const pending = (await c('/api/facts?status=pending')).data
  check('the other candidate is still pending, once; the accepted one is canon', [pending.map(p => p.id), (await c('/api/facts?status=canon')).data.map(p => p.id).sort()], [[odo.id], [first.id, lighthouse.id].sort()])
  const sent = await requests()
  check('the document was not read again; only the critic ran on resume', [sent.filter(isExtraction).length, sent.length >= 1], [0, true])
  check('the stored ids are the run\'s two candidates', JSON.parse(peek(`select created_ids from review_rerun_docs where run_id = ?`, runId)[0].created_ids).sort(), [lighthouse.id, odo.id].sort())
  console.log('\nrerun-review-crash-probe: all checks passed')
} finally {
  if (server) await kill().catch(() => {})
  rmSync(dir, { recursive: true, force: true })
}
