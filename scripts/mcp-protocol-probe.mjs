// MCP protocol-version probe (c144): node scripts/mcp-protocol-probe.mjs <baseUrl>
//   CANONTRACKER_ADMIN_TOKEN=<32+ chars> node scripts/mcp-protocol-probe.mjs <url>   (the server runs with the same token)
// GlitchTip 28 (4 Dec 2026): a client on MCP 2026-07-28 got `400 Unsupported protocol version: 2026-07-28` from POST /mcp. This probe
// connects to /mcp (a throwaway account's sb_ token) and /ops/mcp (the admin token) the way each kind of client does:
//  - 2026-07-28, raw HTTP exactly as the specification describes it (no initialize; version, client identity and capabilities in
//    `_meta` and in MCP-Protocol-Version / Mcp-Method / Mcp-Name): server/discover, tools/list, tools/call, the error for a version
//    the server does not speak (400, -32022, `supported`), a header that disagrees with the body (400, -32020), no token (401);
//  - 2026-07-28 through the SDK's own client (versionNegotiation auto and pinned), which must land in the modern era;
//  - 2025-era clients through the v1 SDK client at 2025-11-25, 2025-06-18 and 2024-11-05 (initialize, list, call), and a raw initialize
//    that offers 2026-07-28: the answer is the server's own latest 2025 version, never 2026-07-28 (initialize is 2025 semantics).
// Also on /mcp: the human gate holds on the 2026 path (a canon decision is FORBIDDEN, an old sb_* tool name is refused with its new name).
import assert from 'node:assert/strict'
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport as LegacyTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Client as ModernClient, StreamableHTTPClientTransport as ModernTransport } from '@modelcontextprotocol/client'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
const adminToken = process.env.CANONTRACKER_ADMIN_TOKEN ?? ''
if (!base || adminToken.length < 32) throw new Error('Usage: CANONTRACKER_ADMIN_TOKEN=<32+ chars> node scripts/mcp-protocol-probe.mjs <url>')

const MODERN = '2026-07-28'
const run = Date.now().toString(36)
let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== '' ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)})` : ''}`)
}
// One failing step must not hide the others: a thrown error is a failed check.
async function step(label, fn) {
  try { await fn() } catch (e) { check(label, false, `threw: ${String(e?.message ?? e).slice(0, 300)}`) }
}
const net = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
let host = 1
const freshIp = () => `${net}.${host++}`

// ---------- A throwaway account, project and API token ----------
let cookie = ''
async function api(path, body) {
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
  if (set.length) cookie = set.join('; ')
  const text = await res.text()
  let data; try { data = JSON.parse(text) } catch { data = text }
  return { status: res.status, data }
}
assert.equal((await api('/api/auth/signup', { name: 'Protocol', email: `protocol-${run}@mcp-protocol.test`, password: 'correct horse battery staple' })).status, 200, 'sign-up')
const studio = (await api('/api/studios', { name: 'Protocol Studio' })).data
assert.equal((await api('/api/projects', { auto_extract: true, name: 'Protocol (probe)', studio_id: studio.id, medium: 'prose' })).status, 200, 'project')
const projectToken = (await api('/api/agent-tokens', { name: 'Protocol probe' })).data.secret
assert.match(projectToken, /^sb_/, 'token')

// What each endpoint is, and one read tool that needs no arguments.
const endpoints = [
  { name: '/mcp', path: '/mcp', auth: `Bearer ${projectToken}`, tool: 'ct_list_projects', args: {}, parse: r => r.projects?.[0]?.id },
  { name: '/ops/mcp', path: '/ops/mcp', auth: `Bearer ${adminToken}`, tool: 'waitlist_count', args: {}, parse: r => r.count },
]

