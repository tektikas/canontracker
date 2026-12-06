// Server errors → GlitchTip. SENTRY_DSN comes from the deploy's secret store; no DSN, or a stack not named staging or
// production (local runs, every probe of pnpm check), sends nothing.
import * as Sentry from '@sentry/nuxt'
import { sentryEnvironment, sentryOptions } from './shared/utils/observability'

const env = import.meta.dev ? 'development' : sentryEnvironment(process.env.NUXT_PUBLIC_SENTRY_ENVIRONMENT)

Sentry.init(sentryOptions(env, process.env.SENTRY_DSN))
