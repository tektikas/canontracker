// Manual tool (not a gate): the purge of rejected candidates (scripts/ops/purge-rejected-candidates.mjs) on a real server, in mock
// mode, on a throwaway account. Never point it at real data.
//
//   node scripts/ops/purge-rejected-repro.mjs prepare <url> <snapshot.json> [sample set, default ashbell-pass]
//     Signs up an owner, loads the sample, accepts verified candidates, scans for conflicts, proposes a change, rejects one candidate
//     by hand, then runs a review re-run as the owner and waits for it: the re-run closes every pending candidate and extraction
//     makes them again, fresh (the shape the purge was written for). Prints the project id and the --expect count; writes the
//     account and the pending candidates as the API lists them (ids, statements, evidence) to <snapshot.json>.
//   node scripts/ops/purge-rejected-candidates.mjs --db <server cwd>/.data/storybible.db --project <id> --expect <n>
//   node scripts/ops/purge-rejected-candidates.mjs … --expect <n> --expect-sha256 <hex> --apply --actor <owner usr_…> --reason "<…>"
//   node scripts/ops/purge-rejected-repro.mjs verify <url> <snapshot.json>
//     Logs in again and checks the app: pending candidates identical to the snapshot, no rejected ones, /api/facts lists, Review
//     and Audit pages render, /api/audit has candidates.purged and the older events, the re-run status, stats, conflicts, changes
//     and the audit export answer (Agent activity is site-admin only, so this throwaway owner is not checked there).
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { candidateFingerprint } from '../../shared/utils/review.ts'
import { notTheSame } from '../lib/not-the-same.mjs'

const [mode, base, out, set = 'ashbell-pass'] = process.argv.slice(2)
if (!['prepare', 'verify'].includes(mode) || !base || !out) {
  console.log('usage: node scripts/ops/purge-rejected-repro.mjs prepare|verify <url> <snapshot.json> [set]')
  process.exit(2)
}
const PASSWORD = 'correct horse battery staple'
const ok = (label, cond, info) => { assert.ok(cond, `${label}${info === undefined ? '' : ` (${JSON.stringify(info).slice(0, 400)})`}`); console.log(`ok  ${label}`) }

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
// What must not move, as the API shows it: id, statement, status and every evidence row.
const shape = facts => facts.map(f => ({ id: f.id, statement: f.statement, status: f.status, subject: f.subject, predicate: f.predicate, object: f.object,
  evidence: f.evidence.map(e => ({ id: e.id, document_id: e.document_id, passage_id: e.passage_id, quote: e.quote, verified: e.verified })) }))

