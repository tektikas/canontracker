// Review re-run probe against a running server (mock mode): node scripts/rerun-review-probe.mjs <baseUrl>
// Env: NUXT_ADMIN_TOKENS with a `probe=<token>` entry, the same value the server was started with (check-all sets a throwaway one).
// Optional test seam (set on both the server and this probe; check-all sets it): CANONTRACKER_PROBE_RERUN_HOLD=<filepath>
// (+ CANONTRACKER_PROBE=1 on a production build) holds drive() while the file exists so the 409 RERUN_RUNNING checks never race a
// ~110 ms recorded-mode re-run.
// The server must allow a Free studio to invite (site setting plan.free.seats raised, as check-all does).
// Card c139: a studio owner (web) or the operator's admin token (ops REST + ops MCP) re-runs a project's review. On Broken Tide's
// recorded extraction: load → accept three candidates (two of them one side of the planted C1 and C2 conflicts) and reject one →
// re-run: every pending candidate is closed with "Closed by a review re-run started by <name> on <date>" (reopenable), canon and a
// person's rejection are untouched, the latest version of every source is read again in the background, candidates equal to canon
// are not shown again (merged), the other side of C1/C2 is counted under conflicts with canon, counts add up; a second start while
// one runs is 409; editors and viewers are refused; the project /mcp has no such tool; the ops tools work with an admin token.
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { candidateFingerprint } from '../shared/utils/review.ts'

