// Recover once when a stale-bundle chunk fails outside Vue Router's built-in error path (a lazy component,
// defineAsyncComponent, dynamic import(), or a CSS preload error that Nuxt's core listener prevents from reaching
// router.onError). Navigation JS chunk errors stay with Nuxt's built-in chunk-reload plugin so we never duplicate
// or race its handling. Shares Nuxt's `nuxt:reload` sessionStorage guard (keyed on the target path with a TTL
// window): a repeat chunk error within the window is left to fail normally so a missing chunk can never loop.
import {
  RELOAD_TTL_MS,
  canReload,
  clearChunkReloadFailed,
  isCssPreloadError,
  markChunkReloadFailed,
  markChunkReloading,
  targetPath,
} from '#shared/utils/chunk-reload'

export default defineNuxtPlugin({
  name: 'app:chunk-reload',
  setup(nuxtApp) {
    const router = useRouter()
    const config = useRuntimeConfig()
    let navigatingTo: string | null = null
    let reloading = false
    const seen = new Set<unknown>()
    const preventFor = new Set<unknown>()
    const routerHandled = new Set<unknown>()

    router.beforeEach((to) => {
      navigatingTo = to.fullPath
      clearChunkReloadFailed()
    })
    router.afterEach(() => {
      navigatingTo = null
      clearChunkReloadFailed()
    })
    router.onError((error) => {
      routerHandled.add(error)
      setTimeout(() => routerHandled.delete(error), 100)
      navigatingTo = null
    })

    function reloadOnce(destination: string): boolean {
      if (reloading) return true
      const path = targetPath(config.app.baseURL, destination)
      if (!canReload(path)) {
        markChunkReloadFailed(path)
        return false
      }
      reloading = true
      markChunkReloading()
      reloadNuxtApp({ path, persistState: true, ttl: RELOAD_TTL_MS })
      return true
    }

    function handleChunkError(error: unknown): boolean {
      if (seen.has(error)) return preventFor.has(error)
      seen.add(error)
      setTimeout(() => {
        seen.delete(error)
        preventFor.delete(error)
      }, 0)

      if (reloading) {
        preventFor.add(error)
        return true
      }

      const inNavigation = navigatingTo
      // During client-side navigation, let Nuxt's built-in chunk-reload plugin handle JS chunk errors via
      // router.onError; only step in immediately for CSS preload errors (which Nuxt prevents from reaching
      // router.onError) or if a non-route dynamic import failed during navigation without hitting router.onError.
      if (inNavigation !== null && !isCssPreloadError(error)) {
        const fallbackTarget = inNavigation
        const path = targetPath(config.app.baseURL, fallbackTarget)
        if (canReload(path)) markChunkReloading()
        else markChunkReloadFailed(path)
        setTimeout(() => {
          if (!routerHandled.has(error)) reloadOnce(fallbackTarget)
        }, 0)
        return false
      }

      const destination = inNavigation ?? `${window.location.pathname}${window.location.search}`
      if (reloadOnce(destination)) {
        preventFor.add(error)
        return true
      }
      return false
    }

    nuxtApp.hook('app:chunkError', ({ error }) => {
      handleChunkError(error)
    })

    window.addEventListener('vite:preloadError', (event) => {
      const payload = (event as Event & { payload?: unknown }).payload
      if (handleChunkError(payload)) event.preventDefault()
    })
  },
})
