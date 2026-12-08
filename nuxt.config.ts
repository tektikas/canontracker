// https://nuxt.com/docs/api/configuration/nuxt-config
import { HELP_ROUTES } from './app/help/routes'
import { THEME_SCRIPT } from './shared/utils/theme-script'
import { SESSION_MAX_AGE } from './shared/utils/session'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The code the guest demo's template is made by (server/utils/guest.ts templateKey, c196), hashed at build time: every server
// util (auto-imported, so any of them may run in the build), the sample load, shared code, this file and the lockfile. A change
// in any of them builds a new template at the next boot; the sample assets are hashed at run time.
function guestTemplateCode() {
  const root = dirname(fileURLToPath(import.meta.url))
  const files = (p: string): string[] => (statSync(join(root, p)).isDirectory() ? readdirSync(join(root, p)).sort().flatMap(f => files(`${p}/${f}`)) : [p])
  const h = createHash('sha256')
  for (const f of ['server/utils', 'server/api/demo', 'shared', 'nuxt.config.ts', 'pnpm-lock.yaml'].flatMap(files)) h.update(`${f}\0`).update(readFileSync(join(root, f))).update('\0')
  return h.digest('hex')
}

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  // nuxt-auth-utils: sealed httpOnly session cookie; needs NUXT_SESSION_PASSWORD (32+ chars). @sentry/nuxt: errors to GlitchTip
  // (sentry.client.config.ts, sentry.server.config.ts, shared/utils/observability.ts; docs/observability.md).
  modules: ['nuxt-auth-utils', '@sentry/nuxt/module'],
  sentry: {
    sentryUrl: 'https://glitchtip.tektik.tr/',
    org: 'tektik',
    project: 'canontracker',
    // A build secret in CI (deploy.yml); without it the build skips the upload and still passes.
    authToken: process.env.SENTRY_AUTH_TOKEN,
    // The commit's first 8 characters, a build argument (.git is not in the image); the SDK and the upload use the same string.
    release: { name: process.env.SENTRY_RELEASE || undefined, setCommits: false, deploy: false },
    telemetry: false,
    // A failed upload (bad token, GlitchTip unreachable) warns; it never fails the build or the deploy.
    errorHandler: (err: Error) => console.warn(`[sentry] source map upload failed: ${err.message}`),
    // Client maps are built hidden (below), uploaded, then deleted: never served.
    sourcemaps: { filesToDeleteAfterUpload: ['.output/public/**/*.map'] },
  },
  sourcemap: { client: 'hidden' },
  // Lets server utils (audit, scoped queries) read the request's user and project without threading the event through.
  nitro: { experimental: { asyncContext: true } },
  css: ['~/assets/main.css', '~/assets/palettes.css'],
  hooks: {
    // Every page needs an entry in the help table (app/help/routes.ts) and every entry a page: the ? button can't miss one.
    'pages:extend'(pages) {
      const names: string[] = []
      const walk = (list: typeof pages) => list.forEach((p) => { if (p.name) names.push(p.name); walk(p.children ?? []) })
      walk(pages)
      const unmapped = names.filter(n => !(n in HELP_ROUTES))
      const stale = Object.keys(HELP_ROUTES).filter(n => !names.includes(n))
      if (unmapped.length || stale.length) throw new Error(`app/help/routes.ts is out of date. Pages without a help entry: ${unmapped.join(', ') || 'none'}. Entries without a page: ${stale.join(', ') || 'none'}.`)
    },
  },
  app: {
    head: {
      title: 'CanonTracker',
      viewport: 'width=device-width, initial-scale=1, viewport-fit=cover',
      htmlAttrs: { lang: 'en' },
      meta: [
        { name: 'description', content: 'Human-approved, source-cited narrative canon and change impact for anyone building a story world.' },
        { property: 'og:type', content: 'website' },
        { property: 'og:site_name', content: 'CanonTracker' },
        { property: 'og:title', content: 'CanonTracker · A story builder with canon you can cite' },
        { property: 'og:description', content: 'Human-approved, source-cited narrative canon and change impact for anyone building a story world.' },
        { property: 'og:image:width', content: '1200' },
        { property: 'og:image:height', content: '630' },
        { property: 'og:image:type', content: 'image/png' },
        { property: 'og:image:alt', content: 'CanonTracker: story canon, committed in ink.' },
        { name: 'twitter:card', content: 'summary_large_image' },
        { name: 'twitter:title', content: 'CanonTracker · A story builder with canon you can cite' },
        { name: 'twitter:description', content: 'Human-approved, source-cited narrative canon and change impact for anyone building a story world.' },
        { name: 'twitter:image:alt', content: 'CanonTracker: story canon, committed in ink.' },
        // Browser chrome colour per theme: paper by default, plum when the system is dark. A saved choice overrides both (below).
        { name: 'theme-color', content: '#fff8ef', media: '(prefers-color-scheme: light)' },
        { name: 'theme-color', content: '#261c30', media: '(prefers-color-scheme: dark)' },
      ],
      // Apply a saved theme before first paint (see app/composables/theme.ts): data-theme on <html>, and both theme-color tags
      // set to that theme's paper once the head is parsed. No saved choice: CSS follows prefers-color-scheme, light without one.
      script: [{ innerHTML: THEME_SCRIPT }],
      link: [
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Figtree:ital,wght@0,400..700;1,400..700&family=JetBrains+Mono:wght@400;500&family=Literata:ital,opsz,wght@0,7..72,400..700;1,7..72,400..600&display=swap' },
        { rel: 'icon', href: '/favicon.ico', sizes: '16x16 32x32', type: 'image/x-icon' },
        { rel: 'icon', href: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '180x180' },
        { rel: 'manifest', href: '/site.webmanifest' },
      ],
    },
  },
  // Share pages carry a secret in the URL: never cached, indexed or sent on as a referrer.
  routeRules: { '/preview/**': { headers: { 'x-robots-tag': 'noindex, nofollow', 'cache-control': 'no-store' } }, '/share/**': { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } } },
  runtimeConfig: {
    // The sign-in cookie lasts 30 days from the last page load (shared/utils/session.ts); without maxAge it ended with the browser.
    // Max-Age on the cookie, not session.maxAge: h3's maxAge also refuses any session whose first createdAt is older, which signed
    // out long-standing sessions on upgrade (review s1r). The 30-day idle limit is enforced from renewedAt (server/utils/session.ts).
    // sessionHeader false: h3 would also take a sealed session from an x-nuxt-session-session header, which nothing here uses and
    // the idle check (server/middleware/0.session-age.ts) reads only the cookie (review s1r r2).
    session: { password: '', cookie: { sameSite: 'lax', maxAge: SESSION_MAX_AGE }, sessionHeader: false }, // password: NUXT_SESSION_PASSWORD
    // NUXT_PUBLIC_SENTRY_ENVIRONMENT=staging | production, set per stack by the deploy; anything else sends no errors.
    public: { sentryEnvironment: '' },
    modelMode: 'mock', // NUXT_MODEL_MODE=live calls the AI provider (meta still accepted: server/utils/model-mode.ts)
    modelId: 'muse-spark-1.3', // NUXT_MODEL_ID
    imageModelId: 'muse-image-1.0', // NUXT_IMAGE_MODEL_ID
    metaApiKey: '', // NUXT_META_API_KEY, used as stored in pass
    metaBaseUrl: 'https://api.meta.ai/v1', // NUXT_META_BASE_URL
    // Research's web search runs at the provider itself (an OpenAI-compatible gateway may not run the built-in web_search tool):
    // set both to send runs that offer web search there; empty = NUXT_META_BASE_URL and NUXT_META_API_KEY (server/utils/agent.ts).
    searchBaseUrl: '', // NUXT_SEARCH_BASE_URL, e.g. https://api.meta.ai/v1
    searchApiKey: '', // NUXT_SEARCH_API_KEY
    // NUXT_SEARCH_API=aiproxy: research's web search is a function tool the app runs against POST NUXT_META_BASE_URL/search (aiproxy's
    // Brave search, main key); the run's every step goes to the main connection and the two search settings above are unused.
    // Default `responses`: the Responses API's built-in web_search (shared/utils/search-api.ts, server/utils/agent.ts).
    searchApi: 'responses', // NUXT_SEARCH_API
    criticModelId: '', // NUXT_CRITIC_MODEL_ID: the AI critic's model; empty = modelId
    criticEffort: 'low', // NUXT_CRITIC_EFFORT=off | low | high: candidates per AI critic call and per run (server/utils/critic.ts)
    extractReasoningEffort: '', // NUXT_EXTRACT_REASONING_EFFORT=minimal | low | medium | high; empty = low (Muse's own default, high, runs past the timeout on a whole chapter)
    criticReasoningEffort: '', // NUXT_CRITIC_REASONING_EFFORT=minimal | low | medium | high; empty = by NUXT_CRITIC_EFFORT (low: low, flags re-read at medium; high: medium, re-read at high)
    // Muse Voice Transcribe. Base URL and key default to the ones above; mode ENDPOINTING (turns with times) or DIARIZATION.
    transcribeModelId: 'muse-voice-transcribe-1.0', // NUXT_TRANSCRIBE_MODEL_ID
    transcribeMode: 'ENDPOINTING', // NUXT_TRANSCRIBE_MODE
    transcribeBaseUrl: '', // NUXT_TRANSCRIBE_BASE_URL
    transcribeApiKey: '', // NUXT_TRANSCRIBE_API_KEY
    // Transactional e-mail (server/utils/mail.ts). log = write to the server log and .data/mail/, send nothing; smtp = send through the relay below.
    mailMode: 'log', // NUXT_MAIL_MODE=log | smtp
    siteUrl: '', // NUXT_SITE_URL: the origin mail links point at (https://canontracker.com); empty = the request's own origin, localhost only
    smtpHost: '', // NUXT_SMTP_HOST
    smtpPort: '', // NUXT_SMTP_PORT; empty = 465 (tls) or 587 (starttls)
    smtpSecure: 'tls', // NUXT_SMTP_SECURE=tls | starttls | none
    smtpUser: '', // NUXT_SMTP_USER
    smtpPass: '', // NUXT_SMTP_PASS
    smtpAllowPlainAuth: '', // NUXT_SMTP_ALLOW_PLAIN_AUTH=1: AUTH without TLS to a non-loopback host (private overlay network relay only)
    smtpFrom: '', // NUXT_SMTP_FROM, e.g. CanonTracker <hello@canontracker.com>
    // NUXT_SIGNUP_OPEN=false closes self sign-up (server/utils/waitlist.ts): /signup and every "Start free" show the waitlist form,
    // POST /api/auth/signup answers 403 SIGNUP_CLOSED unless it carries a valid invite. Unset, empty or true/1/yes/on = open (dev,
    // checks, self-hosting); any other value is closed, so a typo never reopens production (shared/utils/signup.ts).
    // The compose template sets it per stack: production false, staging true; a value in the env secret wins.
    signupOpen: '',
    transcribeApi: 'meta', // NUXT_TRANSCRIBE_API: meta (/asr/transcribe) | openai (an /audio/transcriptions stand-in, for tests)
    // NUXT_SITE_ADMINS: comma-separated user ids (usr_…, on Settings → Profile; never e-mails) of who may open /admin/settings.
    // Site admin is not a studio role; anyone else gets 404 there. The model ids above are the defaults those settings start from.
    siteAdmins: '',
    // Billing (server/utils/billing.ts), Stripe sandbox or live. The plain STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET names work too.
    // Empty key = payments off: the Plan page says so and Checkout answers 503. NUXT_STRIPE_API_BASE is for scripts/billing-probe.mjs only.
    stripeSecretKey: '', // NUXT_STRIPE_SECRET_KEY
    stripeWebhookSecret: '', // NUXT_STRIPE_WEBHOOK_SECRET: the signing secret of the endpoint that posts to /stripe/webhook
    stripeApiBase: '', // NUXT_STRIPE_API_BASE; empty = https://api.stripe.com
    // NUXT_STRIPE_NAMESPACE: prefixes product ids, lookup keys and the portal configuration's metadata, so environments sharing one
    // Stripe account never touch each other's catalog. Empty = from NUXT_SITE_URL's host (canontracker.com → canontracker_com), else dev.
    stripeNamespace: '',
    guestTemplateCode: guestTemplateCode(), // set by the build (above), not an operator setting
  },
})
