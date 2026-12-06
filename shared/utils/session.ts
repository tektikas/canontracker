// How long a sign-in lasts (5 Dec 2026, prod: people were signed out every time they closed the browser or the phone dropped
// the app). nuxt-auth-utils sets no maxAge, so h3 wrote the session cookie without an expiry: a browser-session cookie. Now the
// cookie carries Max-Age = SESSION_MAX_AGE on every write (runtimeConfig.session.cookie.maxAge, NOT session.maxAge: h3's maxAge
// also refuses a session whose first createdAt is older than that, and h3 never moves createdAt, so long-standing sessions were
// signed out on upgrade; review s1r). /api/me renews it (server/utils/session.ts renewSession) at most once per
// SESSION_RENEW_AFTER, and a session not renewed for SESSION_MAX_AGE is signed out on the server too
// (server/middleware/0.session-age.ts). A deploy keeps everyone signed in while NUXT_SESSION_PASSWORD stays the same (the seal's
// key). Probe: scripts/session-probe.mjs. nuxt.config.ts imports this file: relative imports only, no aliases.
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60 // seconds
export const SESSION_RENEW_AFTER = 24 * 60 * 60 // seconds
