// MCP over Streamable HTTP, stateless, 2025-era and 2026-07-28 clients: one server per request, authenticated by a per-user API token.
// Tool handlers run inside this request, so access()/pid()/audit() behave exactly as in the web guard.
const MAX_BODY = 256_000 // bytes per JSON-RPC request; the largest text input (20 facts to check, a 12,000-character text) is far below
// Tools that carry a file or a whole document (base64 .docx or image up to 4 MB, document text up to 4 MB) may send more; a
// request for any other tool over MAX_BODY is still a 413. Both caps are counted while the body streams in.
const MAX_FILE_BODY = 10_000_000
const FILE_TOOLS = new Set(['ct_document', 'ct_draft', 'ct_entity', 'ct_images'])

export default defineEventHandler(async (event) => {
  const auth = accessForToken(event) // headers only: an unauthenticated body is never read
  if (!auth) {
    setResponseHeader(event, 'www-authenticate', 'Bearer realm="CanonTracker"')
    throw createError({ statusCode: 401, statusMessage: 'UNAUTHENTICATED', message: 'Missing, invalid or revoked API token. Create one under Settings > Agents & API.' })
  }
  await readLimitedBody(event, MAX_FILE_BODY, `MCP requests are limited to ${MAX_FILE_BODY / 1_000_000} MB.`)
  const raw = event._requestBody as Buffer | undefined
  if (raw && raw.length > MAX_BODY) {
    let tool: unknown
    try {
      const m = JSON.parse(raw.toString('utf8'))
      tool = m?.method === 'tools/call' ? m.params?.name : undefined
    } catch {}
    if (!FILE_TOOLS.has(currentToolName(String(tool)))) { // an old sb_* name (alias, see mcp-tools.ts) gets the same allowance
      setResponseHeader(event, 'connection', 'close')
      throw createError({ statusCode: 413, statusMessage: 'TOO_LARGE', message: `MCP requests are limited to ${MAX_BODY / 1000} KB (${MAX_FILE_BODY / 1_000_000} MB for ${[...FILE_TOOLS].join(', ')}).` })
    }
  }
  event.context.access = auth.access
  return serveMcp(event, () => buildMcpServer(auth.token), MAX_FILE_BODY) // 2025-era and 2026-07-28 clients, see server/utils/mcp-serve.ts
})
