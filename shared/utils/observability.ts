import type { init } from '@sentry/nuxt'
import { canReload, isChunkLoadError, type StorageLike } from './chunk-reload.ts'

// Error tracking (Sentry SDK → GlitchTip): the rules both sides share, so browser and server send the same, and nothing personal.
// Used by sentry.client.config.ts and sentry.server.config.ts; checked by scripts/observability-check.ts.

// Public by design (a browser DSN only lets a page send events). The server reads SENTRY_DSN from its environment instead.
export const BROWSER_DSN = 'https://75b4a15858f049a6b5d1e00ce29ddc4e@e.tektik.tr/3'

export type SentryEnv = 'production' | 'staging' | 'development'

// Only a value that names production or staging exactly counts; anything else (unset, typo, a local run) is development,
// and development sends nothing. The deploy sets NUXT_PUBLIC_SENTRY_ENVIRONMENT per stack (deployment/compose.template.yaml).
export function sentryEnvironment(raw: unknown): SentryEnv {
  const v = typeof raw === 'string' ? raw.trim() : ''
  return v === 'production' || v === 'staging' ? v : 'development'
}

// Paths that carry a secret: a share link's, an invite's or a password reset's token. The token is replaced, the rest kept.
const TOKEN_PATH = /(\/(?:share|invite|invites|join|reset-password)\/)[^/?#]+/g

// Query string and fragment dropped (verify-email tokens, search text), token path segments masked. Relative or absolute.
export function scrubUrl(url: string): string {
  const cut = url.search(/[?#]/)
  return (cut === -1 ? url : url.slice(0, cut)).replace(TOKEN_PATH, '$1[token]')
}

// The same token segments inside free text (a log line, an error message or stack): the token stops at whitespace and quotes.
const TOKEN_IN_TEXT = /(\/(?:share|invite|invites|join|reset-password)\/)[^/?#\s"'`)<>]+/g
export const scrubTokenPaths = (text: string) => text.replace(TOKEN_IN_TEXT, '$1[token]')

interface Crumb { category?: string, data?: Record<string, unknown> }

// Console lines can hold anything the page logged; navigation and fetch URLs can hold tokens and e-mails.
export function scrubBreadcrumb<T extends Crumb>(crumb: T): T | null {
  if (crumb.category === 'console') return null
  if (crumb.data) {
    for (const key of ['url', 'from', 'to'] as const) {
      const v = crumb.data[key]
      if (typeof v === 'string') crumb.data[key] = scrubUrl(v)
    }
  }
  return crumb
}

interface SpanLike { description?: string, data?: Record<string, unknown> }
interface ScrubbableEvent {
  message?: string
  exception?: { values?: Array<{ type?: string, value?: string }> }
  transaction?: string
  request?: { url?: string, query_string?: unknown, cookies?: unknown, data?: unknown }
  user?: { id?: unknown }
  contexts?: { trace?: SpanLike } & Record<string, unknown>
  spans?: SpanLike[]
}

// Span attributes (url.full, url.path, http.target, http.url, …) carry the same URLs as the request: query attributes go,
// every other string loses its query and token segments.
function scrubSpan(span: SpanLike | undefined) {
  if (!span) return
  if (span.description) span.description = scrubUrl(span.description)
  if (!span.data) return
  for (const [k, v] of Object.entries(span.data)) {
    if (/query/i.test(k)) delete span.data[k]
    else if (typeof v === 'string') span.data[k] = scrubUrl(v)
  }
}

// Applied to every error and transaction before it leaves: the request URL and name without secrets, no query, cookies or body,
// and a user reduced to its internal id.
export function scrubEvent<T extends ScrubbableEvent>(event: T): T {
  if (event.transaction) event.transaction = scrubUrl(event.transaction)
  if (event.request) {
    if (event.request.url) event.request.url = scrubUrl(event.request.url)
    delete event.request.query_string
    delete event.request.cookies
    delete event.request.data
  }
  scrubSpan(event.contexts?.trace)
  event.spans?.forEach(scrubSpan)
  if (event.user) event.user = (typeof event.user.id === 'string' ? { id: event.user.id } : {}) as T['user']
  return event
}

// A 3xx/4xx is an answer, not a failure: signed-out calls, refusals, not found. Sentry's middleware wrapper reports every
// error a middleware throws (the access guard's 401s too), so those are dropped here for both sides.
export function isClientError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const code = Number((err as { statusCode?: unknown, status?: unknown }).statusCode ?? (err as { status?: unknown }).status)
  return code >= 300 && code < 500
}

// A configuration state is the operator's to set, not a crash: a model without a price answers 503 MODEL_UNPRICED (and a missing
// provider key 503 MODEL_NOT_CONFIGURED) on every AI call until the operator sets it (GlitchTip 33 and 34, staging, 5 Dec 2026: one guest's image request, reported as an error). The
// code is on the error itself (server) or in the response body it carries (browser fetch).
export const CONFIG_STATES = ['MODEL_UNPRICED', 'MODEL_NOT_CONFIGURED']
export function isConfigState(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { statusMessage?: unknown, data?: { code?: unknown, statusMessage?: unknown } | null }
  return [e.statusMessage, e.data?.code, e.data?.statusMessage].some(c => typeof c === 'string' && CONFIG_STATES.includes(c))
}

export interface ChunkRecoveryContext {
  path: string
  storage?: StorageLike
  now?: number
  reloading?: boolean
}

function hasChunkLoadError(event: ScrubbableEvent, originalException?: unknown): boolean {
  if (isChunkLoadError(originalException)) return true
  if (isChunkLoadError(event.message)) return true
  return Boolean(event.exception?.values?.some(v => isChunkLoadError(v?.value)))
}

// A stale-bundle chunk-load error is dropped on the client while recovery can still happen (a reload is in progress,
// or the shared nuxt:reload guard has no unexpired entry for that path and sessionStorage is usable — which also covers
// a transient 404 whose retry succeeds without reloading). It is sent when recovery failed (repeat inside the guard
// window after reload, or sessionStorage blocked). Server events pass no context and are unchanged.
export function isRecoverableChunkError(
  event: ScrubbableEvent,
  hint?: { originalException?: unknown },
  ctx?: ChunkRecoveryContext,
): boolean {
  if (!ctx) return false
  if (!hasChunkLoadError(event, hint?.originalException)) return false
  if (ctx.reloading) return true
  return canReload(ctx.path, ctx.storage, ctx.now)
}

export function scrubError<T extends ScrubbableEvent>(
  event: T,
  hint?: { originalException?: unknown },
  chunkCtx?: ChunkRecoveryContext,
): T | null {
  if (isClientError(hint?.originalException) || isConfigState(hint?.originalException) || isRecoverableChunkError(event, hint, chunkCtx)) return null
  return scrubEvent(event)
}

// Sentry JS v11 collects user info, cookies, headers, bodies, query strings and frame variables unless told not to.
export const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { allow: ['user-agent'] },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
} satisfies SentryOptions['dataCollection']

// One sampling and privacy setup for both sides. No replay, no profiling (GlitchTip has neither).
type SentryOptions = NonNullable<Parameters<typeof init>[0]>

export function sentryOptions(env: SentryEnv, dsn: string | undefined): SentryOptions {
  return {
    dsn,
    enabled: !!dsn && env !== 'development',
    environment: env,
    sampleRate: 1,
    tracesSampleRate: 0.1,
    // Classic transactions, so beforeSendTransaction scrubs them (span streaming, v11's default, skips it).
    traceLifecycle: 'static',
    dataCollection: DATA_COLLECTION,
    beforeBreadcrumb: scrubBreadcrumb,
    beforeSend: scrubError,
    beforeSendTransaction: scrubEvent,
  }
}