// ---------- Raw HTTP, as a 2026-07-28 client does it ----------
const META = 'io.modelcontextprotocol/'
async function modern(ep, method, params = {}, { version = MODERN, headers = {}, auth = ep.auth, bodyVersion = version, name = params.name } = {}) {
  const body = { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { [`${META}protocolVersion`]: bodyVersion, [`${META}clientInfo`]: { name: 'mcp-protocol-probe', version: '1.0.0' }, [`${META}clientCapabilities`]: {} } } }
  const res = await fetch(base + ep.path, { method: 'POST', body: JSON.stringify(body), headers: {
    'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-forwarded-for': freshIp(),
    ...(auth ? { authorization: auth } : {}), 'mcp-protocol-version': version, 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}), ...headers } })
  const text = await res.text()
  let data
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const last = text.split('\n').filter(l => l.startsWith('data:')).pop()
    data = last ? JSON.parse(last.slice(5)) : text
  } else { try { data = JSON.parse(text) } catch { data = text } }
  return { status: res.status, data, text }
}
const legacyRaw = async (ep, body, headers = {}) => {
  const res = await fetch(base + ep.path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-forwarded-for': freshIp(), authorization: ep.auth, ...headers } })
  const text = await res.text()
  let data; try { data = JSON.parse(text) } catch { data = text }
  return { status: res.status, data, text }
}
const toolJson = result => JSON.parse(result.content[0].text)

for (const ep of endpoints) {
  const at = label => `${ep.name} ${label}`

  await step(at('2026-07-28 server/discover'), async () => {
    const r = await modern(ep, 'server/discover')
    check(at('2026-07-28 server/discover: 200'), r.status === 200, `${r.status} ${r.text.slice(0, 200)}`)
    const res = r.data?.result
    check(at('server/discover supportedVersions names 2026-07-28'), Array.isArray(res?.supportedVersions) && res.supportedVersions.includes(MODERN), res?.supportedVersions)
    check(at('server/discover: resultType complete, tools capability, server identity'), res?.resultType === 'complete' && !!res?.capabilities?.tools && !!res?._meta?.[`${META}serverInfo`]?.name, res)
  })

  await step(at('2026-07-28 tools/list'), async () => {
    const r = await modern(ep, 'tools/list')
    const res = r.data?.result
    check(at('2026-07-28 tools/list: 200 with the tool'), r.status === 200 && res?.tools?.some(t => t.name === ep.tool), `${r.status} ${r.text.slice(0, 200)}`)
    check(at('tools/list result: resultType complete, ttlMs and cacheScope (the revision requires them)'), res?.resultType === 'complete' && typeof res?.ttlMs === 'number' && ['public', 'private'].includes(res?.cacheScope), { resultType: res?.resultType, ttlMs: res?.ttlMs, cacheScope: res?.cacheScope })
    check(at('tools/list: every tool has a name, a description and an object input schema'), res?.tools?.length > 0 && res.tools.every(t => t.name && t.description && t.inputSchema?.type === 'object'))
  })

  await step(at('2026-07-28 tools/call'), async () => {
    const r = await modern(ep, 'tools/call', { name: ep.tool, arguments: ep.args })
    const res = r.data?.result
    check(at(`2026-07-28 tools/call ${ep.tool}: 200, resultType complete, not an error`), r.status === 200 && res?.resultType === 'complete' && !res?.isError, `${r.status} ${r.text.slice(0, 200)}`)
    check(at(`${ep.tool} answers with the real data`), ep.parse(toolJson(res)) !== undefined, res?.content?.[0]?.text?.slice(0, 200))
  })

  await step(at('2026-07-28 errors'), async () => {
    const unknown = await modern(ep, 'tools/list', {}, { version: '1900-01-01' })
    check(at('a version the server does not speak: 400 -32022 listing what it supports (the client retries)'), unknown.status === 400 && unknown.data?.error?.code === -32022 && unknown.data?.error?.data?.supported?.includes(MODERN) && unknown.data?.error?.data?.requested === '1900-01-01', `${unknown.status} ${unknown.text.slice(0, 300)}`)
    const mismatch = await modern(ep, 'tools/call', { name: ep.tool, arguments: ep.args }, { name: 'some_other_tool' })
    check(at('Mcp-Name that disagrees with the body: 400 -32020 (HeaderMismatch)'), mismatch.status === 400 && mismatch.data?.error?.code === -32020, `${mismatch.status} ${mismatch.text.slice(0, 300)}`)
    const bodyVersion = await modern(ep, 'tools/list', {}, { bodyVersion: '2025-11-25' })
    check(at('MCP-Protocol-Version header 2026-07-28 with another version in the body: 400, no result'), bodyVersion.status === 400 && !bodyVersion.data?.result, `${bodyVersion.status} ${bodyVersion.text.slice(0, 300)}`)
    const nothing = await modern(ep, 'tools/list', {}, { auth: null })
    check(at('2026-07-28 request without a token: 401, body never read'), nothing.status === 401, `${nothing.status} ${nothing.text.slice(0, 200)}`)
    const wrong = await modern(ep, 'tools/call', { name: 'no_such_tool', arguments: {} })
    check(at('2026-07-28 call of an unknown tool: the JSON error result BAD_INPUT (as on 2025)'), wrong.status === 200 && wrong.data?.result?.isError === true && toolJson(wrong.data.result).error?.code === 'BAD_INPUT', `${wrong.status} ${wrong.text.slice(0, 200)}`)
  })

  // ---------- The SDK client on 2026-07-28 ----------
  for (const [label, versionNegotiation] of [['auto', { mode: 'auto' }], ['pinned', { mode: { pin: MODERN } }]]) {
    await step(at(`SDK client ${label}`), async () => {
      const client = new ModernClient({ name: 'mcp-protocol-probe', version: '1.0.0' }, { versionNegotiation })
      await client.connect(new ModernTransport(new URL(base + ep.path), { requestInit: { headers: { authorization: ep.auth, 'x-forwarded-for': freshIp() } } }))
      try {
        check(at(`SDK client (${label}) connects in the 2026-07-28 era`), client.getProtocolEra() === 'modern', client.getProtocolEra())
        const tools = (await client.listTools()).tools
        check(at(`SDK client (${label}) lists the tools`), tools.some(t => t.name === ep.tool), tools.length)
        const r = await client.callTool({ name: ep.tool, arguments: ep.args })
        check(at(`SDK client (${label}) calls ${ep.tool}`), !r.isError && ep.parse(toolJson(r)) !== undefined, r.content?.[0]?.text?.slice(0, 200))
      } finally { await client.close() }
    })
  }

  // ---------- 2025-era clients ----------
  for (const version of ['2025-11-25', '2025-06-18', '2024-11-05']) {
    await step(at(`2025 client ${version}`), async () => {
      // The v1 SDK client always offers its latest version in initialize; the wrapper changes that one field so the SDK client really
      // runs at `version` (the server's answer is read back, and the client keeps it for the Mcp-Protocol-Version header).
      let answered
      const fetchAt = async (url, init) => {
        let body = init?.body
        const initialize = typeof body === 'string' && JSON.parse(body).method === 'initialize'
        if (initialize) { const m = JSON.parse(body); m.params.protocolVersion = version; body = JSON.stringify(m) }
        const res = await fetch(url, { ...init, body })
        if (initialize) answered = (await res.clone().json()).result?.protocolVersion
        return res
      }
      const transport = new LegacyTransport(new URL(base + ep.path), { fetch: fetchAt, requestInit: { headers: { authorization: ep.auth, 'x-forwarded-for': freshIp() } } })
      const client = new LegacyClient({ name: 'mcp-protocol-probe', version: '1.0.0' })
      await client.connect(transport)
      try {
        check(at(`2025 client at ${version}: initialize answered with ${version}`), answered === version && transport.protocolVersion === version, { answered, transport: transport.protocolVersion })
        const tools = (await client.listTools()).tools
        check(at(`2025 client at ${version}: lists the tools`), tools.some(t => t.name === ep.tool), tools.length)
        const r = await client.callTool({ name: ep.tool, arguments: ep.args })
        check(at(`2025 client at ${version}: calls ${ep.tool}`), !r.isError && ep.parse(toolJson(r)) !== undefined, r.content?.[0]?.text?.slice(0, 200))
      } finally { await client.close() }
    })
  }

  await step(at('2025 unknown tool'), async () => {
    const client = new LegacyClient({ name: 'mcp-protocol-probe', version: '1.0.0' })
    await client.connect(new LegacyTransport(new URL(base + ep.path), { requestInit: { headers: { authorization: ep.auth, 'x-forwarded-for': freshIp() } } }))
    try {
      const r = await client.callTool({ name: 'no_such_tool', arguments: {} })
      check(at('2025 call of an unknown tool: the JSON error result BAD_INPUT (unchanged)'), r.isError === true && toolJson(r).error?.code === 'BAD_INPUT', r.content?.[0]?.text?.slice(0, 200))
    } finally { await client.close() }
  })

  await step(at('initialize offering 2026-07-28'), async () => {
    const r = await legacyRaw(ep, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: MODERN, capabilities: {}, clientInfo: { name: 'mcp-protocol-probe', version: '1' } } })
    const v = r.data?.result?.protocolVersion
    check(at('initialize offering 2026-07-28: answered with the latest 2025 version, never 2026-07-28 (2025 semantics)'), r.status === 200 && v === '2025-11-25' && !r.text.includes(`"${MODERN}"`), `${r.status} ${r.text.slice(0, 300)}`)
  })

  await step(at('2025 request with a version nobody speaks'), async () => {
    const r = await legacyRaw(ep, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { 'mcp-protocol-version': '1900-01-01' })
    check(at('2025-era request with an unknown MCP-Protocol-Version: 400, no result'), r.status === 400 && !r.data?.result, `${r.status} ${r.text.slice(0, 200)}`)
  })
}