const base = process.argv[2] ?? 'http://localhost:3000'
const run = Date.now().toString(36)
const opsToken = (process.env.NUXT_ADMIN_TOKENS ?? '').split(/[,\n]/).map(s => s.trim()).find(s => s.startsWith('probe='))?.slice(6)
assert.ok(opsToken && opsToken.length >= 32, 'NUXT_ADMIN_TOKENS must carry a probe=<token of 32+ characters> entry (the server\'s own)')
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual).slice(0, 100)})`) }
const ok = (label, cond, info) => { assert.ok(cond, `${label}${info === undefined ? '' : ` (${JSON.stringify(info).slice(0, 300)})`}`); console.log(`ok  ${label}`) }

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, { method, headers: form ? { cookie } : { 'content-type': 'application/json', cookie }, body: form ?? (body && JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
async function account(name) {
  const c = client()
  assert.equal((await c('/api/auth/signup', { method: 'POST', body: { name, email: `${name.toLowerCase()}-${run}@probe.test`, password: 'correct horse' } })).status, 200, `signup ${name}`)
  return c
}
let ipN = 0
const ops = (path, { method = 'GET', body, token = opsToken } = {}) => fetch(base + path, {
  method, body: body && JSON.stringify(body),
  headers: { 'x-forwarded-for': `10.77.${Math.floor(++ipN / 250)}.${ipN % 250}`, ...(token && { authorization: `Bearer ${token}` }), ...(body && { 'content-type': 'application/json' }) },
}).then(async r => ({ status: r.status, data: await r.json().catch(() => null) }))
const clients = []
async function mcpAt(path, secret, headers = {}) {
  const c = new Client({ name: 'rerun-review-probe', version: '1.0.0' })
  clients.push(c)
  await c.connect(new StreamableHTTPClientTransport(new URL(base + path), { requestInit: { headers: { authorization: `Bearer ${secret}`, ...headers } } }))
  return c
}
const norm = s => s.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?\s]+$/, '').trim()

try {
  // ---------- Owner, editor, viewer; Broken Tide's recorded sample ----------
  const ada = await account('Ada')
  const studio = (await ada('/api/studios', { method: 'POST', body: { name: `Ada Studio ${run}` } })).data
  const projectName = `Broken Tide ${run}`
  const project = (await ada('/api/projects', { method: 'POST', body: { auto_extract: true, name: projectName, studio_id: studio.id } })).data
  const pid = project.id ?? project.project?.id ?? (await ada('/api/me')).data.current.project.id
  check('sample loads', (await ada('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } })).status, 200)
  const me = (await ada('/api/me')).data
  check('the probe works in its own project', me.current.project.id, pid)
  const invite = async (name, role) => {
    const link = (await ada('/api/team/invites', { method: 'POST', body: { role, days: 1 } })).data
    ok(`${role} invite`, link.token, link)
    const c = await account(name)
    check(`${role} joins`, (await c(`/api/invites/${link.token}/accept`, { method: 'POST' })).status, 200)
    await c(`/api/projects/${pid}/switch`, { method: 'POST' })
    return c
  }
  const eve = await invite('Eve', 'editor')
  const vic = await invite('Vic', 'viewer')

  // ---------- Decisions before the re-run ----------
  const pending0 = (await ada('/api/facts?status=pending')).data
  const find = s => pending0.find(f => norm(f.statement) === norm(s))
  const gallery = find('Arin stays in the Lighthouse gallery from 21:30 to 22:30 on Day 1.')
  const engaged = find('Mara and Arin were engaged until Arin broke it off at 19:00 on Day 1.')
  const crossing = find('Arin is crossing the causeway at 22:00 on Day 1.')
  const fiance = pending0.find(f => /fianc/i.test(f.statement) && /Day 3/.test(f.statement))
  ok('the C1 and C2 candidates are pending after the load', gallery && engaged && crossing && fiance, pending0.map(f => f.statement))
  const third = pending0.find(f => f.evidence.some(e => e.verified) && ![gallery, engaged, crossing, fiance].includes(f) && !/sister/i.test(f.statement))
  const accept = [gallery, engaged, third]
  const accepted = (await ada('/api/facts/accept-verified', { method: 'POST', body: { items: accept.map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) })) } })).data
  check('three candidates accepted', accepted.accepted?.length ?? accepted.ids?.length ?? accepted.count, 3)
  const sister = pending0.find(f => /\bsisters?\b/i.test(f.statement))
  check('a person rejects the figurative “sister” candidate', (await ada(`/api/facts/${sister.id}/review`, { method: 'POST', body: { decision: 'reject', rationale: 'Figurative, not a literal relationship' } })).data.status, 'rejected')
  const canonBefore = (await ada('/api/facts?status=canon')).data
  check('canon before the re-run', canonBefore.length, 3)
  const pendingBefore = (await ada('/api/facts?status=pending')).data
  const rejectedBefore = (await ada('/api/facts?status=rejected')).data

  // ---------- Estimate, and who may run it ----------
  const st = await ada(`/api/projects/${pid}/rerun-review`)
  check('owner reads the estimate', st.status, 200)
  check('estimate: 13 sources, the open candidates, canon', [st.data.estimate.documents, st.data.estimate.pending, st.data.estimate.canon, st.data.estimate.not_recorded], [13, pendingBefore.length, 3, 0])
  ok('estimate counts words', st.data.estimate.words > 300, st.data.estimate)
  check('no run yet', st.data.run, null)
  check('editor: status 403', (await eve(`/api/projects/${pid}/rerun-review`)).status, 403)
  check('editor: start 403', (await eve(`/api/projects/${pid}/rerun-review`, { method: 'POST', body: {} })).status, 403)
  check('viewer: start 403', (await vic(`/api/projects/${pid}/rerun-review`, { method: 'POST', body: {} })).status, 403)
  const stranger = await account('Sam')
  check('someone outside the studio: 404', (await stranger(`/api/projects/${pid}/rerun-review`, { method: 'POST', body: {} })).status, 404)
  check('signed out: 401', (await client()(`/api/projects/${pid}/rerun-review`, { method: 'POST', body: {} })).status, 401)
  check('nothing was closed by the refusals', (await ada('/api/facts?status=pending')).data.length, pendingBefore.length)

  // ---------- The project /mcp has no such tool, at any level ----------
  const token = (await ada('/api/agent-tokens', { method: 'POST', body: { name: 'Rerun agent', level: 'full' } })).data
  ok('a full project token', token.secret ?? token.token, token)
  const agent = await mcpAt('/mcp', token.secret ?? token.token)
  const tools = (await agent.listTools()).tools.map(t => t.name)
  ok('project /mcp lists tools', tools.length > 30, tools.length)
  check('project /mcp: no re-run tool', tools.filter(n => /rerun|re_run/i.test(n)), [])
  const unknown = await agent.callTool({ name: 'rerun_review', arguments: { project_id: pid } }).catch(e => ({ isError: true, error: e.message }))
  check('project /mcp: rerun_review is not a tool there', !!unknown.isError, true)
  check('a project token on the ops API: 403', (await ops('/api/ops/rerun-review', { method: 'POST', body: { project_id: pid }, token: token.secret ?? token.token })).status, 403)
  check('…and still nothing closed', (await ada('/api/facts?status=pending')).data.length, pendingBefore.length)

  // ---------- Owner starts it ----------
  // Hold the recorded-mode run via the probe seam (when set) until all 409 RERUN_RUNNING checks complete, so a ~110 ms mock
  // re-run can never finish before the concurrent / second / ops start requests arrive.
  const holdFile = process.env.CANONTRACKER_PROBE_RERUN_HOLD
  if (holdFile) writeFileSync(holdFile, 'hold')
  try {
    // Two starts at once (a double click, two tabs): the one-run check is inside the transaction that inserts the run, so exactly one starts.
    const both = await Promise.all([0, 1].map(() => ada(`/api/projects/${pid}/rerun-review`, { method: 'POST', body: {} })))
    check('two starts at once: one 200, one 409 RERUN_RUNNING', both.map(r => [r.status, r.data?.data?.code ?? null]).sort(), [[200, null], [409, 'RERUN_RUNNING']])
    const started = both.find(r => r.status === 200)
    check('owner starts a re-run', started.status, 200)
    check('it answers at once, running, with every open candidate closed', [started.data.run.status, started.data.run.closed, started.data.run.documents.total], ['running', pendingBefore.length, 13])
    const again = await ada(`/api/projects/${pid}/rerun-review`, { method: 'POST', body: {} })
    check('a second start while it runs: 409 RERUN_RUNNING', [again.status, again.data?.statusMessage ?? again.data?.data?.code], [409, 'RERUN_RUNNING'])
    const opsAgain = await ops('/api/ops/rerun-review', { method: 'POST', body: { project_id: pid } })
    check('…and from the ops API: 409 RERUN_RUNNING', [opsAgain.status, opsAgain.data?.data?.code], [409, 'RERUN_RUNNING'])
  } finally {
    if (holdFile) rmSync(holdFile, { force: true })
  }
  let done
  for (let i = 0; i < 300; i++) {
    done = (await ada(`/api/projects/${pid}/rerun-review`)).data.run
    if (done.status !== 'running') break
    await delay(200)
  }
  check('the run finishes', done.status, 'done')
  check('every source read, none failed', [done.documents.done, done.documents.failed, done.documents.waiting, done.documents.reading], [13, 0, 0, 0])

  // ---------- What it did ----------
  const today = new Date().toISOString().slice(0, 10)
  const rejected = (await ada('/api/facts?status=rejected')).data
  const byId = new Map(rejected.map(f => [f.id, f]))
  const reason = `Closed by a review re-run started by Ada on ${today}`
  check('every old pending candidate is closed with the reason', pendingBefore.map(f => byId.get(f.id)?.rationale), pendingBefore.map(() => reason))
  check('closed by the person who started it', [...new Set(pendingBefore.map(f => byId.get(f.id)?.decided_by_name))], ['Ada'])
  check('a person’s earlier rejection stands as it was', rejectedBefore.map(f => [f.id, byId.get(f.id)?.rationale]), rejectedBefore.map(f => [f.id, f.rationale]))
  const canonAfter = (await ada('/api/facts?status=canon')).data
  check('canon untouched', canonAfter.map(f => [f.id, f.statement, f.version]), canonBefore.map(f => [f.id, f.statement, f.version]))
  const pendingAfter = (await ada('/api/facts?status=pending')).data
  check('no old pending candidate is pending any more', pendingAfter.filter(f => pendingBefore.some(o => o.id === f.id)).length, 0)
  const canonStatements = new Set(canonAfter.map(f => norm(f.statement)))
  check('no new candidate repeats canon', pendingAfter.filter(f => canonStatements.has(norm(f.statement))).map(f => f.statement), [])
  check('counts: created = the new pending candidates', done.created, pendingAfter.length)
  check('counts: the three canon facts were found again and merged', done.merged, 3)
  check('closed candidates were made fresh (closing is no decision on their merits)', done.created, done.closed)
  check('the person-rejected “sister” is not made again', pendingAfter.filter(f => norm(f.statement) === norm(sister.statement)).length, 0)
  const clash = pendingAfter.filter(f => done.conflict_fact_ids.includes(f.id)).map(f => norm(f.statement))
  ok('conflicts with canon: the other side of C1 and C2', clash.includes(norm(crossing.statement)) && clash.includes(norm(fiance.statement)), clash)
  check('conflicts count = the clashing candidates', done.conflicts, done.conflict_fact_ids.length)
  const blocked = list => list.filter(f => !f.evidence.some(e => e.verified)).length
  check('the hallucinated quote is blocked again, the rest verified', [blocked(pendingAfter), blocked(pendingAfter) > 0], [blocked(pendingBefore), true])
  const audit = (await ada('/api/audit')).data
  check('audited: one candidate.rerun_closed per closed candidate', audit.filter(e => e.event_type === 'candidate.rerun_closed').length, done.closed)
  ok('audited: review.rerun_started and review.rerun_finished', audit.some(e => e.event_type === 'review.rerun_started' && e.detail.closed === done.closed) && audit.some(e => e.event_type === 'review.rerun_finished' && e.detail.created === done.created))
  check('the Library shows each source as re-extracted', audit.filter(e => e.event_type === 'document.reextracted' && e.detail.rerun_id === done.id).length, 13)

  // ---------- Reopen a closed candidate (a person, editor+) ----------
  // The re-run made it fresh, so reopening it now would make a duplicate (c168r): refused, naming the fresh one. Once a person
  // rejects the fresh one, the closed candidate reopens.
  const reopenOne = pendingBefore[0]
  const twin = pendingAfter.find(f => norm(f.statement) === norm(reopenOne.statement))
  const dup = await eve(`/api/facts/${reopenOne.id}/reopen`, { method: 'POST', body: {} })
  check('reopening a closed candidate whose fresh twin is pending is 409 ALREADY_IN_REVIEW', [dup.status, dup.data.data?.code, dup.data.data?.existing_id], [409, 'ALREADY_IN_REVIEW', twin?.id])
  check('the fresh twin rejected by a person', (await eve(`/api/facts/${twin.id}/review`, { method: 'POST', body: { decision: 'reject', rationale: 'Probe: keep the earlier one.' } })).status, 200)
  check('an editor reopens a closed candidate', (await eve(`/api/facts/${reopenOne.id}/reopen`, { method: 'POST', body: {} })).data.status, 'pending')
  check('a viewer cannot', (await vic(`/api/facts/${pendingBefore[1].id}/reopen`, { method: 'POST', body: {} })).status, 403)

  // ---------- The operator's admin token: ops REST + ops MCP ----------
  check('ops status without a token: 401', (await ops('/api/ops/rerun-review?project_id=' + pid, { token: null })).status, 401)
  const opsStatus = await ops(`/api/ops/rerun-review?project_name=${encodeURIComponent(projectName)}`)
  check('ops status by project name', [opsStatus.status, opsStatus.data?.project_id, opsStatus.data?.run?.id], [200, pid, done.id])
  check('ops: nothing to resume after a finished run', (await ops('/api/ops/rerun-review', { method: 'POST', body: { project_id: pid, resume: true } })).data?.data?.code, 'NOTHING_TO_RESUME')
  check('ops: an unknown project 404', (await ops('/api/ops/rerun-review', { method: 'POST', body: { project_id: 'prj_0000000000000000' } })).status, 404)
  const opsMcp = await mcpAt('/ops/mcp', opsToken, { 'x-forwarded-for': '10.78.0.1' })
  const opsTools = (await opsMcp.listTools()).tools.map(t => t.name)
  ok('ops MCP has rerun_review and rerun_status', opsTools.includes('rerun_review') && opsTools.includes('rerun_status'), opsTools)
  const call = async (name, args) => { const r = await opsMcp.callTool({ name, arguments: args }); return { isError: !!r.isError, data: JSON.parse(r.content[0].text) } }
  const pendingOps = (await ada('/api/facts?status=pending')).data
  const opsStart = await call('rerun_review', { project_id: pid })
  check('ops MCP starts a re-run', [opsStart.isError, opsStart.data.run?.status, opsStart.data.run?.closed], [false, 'running', pendingOps.length])
  let opsDone
  for (let i = 0; i < 300; i++) {
    opsDone = (await call('rerun_status', { project_id: pid })).data.run
    if (opsDone.status !== 'running') break
    await delay(200)
  }
  check('the ops run finishes', [opsDone.status, opsDone.documents.done, opsDone.started_by, opsDone.via], ['done', 13, 'probe', 'mcp'])
  const rejected2 = new Map((await ada('/api/facts?status=rejected')).data.map(f => [f.id, f]))
  check('closed in the token’s name, decided by no person', pendingOps.map(f => [rejected2.get(f.id)?.rationale, rejected2.get(f.id)?.decided_by ?? null]),
    pendingOps.map(() => [`Closed by a review re-run started by probe on ${today}`, null]))
  check('canon still untouched', (await ada('/api/facts?status=canon')).data.map(f => f.id), canonBefore.map(f => f.id))
  // Less the one whose fresh twin a person rejected above: that rejection stands (the reopened one is closed and not made again).
  check('the second run makes the same candidates again', [opsDone.created, opsDone.merged], [done.created - 1, 3])
  const adminAudit = await call('admin_audit', { limit: 20 })
  ok('admin_audit: review.rerun_started by the token', adminAudit.data.entries.some(e => e.action === 'review.rerun_started' && e.actor === 'probe' && e.via === 'mcp' && e.detail.project_id === pid && e.detail.closed === pendingOps.length), adminAudit.data)
  const audit2 = (await ada('/api/audit')).data
  ok('project audit: the token’s closings are the system’s, naming the token', audit2.filter(e => e.event_type === 'candidate.rerun_closed' && e.actor === 'system' && e.detail.started_by?.actor === 'probe').length === pendingOps.length)

  // ---------- Accepting a candidate the run counted as contradicting canon opens its conflict at once (no scan) ----------
  const openConflicts = async () => (await ada('/api/conflicts')).data.filter(c => c.status === 'open')
  const conflictsBefore = await openConflicts()
  const pendingNow2 = (await ada('/api/facts?status=pending')).data
  const counted = new Set(opsDone.conflict_fact_ids)
  const cross2 = pendingNow2.find(f => counted.has(f.id) && norm(f.statement) === norm(crossing.statement))
  const fiance2 = pendingNow2.find(f => counted.has(f.id) && norm(f.statement) === norm(fiance.statement))
  ok('the run recorded both C1 and C2 candidates as contradictions', cross2 && fiance2, opsDone.conflict_fact_ids)
  const plain = pendingNow2.find(f => !counted.has(f.id) && f.evidence.some(e => e.verified) && !/sister/i.test(f.statement))
  check('an ordinary accept (not counted) still opens no conflict by itself', [(await ada(`/api/facts/${plain.id}/review`, { method: 'POST', body: { decision: 'accept' } })).status, (await openConflicts()).length], [200, conflictsBefore.length])
  check('accept the counted C1 candidate', (await ada(`/api/facts/${cross2.id}/review`, { method: 'POST', body: { decision: 'accept' } })).status, 200)
  let open = await openConflicts()
  const c1 = open.filter(c => [c.left_fact_id, c.right_fact_id].includes(cross2.id))
  check('…its conflict is open right away (EXACT_TIME_LOCATION_OVERLAP with the accepted gallery fact)', c1.map(c => [c.rule, [c.left_fact_id, c.right_fact_id].includes(gallery.id), c.origin]), [['EXACT_TIME_LOCATION_OVERLAP', true, 'rule']])
  check('edit & accept the counted C2 candidate', (await ada(`/api/facts/${fiance2.id}/review`, { method: 'POST', body: { decision: 'correct_and_accept', corrected: { statement: `${fiance2.statement.replace(/\.$/, '')} (checked).` }, rationale: 'Wording' } })).status, 200)
  open = await openConflicts()
  check('…its conflict is open right away (RELATIONSHIP_AFTER_END with the engagement fact)', open.filter(c => [c.left_fact_id, c.right_fact_id].includes(fiance2.id)).map(c => [c.rule, [c.left_fact_id, c.right_fact_id].includes(engaged.id)]), [['RELATIONSHIP_AFTER_END', true]])
  check('exactly those two conflicts opened', open.length, conflictsBefore.length + 2)
  const detected = (await ada('/api/audit')).data.filter(e => e.event_type === 'conflict.detected' && e.detail.rerun_id === opsDone.id)
  check('audited conflict.detected on accept, naming the run', detected.map(e => [e.detail.on, e.detail.fact_id]).sort(), [['accept', cross2.id], ['accept', fiance2.id]].sort())
  const scanned = await ada('/api/conflicts/scan', { method: 'POST', body: {} })
  check('a scan afterwards finds no second copy of them', [scanned.status, (await openConflicts()).filter(c => ['EXACT_TIME_LOCATION_OVERLAP', 'RELATIONSHIP_AFTER_END'].includes(c.rule) && [cross2.id, fiance2.id].some(id => [c.left_fact_id, c.right_fact_id].includes(id))).length], [200, 2])

  // ---------- The latest version of every document (Ashbell S03 v2, recorded), and nothing closed when it can't read ----------
  const ash = (await ada('/api/projects', { method: 'POST', body: { auto_extract: true, name: `Ashbell ${run}`, studio_id: studio.id } })).data
  check('Ashbell loads', (await ada('/api/demo/load', { method: 'POST', body: { set: 'ashbell-pass' } })).status, 200)
  const gold = JSON.parse(readFileSync(new URL('../server/assets/ashbell-pass/gold.json', import.meta.url), 'utf8'))
  const s03 = (await ada('/api/documents')).data.find(d => d.name === gold.recheck.file)
  const fd = new FormData()
  fd.append('folder_id', s03.folder_id)
  fd.append('files', new Blob([readFileSync(new URL('../server/assets/ashbell-pass/v2/S03-the-kettle-and-coal.md', import.meta.url), 'utf8')], { type: 'text/markdown' }), gold.recheck.file)
  const s03v2 = (await ada('/api/documents', { method: 'POST', form: fd })).data.results[0]
  check('S03 v2 stored', s03v2.version, 2)
  const latest = new Map((await ada('/api/documents?archived=1')).data.map(d => [d.filename, d.version]))
  const ashStart = await ada(`/api/projects/${ash.id}/rerun-review`, { method: 'POST', body: {} })
  check('owner re-runs Ashbell', [ashStart.status, ashStart.data.run?.documents.total], [200, latest.size])
  let ashDone
  for (let i = 0; i < 600; i++) {
    ashDone = (await ada(`/api/projects/${ash.id}/rerun-review`)).data.run
    if (ashDone.status !== 'running') break
    await delay(200)
  }
  check('the Ashbell run finishes with every source read', [ashDone.status, ashDone.documents.done, ashDone.documents.failed], ['done', latest.size, 0])
  const ashPending = (await ada('/api/facts?status=pending')).data
  ok('new candidates', ashPending.length > 0 && ashDone.created === ashPending.length, [ashPending.length, ashDone.created])
  const stale = ashPending.flatMap(f => f.evidence).filter(e => latest.get(e.document_key) !== e.document_version)
  check('every new candidate cites the latest version of its source (S03 → v2)', stale.length, 0)
  ok('S03 v2 was read', ashPending.some(f => f.evidence.some(e => e.document_key === s03.filename && e.document_version === 2)))
  const fd2 = new FormData()
  fd2.append('files', new Blob([`# Notes ${run}\n\nOdo keeps a second key under the bell.`], { type: 'text/markdown' }), `notes-${run}.md`)
  await ada('/api/documents', { method: 'POST', form: fd2 })
  const pendingNow = (await ada('/api/facts?status=pending')).data.length
  const est = (await ada(`/api/projects/${ash.id}/rerun-review`)).data.estimate
  check('estimate: one source the recorded model can’t read', est.not_recorded, 1)
  const offline = await ada(`/api/projects/${ash.id}/rerun-review`, { method: 'POST', body: {} })
  check('recorded mode and an unrecorded source: 409 MODEL_OFFLINE', [offline.status, offline.data?.data?.code], [409, 'MODEL_OFFLINE'])
  check('…and nothing was closed', (await ada('/api/facts?status=pending')).data.length, pendingNow)
  console.log('\nrerun-review-probe: all checks passed')
} finally {
  for (const c of clients) await c.close().catch(() => {})
}
