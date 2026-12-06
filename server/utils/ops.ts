import { timingSafeEqual } from 'node:crypto'
import type { H3Event } from 'h3'

// The ops surface: an API (/api/ops/**) and MCP endpoint (/ops/mcp) for the operator's own assistants, in place of any admin page.
// c127 made it a read-only waitlist; c133 added admin invites and account disable/enable (server/utils/admin-users.ts).
// Admin tokens: NUXT_ADMIN_TOKENS (named) and ADMIN_API_TOKEN / CANONTRACKER_ADMIN_TOKEN (shared), parsed in server/utils/admin-tokens.ts.
// None configured: the whole surface answers 404, as if it didn't exist. Tokens and the Authorization header are never logged or echoed.

/** Failed tokens per IP: 10 per 5 min, then 429 for the rest of the window even with the right token. */
const failed = fixedWindow(10, 5 * 60_000, 10_000)
/** Calls with the right token per IP: 120 a minute. */
const calls = fixedWindow(120, 60_000, 10_000)

/** Who called the ops surface: a NUXT_ADMIN_TOKENS name, or "admin token" for the shared one. */
export interface OpsActor { actor: string, named: boolean, ip: string }

/**
 * Called first in every ops handler. 404 when no token is configured; 429 when this IP failed too often (checked before the
 * token, so a right guess after the limit doesn't count) or called too often; 403 NOT_ADMIN for a live project API token (sb_…);
 * 401 for a missing, short or wrong token. Every configured token is compared, in constant time on sha256 of both sides, with no
 * early exit, so the timing says nothing about which entry (if any) matched.
 */
export function requireOpsToken(event: H3Event): OpsActor {
  const { tokens } = adminTokens()
  if (!tokens.length) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Not found.' })
  const ip = clientIp(event)
  const blocked = failed(ip, false)
  if (blocked) {
    setResponseHeader(event, 'retry-after', Math.ceil(blocked / 1000))
    throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many failed attempts. Try again in ${Math.ceil(blocked / 60_000)} min.` })
  }
  const given = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(getRequestHeader(event, 'authorization') ?? '')?.[1] ?? ''
  const mine = tokenDigest(given)
  let match: AdminToken | null = null
  for (const t of tokens) if (timingSafeEqual(mine, t.hash) && !match) match = t
  if (!match) {
    // A live project token is a real credential of the wrong kind: say so (403) rather than count it as a guess.
    if (given.startsWith(TOKEN_PREFIX) && liveProjectToken(given))
      throw createError({ statusCode: 403, statusMessage: 'NOT_ADMIN', message: 'This is a project token. Admin tools need an admin token.', data: { code: 'NOT_ADMIN' } })
    failed(ip)
    setResponseHeader(event, 'www-authenticate', 'Bearer realm="CanonTracker ops"')
    throw createError({ statusCode: 401, statusMessage: 'UNAUTHENTICATED', message: 'Missing or wrong ops token.' })
  }
  const wait = calls(ip)
  if (wait) {
    setResponseHeader(event, 'retry-after', Math.ceil(wait / 1000))
    throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many requests (120 a minute). Try again in ${Math.ceil(wait / 1000)} s.` })
  }
  setResponseHeader(event, 'cache-control', 'no-store')
  return { actor: match.actor, named: match.named, ip }
}

/** An unrevoked project API token whose owner is not disabled. */
const liveProjectToken = (secret: string) => !!useDb().prepare(`select 1 from api_tokens t join users u on u.id = t.user_id
  where t.token_hash = ? and t.revoked_at is null and u.disabled_at is null`).get(hashToken(secret))

// ---------- Waitlist queries for the ops surface (the same rows the Site settings → Waitlist tab shows, read differently) ----------
// A separate set from listWaitlist()/waitlistCsv() in waitlist.ts, which feed the admin tab. Entries here carry has_account
// by mailbox (normaliseEmail, wallet.ts), so a different spelling of an address that has an account still counts.

export interface OpsWaitlistEntry { email: string, name: string | null, studio: string | null, created_at: string, last_seen_at: string, requests: number, has_account: boolean }
export interface OpsWaitlistQuery { since?: unknown, q?: unknown, limit?: unknown, cursor?: unknown }

const bad = (message: string) => createError({ statusCode: 400, statusMessage: 'BAD_INPUT', message })
export const OPS_PAGE = { default: 50, max: 200 }

