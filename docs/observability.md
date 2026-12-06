# Error tracking

Server and browser errors go to GlitchTip (Sentry-compatible) through the official `@sentry/nuxt` SDK.

| Piece | Where |
|---|---|
| Shared rules (environment, privacy, scrubbing, sampling) | `shared/utils/observability.ts` |
| Browser init | `sentry.client.config.ts` (public ingest DSN, a constant: a browser DSN only lets a page send events) |
| Server init | `sentry.server.config.ts` (`SENTRY_DSN` from the deploy's secret store) |
| Module, source maps, release | `nuxt.config.ts` (`sentry:`, `sourcemap.client: 'hidden'`) |
| Build | `Dockerfile.prod` (`SENTRY_RELEASE`, `SENTRY_UPLOAD` build args; `SENTRY_AUTH_TOKEN` as a BuildKit secret) and `.forgejo/workflows/deploy.yml` |
| Offline check | `node scripts/observability-check.ts` (part of `pnpm check`) |

- **Environment:** `NUXT_PUBLIC_SENTRY_ENVIRONMENT`, set per stack in `deployment/compose.template.yaml` (`staging` / `production`). Anything else, a local run, `pnpm dev` and every probe of `pnpm check` is `development`, and development sends nothing. There is no fallback to production.
- **Release:** the commit's first 8 characters (`SENTRY_RELEASE` build arg, since `.git` is not in the image), the same in the SDK and the source map upload, on staging and production alike.
- **Sampling:** every error, 10% of traces (classic transactions, so they are scrubbed too). No session replay, no profiling.
- **Nothing personal:** every Sentry v11 data collection category is off (user info, cookies, bodies, query strings, headers except `user-agent`, frame variables, AI and MCP inputs/outputs). Before sending, URLs lose query string and fragment, share and invite tokens in paths become `[token]` (request, transaction name, span descriptions and attributes), console breadcrumbs are dropped, a user keeps only its internal id.
- **Not errors:** 3xx/4xx answers (signed out, refused, not found) are dropped, including those the access guard throws from middleware.
- **Source maps:** client maps are built hidden, uploaded to GlitchTip, then deleted from `.output/public`: never served. Server maps are uploaded by the Nitro build. The upload needs `SENTRY_AUTH_TOKEN` in the deploy's secret path; it is read before the build, passed only as a build secret and kept out of the running app's environment. Without it the build still passes and skips the upload (frames then show bundled file names); a failed upload (bad token, GlitchTip unreachable) only warns.
- **Check route:** `GET /api/observability-check` throws `observability check (server)` through Nitro's normal error path (500) on staging and locally; production answers 404.
