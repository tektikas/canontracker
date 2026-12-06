/**
 * NUXT_SIGNUP_OPEN as a switch (card c125, strict since c130). Unset or empty = open (dev, checks, self-hosting); true / 1 / yes /
 * on (any case, spaces ignored) = open; ANY other value = closed, so a typo ("flase", "closed", "of") never reopens production.
 */
const OPEN = new Set(['', 'true', '1', 'yes', 'on'])
export const signupIsOpen = (value: unknown) => OPEN.has(String(value ?? '').trim().toLowerCase())

/**
 * The switch as the server sees it. The raw environment variable wins over runtimeConfig, because Nuxt parses env values first
 * ("null" or "undefined" would become empty and read as open); runtimeConfig.signupOpen covers a value set any other way.
 * Server side only (the browser gets the answer in the payload, plugins/signup.server.ts).
 */
export const signupSwitch = (configured: unknown) => {
  const raw = typeof process !== 'undefined' ? process.env?.NUXT_SIGNUP_OPEN : undefined
  return signupIsOpen(raw !== undefined ? raw : configured)
}
