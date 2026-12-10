// Browser errors → GlitchTip through its public ingest host. Off unless the deploy names this stack staging or production.
import * as Sentry from '@sentry/nuxt'
import { chunkErrorPath, isChunkReloadPending } from './shared/utils/chunk-reload'
import { BROWSER_DSN, scrubError, sentryEnvironment, sentryOptions } from './shared/utils/observability'

const config = useRuntimeConfig()
const env = import.meta.dev ? 'development' : sentryEnvironment(config.public.sentryEnvironment)
const dsn = (typeof config.public.sentryDsn === 'string' && config.public.sentryDsn.trim()) || BROWSER_DSN

Sentry.init({
  ...sentryOptions(env, dsn),
  beforeSend: (event, hint) => scrubError(event, hint, {
    path: chunkErrorPath(config.app.baseURL, `${window.location.pathname}${window.location.search}`),
    reloading: isChunkReloadPending(),
  }),
})
