// Proves server error tracking end to end: throws through Nitro's normal error path, so the SDK's own capture reports it.
// Staging and local only; production answers 404 (see docs/observability.md).
export default defineEventHandler(() => {
  if (sentryEnvironment(process.env.NUXT_PUBLIC_SENTRY_ENVIRONMENT) === 'production')
    throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  throw new Error('observability check (server)')
})
