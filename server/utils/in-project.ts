import type { Access } from './access'

// Runs fn inside a project the way a request does (access(), pid(), audit()), also where there is no request (the guest template
// built at start-up) or past the request that started it (a review re-run: server/utils/rerun-review.ts). Nitro's request context is
// unctx's 'nitro-app' AsyncLocalStorage (asyncContext in nuxt.config.ts); that key is Nitro internals, not public API: after a Nitro
// upgrade, check Try the demo and the re-run probe. `context`: more of event.context (sampleReplay for the guest template).
export function runInProject<T>(a: Access, fn: () => Promise<T> | T, context: Record<string, unknown> = {}): Promise<T> {
  const nitro = (globalThis as unknown as { __unctx__: { get(key: string): { callAsync(ctx: unknown, fn: () => unknown): Promise<unknown> } } }).__unctx__.get('nitro-app')
  return nitro.callAsync({ event: { context: { ...context, access: a } } }, fn) as Promise<T>
}