if (mode === 'prepare') {
  const run = Date.now().toString(36)
  const email = `purge-repro-${run}@probe.test`
  const c = client()
  ok('owner signs up', (await c('/api/auth/signup', { method: 'POST', body: { name: 'Purge Owner', email, password: PASSWORD } })).status === 200)
  const studio = (await c('/api/studios', { method: 'POST', body: { name: `Purge Studio ${run}` } })).data
  const project = (await c('/api/projects', { method: 'POST', body: { name: `Purge repro ${run}`, studio_id: studio.id } })).data
  const pid = project.id ?? project.project?.id ?? (await c('/api/me')).data.current.project.id
  ok(`sample ${set} loads`, (await c('/api/demo/load', { method: 'POST', body: { set } })).status === 200)
  ok('working in the new project', (await c('/api/me')).data.current.project.id === pid)

  const pending0 = (await c('/api/facts?status=pending')).data
  const verified = pending0.filter(f => f.evidence.some(e => e.verified))
  const toAccept = verified.slice(0, Math.min(12, Math.floor(verified.length / 3)))
  await notTheSame((path, body) => c(path, { method: 'POST', body }), toAccept)
  const accepted = (await c('/api/facts/accept-verified', { method: 'POST', body: { items: toAccept.map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) })) } })).data
  ok(`${toAccept.length} verified candidates accepted`, (accepted.accepted?.length ?? 0) === toAccept.length, accepted)
  ok('conflict scan', (await c('/api/conflicts/scan', { method: 'POST', body: {} })).status === 200)
  const canon = (await c('/api/facts?status=canon')).data
  const change = await c('/api/changes', { method: 'POST', body: { target_fact_id: canon[0].id, proposed_statement: `${canon[0].statement} (revised)`, rationale: 'Repro: a proposal on canon' } })
  ok('a change proposed on canon', change.status === 200, change.data)
  const left = (await c('/api/facts?status=pending')).data.filter(f => !toAccept.some(a => a.id === f.id))
  const rejected = left.at(-1)
  ok('a person rejects one candidate', (await c(`/api/facts/${rejected.id}/review`, { method: 'POST', body: { decision: 'reject', rationale: 'Repro: an ordinary rejection' } })).data.status === 'rejected')

  const start = await c(`/api/projects/${pid}/rerun-review`, { method: 'POST', body: {} })
  ok('the owner starts a review re-run', start.status === 200, start.data)
  let runView
  for (let i = 0; i < 900; i++) {
    runView = (await c(`/api/projects/${pid}/rerun-review`)).data.run
    if (runView && runView.status !== 'running') break
    await delay(500)
  }
  ok('the re-run finished', runView?.status === 'done', runView)
  const pending = (await c('/api/facts?status=pending')).data
  const rej = (await c('/api/facts?status=rejected')).data
  const closed = rej.filter(f => f.rerun_closed === runView.id).length
  writeFileSync(out, JSON.stringify({ email, project_id: pid, run_id: runView.id, rejected: rej.length, pending: shape(pending) }, null, 1))
  console.log(`project ${pid}: ${rej.length} rejected (${closed} closed by re-run ${runView.id}, ${rej.length - closed} other), ${pending.length} pending, ${(await c('/api/facts?status=canon')).data.length} canon; re-run created ${runView.created}, merged ${runView.merged}, conflicts ${runView.conflicts}`)
  const owner = (await c('/api/me')).data.user.id
  console.log(`next: node scripts/ops/purge-rejected-candidates.mjs --db <server cwd>/.data/storybible.db --project ${pid} --expect ${rej.length}`)
  console.log(`then: … --expect ${rej.length} --expect-sha256 <fact_ids_sha256 it prints> --apply --actor ${owner} --reason "<who asked, who ran it, why>"`)
} else {
  const snap = JSON.parse(readFileSync(out, 'utf8'))
  const c = client()
  ok('owner logs in', (await c('/api/auth/login', { method: 'POST', body: { email: snap.email, password: PASSWORD } })).status === 200)
  ok('the repro project is current', (await c('/api/me')).data.current.project.id === snap.project_id)
  const all = await c('/api/facts')
  ok('/api/facts lists', all.status === 200 && Array.isArray(all.data), all.status)
  const pending = (await c('/api/facts?status=pending')).data
  assert.deepEqual(shape(pending), snap.pending, 'pending candidates identical to the snapshot')
  ok(`${pending.length} pending candidates identical to the snapshot (ids, statements, evidence)`, true)
  ok('no rejected candidate left', (await c('/api/facts?status=rejected')).data.length === 0)
  const stats = await c('/api/stats')
  ok('/api/stats: rejected 0', stats.status === 200 && stats.data.rejected === 0, stats.data)
  const audit = await c('/api/audit')
  ok('/api/audit answers', audit.status === 200 && Array.isArray(audit.data), audit.status)
  const purge = audit.data.filter(e => e.event_type === 'candidates.purged')
  ok('one candidates.purged event', purge.length === 1 && purge[0].detail.count === snap.rejected && purge[0].detail.rerun_id === snap.run_id && /^[0-9a-f]{64}$/.test(purge[0].detail.fact_ids_sha256), purge)
  ok(`the audit trail names its actor (${purge[0].actor_name})`, purge[0].actor_name && purge[0].actor_name !== 'Unknown user', purge[0])
  ok('it carries no statement', !('statement' in purge[0].detail) && Object.keys(purge[0].detail).sort().join() === 'count,fact_ids_sha256,reason,rerun_id', purge[0].detail)
  const closedEvents = audit.data.filter(e => e.event_type === 'candidate.rerun_closed')
  ok(`older events stay (${closedEvents.length} candidate.rerun_closed, ${audit.data.filter(e => e.event_type === 'candidate.rejected').length} candidate.rejected)`, closedEvents.length > 0)
  for (const path of ['/review', '/audit', '/canon', '/conflicts', '/changes', '/library']) {
    const page = await c(path)
    ok(`${path} renders (200)`, page.status === 200 && typeof page.data === 'string' && !/"statusCode":5\d\d/.test(page.data), page.status)
  }
  const rerun = await c(`/api/projects/${snap.project_id}/rerun-review`)
  ok('GET rerun-review answers, the run as it was', rerun.status === 200 && rerun.data.run?.id === snap.run_id && rerun.data.run.status === 'done', rerun.data.run)
  for (const path of ['/api/conflicts', '/api/changes', '/api/audit/export', '/api/tasks', '/api/entities'])
    ok(`${path} answers 200`, (await c(path)).status === 200)
  console.log('verify: all checks passed')
}