// ---------- The human gate and the old tool names on the 2026-07-28 path (/mcp) ----------
const project = endpoints[0]
await step('/mcp human gate on 2026-07-28', async () => {
  const gate = await modern(project, 'tools/call', { name: 'ct_review', arguments: { action: 'accept', id: 'fact_0123456789abcdef' } })
  const res = gate.data?.result
  check('/mcp 2026-07-28: accepting a candidate is FORBIDDEN before any tool runs (human gate)', gate.status === 200 && res?.isError === true && toolJson(res).error?.code === 'FORBIDDEN' && toolJson(res).error?.human_only === true && res?.resultType === 'complete', `${gate.status} ${gate.text.slice(0, 300)}`)
  const old = await modern(project, 'tools/call', { name: 'sb_list_projects', arguments: {} })
  check('/mcp 2026-07-28: an old sb_* tool name is refused and names the new one (ended 18 Dec 2026)', old.status === 200 && old.data?.result?.isError === true && toolJson(old.data.result).error?.code === 'BAD_INPUT' && toolJson(old.data.result).error?.renamed_to === 'ct_list_projects', `${old.status} ${old.text.slice(0, 200)}`)
  const bad = await modern(project, 'tools/call', { name: 'ct_get_fact', arguments: { id: 5 } })
  check('/mcp 2026-07-28: arguments that fail the schema come back as the JSON error shape (BAD_INPUT)', bad.status === 200 && bad.data?.result?.isError === true && toolJson(bad.data.result).error?.code === 'BAD_INPUT', `${bad.status} ${bad.text.slice(0, 300)}`)
})
await step('/mcp human gate on 2025', async () => {
  const client = new LegacyClient({ name: 'mcp-protocol-probe', version: '1.0.0' })
  await client.connect(new LegacyTransport(new URL(base + project.path), { requestInit: { headers: { authorization: project.auth, 'x-forwarded-for': freshIp() } } }))
  try {
    const r = await client.callTool({ name: 'ct_review', arguments: { action: 'accept', id: 'fact_0123456789abcdef' } })
    check('/mcp 2025: accepting a candidate is FORBIDDEN (unchanged)', r.isError === true && toolJson(r).error?.code === 'FORBIDDEN', r.content?.[0]?.text?.slice(0, 200))
  } finally { await client.close() }
})

console.log(failures ? `\n${failures} check(s) failed` : '\nmcp protocol probe: all checks passed')
process.exit(failures ? 1 : 0)
