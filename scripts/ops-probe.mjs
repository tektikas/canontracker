// Ops API + MCP probe (card c127): the read-only waitlist surface for the operator's assistants (server/utils/ops.ts).
//   CANONTRACKER_ADMIN_TOKEN=<token> node scripts/ops-probe.mjs <url> [<server log>]   (the server runs with the same token)
//   node scripts/ops-probe.mjs <url> --no-token          (the server has no token, or one shorter than 32 characters)
// --no-token: every ops path (/api/ops/waitlist, /count, .csv, /ops/mcp, any method) answers 404, with or without a header.
// With a token: missing / wrong / short / non-Bearer token 401 (with WWW-Authenticate); after 10 failures from one IP, 429
// even with the right token; with the right token: list (newest first, since, q, limit + cursor paging, bad input 400), count,
// CSV (content type, attachment, formula-safe cells), MCP initialize + tools/list (3 read-only waitlist tools among the user tools) + each tool, GET/DELETE
// on /ops/mcp 405; 120 calls a minute per IP, then 429. The token never appears in a response body or header, nor in the
// server log when its path is given. The probe writes its own waitlist entries through the public form (fresh IPs).
import { readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const noToken = process.argv[3] === '--no-token'
const serverLog = noToken ? null : process.argv[3] ?? null
const token = process.env.CANONTRACKER_ADMIN_TOKEN ?? ''
if (!base || (!noToken && token.length < 32)) throw new Error('Usage: CANONTRACKER_ADMIN_TOKEN=<32+ chars> node scripts/ops-probe.mjs <url> [<server log>] | node scripts/ops-probe.mjs <url> --no-token')

let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== '' ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)})` : ''}`)
}
const net = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
let host = 1
const freshIp = () => `${net}.${host++}`
const seen = [] // every response's headers and body, to look for the token
async function call(path, { method = 'GET', auth, ip = freshIp(), body, headers = {} } = {}) {
  const res = await fetch(base + path, { method, headers: { 'x-forwarded-for': ip, ...(auth !== undefined ? { authorization: auth } : {}), ...(body !== undefined ? { 'content-type': 'application/json', accept: 'application/json, text/event-stream' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  seen.push(`${[...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${text}`)
  let data
  try { data = JSON.parse(text) } catch { data = text }
  return { status: res.status, data, text, headers: res.headers }
}
const PATHS = ['/api/ops/waitlist', '/api/ops/waitlist/count', '/api/ops/waitlist.csv']
const rpc = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params })
const INIT = rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ops-probe', version: '1' } })

if (noToken) {
  const fake = `Bearer ${'x'.repeat(40)}`
  for (const p of PATHS) for (const auth of [undefined, fake]) {
    const r = await call(p, { auth })
    check(`no token configured: GET ${p} ${auth ? 'with' : 'without'} a header: 404`, r.status === 404, r.status)
  }
  for (const method of ['POST', 'GET', 'DELETE']) {
    const r = await call('/ops/mcp', { method, auth: fake, ...(method === 'POST' ? { body: INIT } : {}) })
    check(`no token configured: ${method} /ops/mcp: 404`, r.status === 404, r.status)
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nops probe (no token): all checks passed')
  process.exit(failures ? 1 : 0)
}

const AUTH = `Bearer ${token}`
const run = Date.now().toString(36)
const started = new Date().toISOString()

// ---------- Seed: entries through the public form ----------
const names = ['=SUM(A1)', '+1 555', '-rm', '@cmd', 'Plain Name']
const seeded = []
for (let i = 0; i < 7; i++) {
  const email = `ops-${i}-${run}@ops-probe.test`
  const r = await call('/api/public/waitlist', { method: 'POST', body: { email, name: names[i] ?? '', studio: i === 6 ? 'Quiet Owl Games' : `Studio ${i}` } })
  if (r.status !== 200) throw new Error(`seeding ${email}: ${r.status} ${r.text}`)
  seeded.unshift(email) // newest first
  await new Promise(res => setTimeout(res, 5))
}

// ---------- Auth ----------
for (const [label, auth] of [['missing', undefined], ['wrong', `Bearer ${'y'.repeat(token.length)}`], ['short', 'Bearer abc'], ['the token with the Basic scheme', `Basic ${token}`], ['the token with a suffix', `${AUTH}x`]]) {
  for (const p of PATHS) {
    const r = await call(p, { auth })
    check(`${label} token: GET ${p} 401 with WWW-Authenticate`, r.status === 401 && /^Bearer/.test(r.headers.get('www-authenticate') ?? ''), r.status)
  }
}
const mcpWrong = await call('/ops/mcp', { method: 'POST', auth: 'Bearer nope', body: INIT })
check('wrong token: POST /ops/mcp 401', mcpWrong.status === 401, mcpWrong.status)
const project = await call('/mcp', { method: 'POST', auth: AUTH, body: INIT })
check('the ops token is not a project API token: /mcp 401', project.status === 401, project.status)

const lockedIp = freshIp()
const fails = []
for (let i = 0; i < 10; i++) fails.push((await call('/api/ops/waitlist/count', { auth: `Bearer wrong-${i}`, ip: lockedIp })).status)
const locked = await call('/api/ops/waitlist/count', { auth: AUTH, ip: lockedIp })
const lockedMcp = await call('/ops/mcp', { method: 'POST', auth: AUTH, ip: lockedIp, body: INIT })
check('10 failures from one IP: all 401', fails.every(s => s === 401), fails)
check('…then 429 even with the right token (API and MCP)', locked.status === 429 && lockedMcp.status === 429, [locked.status, lockedMcp.status])
check('…another IP with the right token still gets in', (await call('/api/ops/waitlist/count', { auth: AUTH })).status === 200)

// ---------- List, count, CSV ----------
const list = await call(`/api/ops/waitlist?q=${run}`, { auth: AUTH })
check('list: 200, newest first, this run’s 7 entries', list.status === 200 && list.data.entries.map(e => e.email).join() === seeded.join() && list.data.next_cursor === null, list.data.entries?.map(e => e.email))
check('list rows: email, name, studio, created_at, last_seen_at, requests, has_account', list.data.entries?.every(e => Object.keys(e).sort().join() === 'created_at,email,has_account,last_seen_at,name,requests,studio'), Object.keys(list.data.entries?.[0] ?? {}))
check('list: no-store', /no-store/.test(list.headers.get('cache-control') ?? ''), list.headers.get('cache-control'))
const q = await call(`/api/ops/waitlist?q=${encodeURIComponent('quiet owl')}`, { auth: AUTH })
check('q matches the studio, case-insensitive', q.status === 200 && q.data.entries.some(e => e.email === `ops-6-${run}@ops-probe.test`) && q.data.entries.every(e => /quiet owl/i.test(`${e.email} ${e.name} ${e.studio}`)), q.data.entries?.map(e => e.email))
const qName = await call(`/api/ops/waitlist?q=${encodeURIComponent('=SUM')}`, { auth: AUTH })
check('q matches the name', qName.data.entries?.some(e => e.email === `ops-0-${run}@ops-probe.test`))
const qLike = await call(`/api/ops/waitlist?q=${encodeURIComponent('%')}`, { auth: AUTH })
check('q treats % literally', qLike.status === 200 && !qLike.data.entries.some(e => e.email.includes(run)), qLike.data.entries?.length)
const future = await call(`/api/ops/waitlist?since=2999-01-01&q=${run}`, { auth: AUTH })
const past = await call(`/api/ops/waitlist?since=${encodeURIComponent(started)}&q=${run}`, { auth: AUTH })
check('since: a future date gives none, the run’s start gives all 7', future.data.entries?.length === 0 && past.data.entries?.length === 7, [future.data.entries?.length, past.data.entries?.length])
const pages = []
let cursor = ''
for (let i = 0; i < 10; i++) {
  const r = await call(`/api/ops/waitlist?q=${run}&limit=3${cursor ? `&cursor=${cursor}` : ''}`, { auth: AUTH })
  pages.push(r.data.entries.map(e => e.email))
  if (!r.data.next_cursor) break
  cursor = r.data.next_cursor
}
check('paging: limit 3 → pages of 3, 3, 1 covering every entry once, in order', pages.map(p => p.length).join() === '3,3,1' && pages.flat().join() === seeded.join(), pages)
for (const [label, path] of [['since not a date', '/api/ops/waitlist?since=yesterday'], ['limit 0', '/api/ops/waitlist?limit=0'], ['limit 201', '/api/ops/waitlist?limit=201'], ['limit not a number', '/api/ops/waitlist?limit=abc'], ['a made-up cursor', '/api/ops/waitlist?cursor=bm9wZQ'], ['count with a bad since', '/api/ops/waitlist/count?since=2026-13-45x']]) {
  const r = await call(path, { auth: AUTH })
  check(`${label}: 400`, r.status === 400, r.status)
}
const count = await call(`/api/ops/waitlist/count?q=${run}`, { auth: AUTH })
const countAll = await call('/api/ops/waitlist/count', { auth: AUTH })
const countSince = await call(`/api/ops/waitlist/count?since=2999-01-01`, { auth: AUTH })
check('count: { count } for q, all and since', count.status === 200 && JSON.stringify(count.data) === '{"count":7}' && countAll.data.count >= 7 && countSince.data.count === 0, [count.data, countAll.data, countSince.data])

const csv = await call(`/api/ops/waitlist.csv?q=${run}`, { auth: AUTH })
const lines = csv.text.trim().split(/\r\n/)
check('CSV: text/csv attachment', csv.status === 200 && /^text\/csv/.test(csv.headers.get('content-type') ?? '') && /^attachment; filename="canontracker-waitlist-\d{4}-\d{2}-\d{2}\.csv"/.test(csv.headers.get('content-disposition') ?? ''), [csv.headers.get('content-type'), csv.headers.get('content-disposition')])
check('CSV: header + one line per entry, newest first', lines[0] === 'email,name,studio,created_at,last_seen_at,requests,has_account' && lines.length === 8 && lines.slice(1).map(l => l.split(',')[0]).join() === seeded.join(), lines.length)
const cellOf = i => lines.find(l => l.startsWith(`ops-${i}-${run}@`))?.split(',')[1]
check('CSV: cells starting = + - @ get a leading \'', cellOf(0) === `'=SUM(A1)` && cellOf(1) === `'+1 555` && cellOf(2) === `'-rm` && cellOf(3) === `'@cmd` && cellOf(4) === 'Plain Name', [0, 1, 2, 3, 4].map(cellOf))
const csvSince = await call('/api/ops/waitlist.csv?since=2999-01-01', { auth: AUTH })
check('CSV: since narrows it (header only)', csvSince.status === 200 && csvSince.text === 'email,name,studio,created_at,last_seen_at,requests,has_account\r\n', csvSince.text.length)

// ---------- MCP ----------
for (const method of ['GET', 'DELETE']) {
  const r = await call('/ops/mcp', { method, auth: AUTH, headers: { accept: 'application/json, text/event-stream' } })
  check(`${method} /ops/mcp: 405`, r.status === 405, r.status)
}
const client = new Client({ name: 'ops-probe', version: '1' })
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/ops/mcp`), { requestInit: { headers: { authorization: AUTH, 'x-forwarded-for': freshIp() } } }))
check('MCP initialize: server canontracker-ops', client.getServerVersion()?.name === 'canontracker-ops', client.getServerVersion())
const tools = (await client.listTools()).tools
// Card c133 added the user tools (invite_user…; scripts/admin-invite-probe.mjs checks them); the waitlist tools stay read-only.
const waitlistTools = tools.filter(t => t.name.startsWith('waitlist_'))
check('tools/list: waitlist_count, waitlist_export_csv, waitlist_list (plus the user tools)', waitlistTools.map(t => t.name).sort().join() === 'waitlist_count,waitlist_export_csv,waitlist_list' && tools.some(t => t.name === 'invite_user'), tools.map(t => t.name))
check('…every waitlist tool read-only (readOnlyHint true, destructiveHint false)', waitlistTools.every(t => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false), waitlistTools.map(t => t.annotations))
const text = r => r.content?.[0]?.text ?? ''
const l1 = await client.callTool({ name: 'waitlist_list', arguments: { q: run, limit: 4 } })
const p1 = JSON.parse(text(l1))
const l2 = await client.callTool({ name: 'waitlist_list', arguments: { q: run, limit: 4, cursor: p1.next_cursor } })
const p2 = JSON.parse(text(l2))
check('waitlist_list: pages of 4 + 3 with a cursor, newest first', !l1.isError && [...p1.entries, ...p2.entries].map(e => e.email).join() === seeded.join() && p2.next_cursor === null, [p1.entries?.length, p2.entries?.length])
const lSince = JSON.parse(text(await client.callTool({ name: 'waitlist_list', arguments: { since: '2999-01-01' } })))
check('waitlist_list: since', lSince.entries.length === 0)
const c1 = await client.callTool({ name: 'waitlist_count', arguments: { q: run } })
check('waitlist_count: {"count":7}', !c1.isError && text(c1) === '{"count":7}', text(c1))
const e1 = await client.callTool({ name: 'waitlist_export_csv', arguments: { q: run } })
check('waitlist_export_csv: the same CSV as the HTTP download', !e1.isError && text(e1) === csv.text, text(e1).slice(0, 80))
const badSince = await client.callTool({ name: 'waitlist_count', arguments: { since: 'yesterday' } })
check('a bad since: an error result (BAD_INPUT), not a crash', badSince.isError === true && JSON.parse(text(badSince)).error?.code === 'BAD_INPUT', text(badSince))
const badLimit = await client.callTool({ name: 'waitlist_list', arguments: { limit: 999 } })
check('a limit over 200: an error result', badLimit.isError === true, text(badLimit).slice(0, 120))
await client.close()

// ---------- Successful calls: 120 a minute per IP ----------
const busyIp = freshIp()
const statuses = []
for (let i = 0; i < 121; i++) statuses.push((await call('/api/ops/waitlist/count', { auth: AUTH, ip: busyIp })).status)
check('120 calls a minute from one IP, the 121st: 429', statuses.slice(0, 120).every(s => s === 200) && statuses[120] === 429, statuses.slice(118))

// ---------- The token never leaks ----------
check('the token appears in no response (headers or body)', !seen.some(s => s.includes(token)), seen.length)
if (serverLog) {
  const log = readFileSync(serverLog, 'utf8')
  check('the token appears nowhere in the server log', !log.includes(token) && !/authorization/i.test(log), log.length)
}

console.log(failures ? `\n${failures} check(s) failed` : '\nops probe: all checks passed')
process.exit(failures ? 1 : 0)
