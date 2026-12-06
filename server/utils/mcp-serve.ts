import type { H3Event } from 'h3'
import { createMcpHandler, isLegacyRequest, WebStandardStreamableHTTPServerTransport, type McpServer } from '@modelcontextprotocol/server'

// The one place that decides which MCP era a request is served in, for /mcp and /ops/mcp (card c144).
//
// Two eras (https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning):
//  - 2025 era (2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05, 2024-10-07): an `initialize` handshake, then requests. Served exactly as
//    before: a stateless Streamable HTTP transport, one server per request, a single JSON object as the answer (enableJsonResponse).
//  - 2026-07-28 ("modern"): no handshake; every request carries its version, client identity and capabilities in `_meta` and in the
//    `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers. Served by the SDK's own entry (`createMcpHandler`), which implements
//    that revision: it validates the headers and the envelope, answers an unsupported version with UnsupportedProtocolVersionError
//    (400, -32022, listing what it supports), answers `server/discover`, and shapes every result the way the revision wants
//    (`resultType`, `ttlMs`/`cacheScope`, server identity in `_meta`).
// `isLegacyRequest` is the SDK's own routing predicate (the same code `createMcpHandler` runs): a request without a per-request
// `_meta` claim is 2025 era; everything else, including a malformed or unsupported modern claim, is answered by the modern path.
// 2026-07-28 is therefore advertised only where the SDK serves it with that revision's semantics, never over the 2025 transport.
export async function serveMcp(event: H3Event, build: () => McpServer, maxBody: number): Promise<Response> {
  const request = toWebRequest(event)
  if (await isLegacyRequest(request, undefined, { maxRequestBodySize: maxBody })) {
    const server = build()
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    await server.connect(transport)
    return transport.handleRequest(request)
  }
  // 'reject': a 2025-era request is never routed here (the predicate above sends it to the transport), so this leg is modern-only.
  const handler = createMcpHandler(() => build(), {
    legacy: 'reject',
    maxRequestBodySize: maxBody,
    // Reporting only. A rejected request (wrong version, missing header, bad envelope) is the client's mistake: answered, not logged.
    onerror: (e) => { if (!/^Rejected inbound request|^Unsupported protocol version/.test(e.message)) console.error('[mcp]', e.message) },
  })
  return handler.fetch(request)
}

// The SDK's own tools/call handler lives in a private map; both servers wrap it (the project server for the human gate and the old
// sb_* names, both for unknown tools). One place, so an SDK bump has one thing to re-check (mcp-protocol-probe, mcp-probe).
type CallRequest = { params?: { name?: string, arguments?: unknown } }
type CallHandler = (req: CallRequest, extra: unknown) => unknown
export function wrapToolsCall(server: McpServer, wrap: (req: CallRequest, extra: unknown, next: CallHandler) => unknown) {
  const handlers = (server.server as unknown as { _requestHandlers: Map<string, CallHandler> })._requestHandlers
  const next = handlers.get('tools/call')!
  handlers.set('tools/call', (req, extra) => wrap(req, extra, next))
}
export const hasTool = (server: McpServer, name: string) => Object.hasOwn((server as unknown as { _registeredTools: object })._registeredTools, name)