/** since (an ISO date or date-time) and q (≤ 200 characters, matched in e-mail, name and studio) as SQL. Throws 400 on bad input. */
function filter(o: OpsWaitlistQuery) {
  const where: string[] = []
  const args: string[] = []
  if (o.since !== undefined && o.since !== null && o.since !== '') {
    const t = typeof o.since === 'string' && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(o.since.trim()) ? Date.parse(o.since.trim()) : Number.NaN
    if (Number.isNaN(t)) throw bad('since must be an ISO date like 2026-12-01 or 2026-12-01T09:00:00Z.')
    where.push('w.created_at >= ?')
    args.push(new Date(t).toISOString())
  }
  if (o.q !== undefined && o.q !== null && o.q !== '') {
    if (typeof o.q !== 'string' || o.q.length > 200) throw bad('q must be text of at most 200 characters.')
    const like = `%${o.q.trim().toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%`
    where.push(`(lower(w.email) like ? escape '\\' or lower(coalesce(w.name, '')) like ? escape '\\' or lower(coalesce(w.studio, '')) like ? escape '\\')`)
    args.push(like, like, like)
  }
  return { sql: where.length ? `where ${where.join(' and ')}` : '', args }
}

/** Keys of every account's address, to flag entries that have an account by now (whatever spelling they used). */
function accountKeys() {
  return new Set((useDb().prepare('select email from users').all() as { email: string }[]).map(u => normaliseEmail(u.email)))
}

type Row = Omit<OpsWaitlistEntry, 'has_account'> & { mailbox: string, rowid: number }
const COLUMNS = 'w.rowid, w.email, w.mailbox, w.name, w.studio, w.created_at, w.last_seen_at, w.requests'
const toEntry = (keys: Set<string>) => ({ rowid: _r, mailbox, ...r }: Row): OpsWaitlistEntry => ({ ...r, has_account: keys.has(mailbox) })

/** Newest first, a page at a time: `cursor` is the previous page's next_cursor (null on the last page). */
export function listOpsWaitlist(o: OpsWaitlistQuery): { entries: OpsWaitlistEntry[], next_cursor: string | null } {
  const f = filter(o)
  const limit = o.limit === undefined || o.limit === null || o.limit === '' ? OPS_PAGE.default : Number(o.limit)
  if (!Number.isInteger(limit) || limit < 1 || limit > OPS_PAGE.max) throw bad(`limit must be a whole number from 1 to ${OPS_PAGE.max}.`)
  const where = [f.sql]
  const args: (string | number)[] = [...f.args]
  if (o.cursor !== undefined && o.cursor !== null && o.cursor !== '') {
    let after: [string, number] | null = null
    try {
      const v = typeof o.cursor === 'string' ? JSON.parse(Buffer.from(o.cursor, 'base64url').toString('utf8')) : null
      if (Array.isArray(v) && typeof v[0] === 'string' && Number.isInteger(v[1])) after = [v[0], v[1]]
    } catch {}
    if (!after) throw bad('cursor is not one this API returned. Start again without it.')
    where.push(`${f.sql ? 'and' : 'where'} (w.created_at < ? or (w.created_at = ? and w.rowid < ?))`)
    args.push(after[0], after[0], after[1])
  }
  const rows = useDb().prepare(`select ${COLUMNS} from waitlist w ${where.join(' ')} order by w.created_at desc, w.rowid desc limit ?`)
    .all(...args, limit + 1) as unknown as Row[]
  const more = rows.length > limit
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const keys = accountKeys()
  return { entries: page.map(toEntry(keys)), next_cursor: more && last ? Buffer.from(JSON.stringify([last.created_at, last.rowid])).toString('base64url') : null }
}

export function countOpsWaitlist(o: OpsWaitlistQuery): number {
  const f = filter(o)
  return (useDb().prepare(`select count(*) n from waitlist w ${f.sql}`).get(...f.args) as { n: number }).n
}

export const OPS_CSV_HEAD = ['email', 'name', 'studio', 'created_at', 'last_seen_at', 'requests', 'has_account']

/** Every matching entry, newest first, as CSV (header line, CRLF). */
export function opsWaitlistCsv(o: OpsWaitlistQuery) {
  const f = filter(o)
  const keys = accountKeys()
  const rows = (useDb().prepare(`select ${COLUMNS} from waitlist w ${f.sql} order by w.created_at desc, w.rowid desc`).all(...f.args) as unknown as Row[]).map(toEntry(keys))
  const lines = rows.map(e => [e.email, e.name, e.studio, e.created_at, e.last_seen_at, e.requests, e.has_account ? 'yes' : 'no'].map(csvCell).join(','))
  return { csv: `${[OPS_CSV_HEAD.join(','), ...lines].join('\r\n')}\r\n`, rows: rows.length }
}
