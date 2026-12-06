// Browser errors → GlitchTip through its public ingest host. Off unless the deploy names this stack staging or production.
import * as Sentry from '@sentry/nuxt'
import { BROWSER_DSN, sentryEnvironment, sentryOptions } from './shared/utils/observability'

const env = import.meta.dev ? 'development' : sentryEnvironment(useRuntimeConfig().public.sentryEnvironment)

Sentry.init(sentryOptions(env, BROWSER_DSN))
