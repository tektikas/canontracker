import { createHash } from 'node:crypto'

// The ops surface's admin tokens (server/utils/ops.ts), read from the environment. No Nitro auto-imports here, so
// scripts/admin-tokens-check.ts can load this file directly with Node.
//   NUXT_ADMIN_TOKENS  named tokens, `name=token` entries separated by commas or newlines; the name (a-z 0-9 _ -, ≤ 32, lower-cased)
//                      is the actor in admin_audit and the inviter in mail; the token is 32+ characters.
//   ADMIN_API_TOKEN, else CANONTRACKER_ADMIN_TOKEN  one shared token (32+), actor "admin token". An ADMIN_API_TOKEN that is set but
//                      too short is skipped with a warning, and CANONTRACKER_ADMIN_TOKEN is used if it qualifies.
// Warnings name an entry's position or name and the variable, never a token's value.

export const OPS_TOKEN_MIN = 32
export const SHARED_ACTOR = 'admin token'
export interface AdminToken { actor: string, named: boolean, hash: Buffer }

export const tokenDigest = (s: string) => createHash('sha256').update(s, 'utf8').digest()

/** Every configured admin token, plus one warning per ignored entry or skipped shared variable. Cheap; read on every call. */
export function adminTokens(env: Record<string, string | undefined> = process.env): { tokens: AdminToken[], warnings: string[] } {
  const tokens: AdminToken[] = []
  const warnings: string[] = []
  const names = new Set<string>()
  const entries = String(env.NUXT_ADMIN_TOKENS ?? '').split(/[,\r\n]+/).map(e => e.trim()).filter(Boolean)
  entries.forEach((entry, i) => {
    const at = entry.indexOf('=')
    const name = at > 0 ? entry.slice(0, at).trim().toLowerCase() : ''
    const token = at > 0 ? entry.slice(at + 1).trim() : ''
    const valid = /^[a-z0-9_-]{1,32}$/.test(name)
    const where = `NUXT_ADMIN_TOKENS ${valid ? `"${name}"` : `entry ${i + 1}`}`
    if (!valid) warnings.push(`${where} is not name=token with a name of a-z, 0-9, _ or - (at most 32); ignored`)
    else if (token.length < OPS_TOKEN_MIN) warnings.push(`${where}: the token is shorter than ${OPS_TOKEN_MIN} characters; ignored`)
    else if (names.has(name)) warnings.push(`${where} is listed twice; only the first counts`)
    else { names.add(name); tokens.push({ actor: name, named: true, hash: tokenDigest(token) }) }
  })
  const api = String(env.ADMIN_API_TOKEN ?? '').trim()
  const legacy = String(env.CANONTRACKER_ADMIN_TOKEN ?? '').trim()
  let shared = ''
  if (api.length >= OPS_TOKEN_MIN) shared = api
  else {
    if (legacy && legacy.length < OPS_TOKEN_MIN) warnings.push(`CANONTRACKER_ADMIN_TOKEN is shorter than ${OPS_TOKEN_MIN} characters; ignored`)
    if (legacy.length >= OPS_TOKEN_MIN) shared = legacy
    if (api) warnings.push(`ADMIN_API_TOKEN is shorter than ${OPS_TOKEN_MIN} characters; ${shared ? 'using CANONTRACKER_ADMIN_TOKEN' : 'no shared token'}`)
  }
  if (shared) tokens.push({ actor: SHARED_ACTOR, named: false, hash: tokenDigest(shared) })
  return { tokens, warnings }
}
