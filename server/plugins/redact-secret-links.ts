import { format } from 'node:util'

// Secret links (card c133): /join/<token>, /invite/<token>, /share/<token> carry their secret in the path. Nitro's and Nuxt's own
// error handlers log `[request error] … <full URL>` for an unexpected failure, outside any handler we write; every server log
// line goes through here first and has those token segments replaced (scrubTokenPaths, shared/utils/observability.ts).
// Only lines that contain such a path are reformatted; everything else is passed through untouched.
const SECRET_PATH = /\/(?:share|invite|invites|join|reset-password)\//

export default defineNitroPlugin(() => {
  if (import.meta.prerender) return
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      const line = format(...args)
      if (!SECRET_PATH.test(line)) return original(...args)
      original(scrubTokenPaths(line))
    }
  }
})
