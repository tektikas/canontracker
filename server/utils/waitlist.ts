import type { H3Event } from 'h3'

// Self sign-up switch and the waitlist (card c125). CanonTracker isn't open to everyone yet: with NUXT_SIGNUP_OPEN=false,
// POST /api/auth/signup refuses (403 SIGNUP_CLOSED) unless it carries a valid invite, and every sign-up entry in the app shows
// the waitlist form instead (POST /api/public/waitlist). Sign-in, invites, Try the demo and e-mail confirmation stay open.
// Unset, empty or true/1/yes/on = open: dev, `pnpm check` and self-hosting behave as before; any other value is closed
// (shared/utils/signup.ts), so a typo never reopens production. deployment/compose.template.yaml sets it per stack.

export const signupOpen = (): boolean => signupSwitch(useRuntimeConfig().signupOpen)

export const SIGNUP_CLOSED = 'CanonTracker isn’t open for new accounts yet. Join the waitlist and we’ll e-mail you when it opens. Invited by a studio? Open your invite link.'

/** 403 while sign-up is closed. Called before the sign-up rate limit counts the attempt. */
export function assertSignupOpen() {
  if (!signupOpen()) throw createError({ statusCode: 403, statusMessage: 'SIGNUP_CLOSED', message: SIGNUP_CLOSED, data: { code: 'SIGNUP_CLOSED' } })
}

/** One confirmation mail per mailbox per this window; a request inside it is answered the same, without a mail. */
export const WAITLIST_RESEND_MS = 10 * 60_000
/** Waitlist confirmation mails per hour, all addresses together, per process. Over it entries are still stored, without a mail. */
export const WAITLIST_MAILS_PER_HOUR = 100
const mailsSent = fixedWindow(WAITLIST_MAILS_PER_HOUR, 3_600_000, 1)
/** Waitlist requests per IP (any address, valid or not): bounds list spam and keeps the form from relaying mail. */
const perIp = fixedWindow(10, 600_000, 10_000)

// Which page the form was on: /signup while closed, or /waitlist.
const SOURCES = new Set(['signup', 'waitlist'])

/**
 * POST /api/public/waitlist { email, name?, studio?, source? }. The same `{ ok: true }` for a new address, a repeat and an
 * address that already has an account, so nobody learns who is on the list or has an account. One row per mailbox
 * (normaliseEmail, the trial's rule: victim+1@ and v.ictim@gmail are victim@'s row): a repeat keeps the first address and
 * created_at, fills a blank name or studio, and counts. At most one mail per mailbox per WAITLIST_RESEND_MS and
 * WAITLIST_MAILS_PER_HOUR in all, decided and recorded in one synchronous block so parallel requests can't send more; the mail
 * goes to the row's first address and carries nothing the visitor typed. It is sent after the answer is decided and never
 * delays or changes it.
 */
export async function joinWaitlist(event: H3Event) {
  const wait = perIp(clientIp(event))
  if (wait) throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Too many requests from this network. Try again in ${Math.ceil(wait / 60_000)} min.` })
  const body = await readObject<{ email?: string, name?: string, studio?: string, source?: string }>(event)
  const email = cleanEmail(body.email)
  const name = optText(body.name, 'Name', 80).replace(/\s+/g, ' ')
  const studio = optText(body.studio, 'Studio', 120).replace(/\s+/g, ' ')
  const source = typeof body.source === 'string' && SOURCES.has(body.source) ? body.source : 'waitlist'
  const db = useDb()
  const at = now()
  const due = new Date(Date.now() - WAITLIST_RESEND_MS).toISOString()
  const mailbox = normaliseEmail(email)
  db.prepare(`insert into waitlist (id, email, mailbox, name, studio, source, created_at, last_seen_at) values (?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(mailbox) do update set last_seen_at = excluded.last_seen_at, requests = requests + 1,
      name = coalesce(nullif(name, ''), excluded.name), studio = coalesce(nullif(studio, ''), excluded.studio)`)
    .run(newId('wl'), email, mailbox, name || null, studio || null, source, at, at)
  // No real mailbox (*.invalid) or the hourly cap reached: stored, no mail, mailed_at untouched (a later request may still mail).
  if (!hasMailbox({ email }) || mailsSent('all', false)) return { ok: true }
  // Claim the mail: only one request per window gets a row back, however many arrive at once (no await before the count).
  const claim = db.prepare('update waitlist set mailed_at = ? where mailbox = ? and (mailed_at is null or mailed_at <= ?) returning email').get(at, mailbox, due) as { email: string } | undefined
  if (claim) {
    mailsSent('all')
    void sendWaitlistConfirm(event, claim.email)
  }
  return { ok: true }
}

export interface WaitlistEntry { email: string, name: string | null, studio: string | null, source: string | null, created_at: string, last_seen_at: string, requests: number, mailed_at: string | null, has_account: boolean }

/** Site admins (GET /api/admin/waitlist): every entry, newest first, and whether the address has an account by now. */
export function listWaitlist(): { total: number, entries: WaitlistEntry[] } {
  const rows = useDb().prepare(`select w.email, w.name, w.studio, w.source, w.created_at, w.last_seen_at, w.requests, w.mailed_at,
      exists(select 1 from users u where u.email = w.email) has_account
    from waitlist w order by w.created_at desc, w.rowid desc`).all() as (Omit<WaitlistEntry, 'has_account'> & { has_account: number })[]
  return { total: rows.length, entries: rows.map(r => ({ ...r, has_account: !!r.has_account })) }
}

export const csvCell = (v: unknown) => {
  let s = v == null ? '' : String(v)
  // A spreadsheet runs a cell that starts with = + - @ (or a tab/CR) as a formula: quote it as text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}

export function waitlistCsv(entries: WaitlistEntry[]) {
  const head = ['email', 'name', 'studio', 'source', 'joined', 'last_request', 'requests', 'has_account']
  const lines = entries.map(e => [e.email, e.name, e.studio, e.source, e.created_at, e.last_seen_at, e.requests, e.has_account ? 'yes' : 'no'].map(csvCell).join(','))
  return `${[head.join(','), ...lines].join('\r\n')}\r\n`
}
