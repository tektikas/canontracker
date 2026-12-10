// Shared stale-bundle chunk-error reload guard (c216, c216b).
// Used by app/plugins/chunk-reload.client.ts (reload once without looping) and shared/utils/observability.ts /
// sentry.client.config.ts (drop chunk-load errors from GlitchTip when recovery is going to happen or succeeded on retry).
export const RELOAD_KEY = 'nuxt:reload'
export const RELOAD_TTL_MS = 30_000

const PROBE_KEY = '__ct_chunk_reload__'

export const CHUNK_ERROR_MESSAGES = [
  'Failed to fetch dynamically imported module',
  'Importing a module script failed',
  'error loading dynamically imported module',
  'Unable to preload CSS',
] as const

export interface ReloadGuard {
  path?: unknown
  expires?: unknown
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function targetPath(baseURL: string, fullPath: string): string {
  const withoutHash = fullPath.split('#')[0] || '/'
  const base = baseURL.replace(/\/+$/, '')
  return `${base}/${withoutHash.replace(/^\/+/, '')}`
}

function errorMessageOf(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message?: unknown }).message ?? '')
  }
  return ''
}

export function isCssPreloadError(error: unknown): boolean {
  return errorMessageOf(error).includes('Unable to preload CSS')
}

export function isChunkLoadError(error: unknown): boolean {
  const message = errorMessageOf(error)
  return Boolean(message) && CHUNK_ERROR_MESSAGES.some(shape => message.includes(shape))
}

export function canReload(path: string, storage?: StorageLike, now = Date.now()): boolean {
  try {
    const store = storage ?? globalThis.sessionStorage
    if (!store) return false
    const raw = store.getItem(RELOAD_KEY)
    if (raw) {
      const entry = JSON.parse(raw) as ReloadGuard
      if (entry?.path === path && typeof entry.expires === 'number' && entry.expires > now) {
        return false
      }
    }
    // Verify sessionStorage is writable before reloading: reloadNuxtApp swallows storage write errors,
    // which would otherwise loop when sessionStorage is blocked.
    store.setItem(PROBE_KEY, '1')
    store.removeItem(PROBE_KEY)
    return true
  } catch {
    return false
  }
}

// Per-document state shared between the reload plugin and client Sentry beforeSend:
// - reloadingThisPage: set when THIS document just initiated a chunk reload (reloadNuxtApp writes nuxt:reload
//   synchronously before navigation tears down the page, so beforeSend must still know this tab is recovering).
// - failedChunkPath: set when a chunk error could not trigger a reload for a target path (e.g. navigating to a
//   route whose guard is already active), so beforeSend checks that path's guard rather than the origin route's.
let reloadingThisPage = false
let failedChunkPath: string | null = null

export function markChunkReloading(): void {
  reloadingThisPage = true
}

export function isChunkReloadPending(): boolean {
  return reloadingThisPage
}

export function markChunkReloadFailed(path: string): void {
  failedChunkPath = path
}

export function clearChunkReloadFailed(): void {
  failedChunkPath = null
}

export function chunkErrorPath(baseURL: string, fallbackFullPath: string): string {
  return failedChunkPath ?? targetPath(baseURL, fallbackFullPath)
}
