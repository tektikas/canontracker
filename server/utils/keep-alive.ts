import { isError, type H3Event } from 'h3'
import { apiSentence } from '../../shared/utils/error-text'
import { isConfigState } from '../../shared/utils/observability'
import { plainOf } from './operator-text'

// Keep a long JSON response alive through reverse proxies (Cloudflare closes silent connections after ~100 s) by writing
// leading JSON whitespace immediately and every 10 s until the work finishes. The work stays inside the request handler so
// Nitro's asyncContext (access(), pid(), audit) stays intact, and a dropped client connection never stops the work.
export const KEEP_ALIVE_MS = 10_000

export async function keepAliveJson<T>(
  event: H3Event,
  work: () => Promise<T>,
  onError: (message: string, err: unknown) => unknown,
  intervalMs = KEEP_ALIVE_MS,
): Promise<void> {
  const res = event.node.res
  let closed = res.destroyed || res.writableEnded
  let timer: ReturnType<typeof setInterval> | null = null
  const markClosed = () => {
    closed = true
    if (timer) { clearInterval(timer); timer = null }
  }
  res.on('close', markClosed)
  res.on('error', markClosed)

  if (!closed) {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    })
    try { res.write(' ') } catch { markClosed() }
  }
  if (!closed) {
    timer = setInterval(() => {
      if (closed || res.destroyed || res.writableEnded) { markClosed(); return }
      try { res.write(' ') } catch { markClosed() }
    }, intervalMs)
  }

  let body: unknown
  try {
    body = await work()
  } catch (e) {
    const h3 = isError(e) && !e.unhandled ? e : null
    if (!h3 || h3.statusCode >= 500) {
      if (!isConfigState(e)) console.error(`[keep-alive] ${event.method} ${event.path} failed:`, e)
      try { useNitroApp().captureError?.(e instanceof Error ? e : new Error(String(e)), { event }) } catch { /* reporting must not change the answer */ }
    }
    const sentence = h3
      ? apiSentence({ message: plainOf(h3), statusMessage: h3.statusMessage }) ?? `The server didn’t respond (${h3.statusCode}).`
      : 'Something went wrong.'
    body = onError(sentence, e)
  } finally {
    if (timer) { clearInterval(timer); timer = null }
    res.off('close', markClosed)
  }

  if (!closed && !res.destroyed && !res.writableEnded) {
    try { res.end(JSON.stringify(body)) } catch { /* client dropped while ending */ }
  }
}
