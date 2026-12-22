import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import { plainAuthAllowed, sendSmtp } from './smtp'

// Transactional e-mail. Every customer-facing message is the branded HTML layout (server/assets/mail/layout.html) plus a plain-text
// part, never bare text. NUXT_MAIL_MODE=log (default) writes the message to the server log and `.data/mail/` and sends nothing;
// `smtp` sends through NUXT_SMTP_*. Guests and the hidden template users never get mail.

export const VERIFY_TTL_MS = 48 * 3_600_000
export const VERIFY_SENDS_PER_HOUR = 3
const SEND_WAIT_MS = 8000

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!)
const hashMailToken = (t: string) => createHash('sha256').update(t).digest('hex')

export interface Rendered { subject: string, text: string, html: string }

async function layout() {
  const raw = await useStorage('assets:server').getItem<string | Uint8Array>('mail:layout.html')
  if (raw === null || raw === undefined) throw new Error('mail layout missing')
  return typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')
}

/** Fills the shared layout. `content` is trusted HTML built by the caller with esc() on every value. */
async function wrap(o: { title: string, preheader: string, content: string, footer: string, site: string }) {
  const host = new URL(o.site).host
  return (await layout())
    .replaceAll('{{title}}', () => esc(o.title)).replaceAll('{{preheader}}', () => esc(o.preheader)).replaceAll('{{footer}}', () => o.footer)
    .replaceAll('{{siteLabel}}', () => esc(host)).replaceAll('{{site}}', () => esc(o.site)).replace('{{content}}', () => o.content)
}

const P = 'margin:0 0 16px 0;font-size:16px;line-height:24px;'
// The landing's marigold pill: as wide as its label, full width on phones (layout.html, .btn-table).
const button = (href: string, label: string) => `<table role="presentation" class="btn-table" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px 0;"><tr>
<td class="btn-cell" align="center" bgcolor="#f7b52c" style="background-color:#f7b52c;border:1px solid #d9980f;border-radius:999px;"><a href="${esc(href)}" style="display:inline-block;padding:14px 28px;font-family:Figtree,'Helvetica Neue',Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;color:#261c30;text-decoration:none;border-radius:999px;">${esc(label)}</a></td></tr></table>`

const TRIAL_LINE = 'On the Free plan, confirming turns on your free monthly AI.'

export async function renderVerifyEmail(o: { name: string, link: string, site: string, changed: boolean }): Promise<Rendered> {
  const first = o.name.trim().split(/\s+/)[0] || 'there'
  const subject = o.changed ? 'Confirm your new e-mail for CanonTracker' : 'Confirm your e-mail for CanonTracker'
  const lead = o.changed ? 'You changed the e-mail on your CanonTracker account. Confirm this address and you’re set.' : 'Thanks for signing up. One click confirms this address.'
  const content = `<h1 class="ink" style="margin:0 0 16px 0;font-family:Literata,Georgia,'Times New Roman',serif;font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.3px;color:#261c30;">Confirm your e-mail</h1>
<p class="ink" style="${P}color:#261c30;">Hi ${esc(first)},</p>
<p class="muted" style="${P}color:#594d66;">${esc(lead)}</p>
<p class="muted" style="${P}color:#594d66;">${esc(TRIAL_LINE)}</p>
${button(o.link, 'Confirm e-mail')}
<p class="muted" style="${P}font-size:14px;line-height:21px;color:#594d66;">The link works once and expires in 48 hours. You can open it on any device; you don’t need to be logged in.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="rule" style="border-top:1px solid #ead8c1;font-size:0;line-height:0;height:1px;">&nbsp;</td></tr></table>
<p class="faint" style="margin:16px 0 6px 0;font-size:13px;line-height:19px;color:#6b5f75;">Button not working? Paste this link into your browser:</p>
<p class="faint" style="margin:0;font-size:13px;line-height:19px;word-break:break-all;color:#6b5f75;"><a href="${esc(o.link)}" style="color:#865500;">${esc(o.link)}</a></p>`
  const html = await wrap({
    title: subject, preheader: 'One click confirms this address.', content, site: o.site,
    footer: 'You got this because this address was used for a CanonTracker account. If that wasn’t you, ignore this message and nothing happens.',
  })
  const text = `Hi ${first},\n\n${lead}\n${TRIAL_LINE}\n\nConfirm your e-mail: ${o.link}\n\nThe link works once and expires in 48 hours. You can open it on any device.\n\nIf this address wasn't used for a CanonTracker account, ignore this message and nothing happens.\n\nCanonTracker · ${o.site}\n`
  return { subject, text, html }
}

/**
 * The waitlist's confirmation (server/utils/waitlist.ts): the address is on the list, nothing else happens. No link to click.
 * Fixed text only: anyone can type any address and name into the form, so nothing they typed ever appears in this mail.
 */
export async function renderWaitlistConfirm(o: { site: string }): Promise<Rendered> {
  const subject = 'You’re on the CanonTracker waitlist'
  const lead = 'Thanks for your interest in CanonTracker. We’re opening sign-up a few studios at a time, and we’ll e-mail this address when you can create your account.'
  const demo = 'Want a look before then? Open the demo from our home page. It needs no account.'
  const use = 'We use this address only to tell you when CanonTracker opens.'
  const content = `<h1 class="ink" style="margin:0 0 16px 0;font-family:Literata,Georgia,'Times New Roman',serif;font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.3px;color:#261c30;">You’re on the list</h1>
<p class="ink" style="${P}color:#261c30;">Hi,</p>
<p class="muted" style="${P}color:#594d66;">${esc(lead)}</p>
<p class="muted" style="${P}color:#594d66;">${esc(demo)}</p>
${button(`${o.site}/`, 'Visit CanonTracker')}
<p class="muted" style="${P}font-size:14px;line-height:21px;color:#594d66;">${esc(use)}</p>`
  const html = await wrap({
    title: subject, preheader: 'We’ll e-mail you when CanonTracker opens.', content, site: o.site,
    footer: 'You got this because this address was left on the CanonTracker waitlist. If that wasn’t you, ignore this message.',
  })
  const text = `Hi,\n\n${lead}\n\n${demo}\n${o.site}/\n\n${use}\n\nIf this address wasn't left on the CanonTracker waitlist by you, ignore this message.\n\nCanonTracker · ${o.site}\n`
  return { subject, text, html }
}

/** Mails the waitlist confirmation. The caller decides whether it is due (server/utils/waitlist.ts: per mailbox and per hour). */
export async function sendWaitlistConfirm(event: H3Event, to: string): Promise<'sent' | 'none' | 'failed'> {
  if (!hasMailbox({ email: to })) return 'none'
  let site: string
  try { site = siteOrigin(event) } catch (e) { console.error('[mail]', e instanceof Error ? e.message : e); return 'failed' }
  const delivery = renderWaitlistConfirm({ site })
    .then(rendered => deliver(to, rendered, { purpose: 'waitlist' }))
    .then(() => 'sent' as const, (e) => { console.error('[mail] waitlist mail not sent:', e instanceof Error ? e.message : e); return 'failed' as const })
  return Promise.race([delivery, new Promise<'sent'>(res => setTimeout(() => res('sent'), SEND_WAIT_MS).unref())])
}

/** Guests and the guest template's users have no real mailbox (`*.invalid`). */
export const hasMailbox = (u: { email: string, guest?: number | boolean | null }) => !u.guest && !u.email.toLowerCase().endsWith('.invalid')

const ROLE_WORD: Record<string, string> = { viewer: 'viewer', editor: 'editor', admin: 'admin', owner: 'owner' }
/** "Umur" for a NUXT_ADMIN_TOKENS name, "The CanonTracker team" for the shared token (server/utils/ops.ts). */
export const inviterName = (actor: { actor: string, named: boolean }) => (actor.named ? actor.actor.charAt(0).toUpperCase() + actor.actor.slice(1) : 'The CanonTracker team')

/**
 * An operator's invite (server/utils/admin-users.ts): a new account for this address, set up by the person through the link.
 * `studio` is the existing studio's name, or the new studio's with `newStudio`. `expires` is an ISO time.
 */
export async function renderAdminInvite(o: { name: string | null, inviter: string, studio: string, newStudio: boolean, role: string, link: string, expires: string, site: string }): Promise<Rendered> {
  const shared = o.inviter === 'The CanonTracker team'
  const subject = shared ? 'You’re invited to CanonTracker' : `${o.inviter} invited you to CanonTracker`
  const first = o.name?.trim().split(/\s+/)[0] || ''
  const hi = first ? `Hi ${first},` : 'Hi,'
  const role = ROLE_WORD[o.role] ?? o.role
  const lead = o.newStudio
    ? `${o.inviter} invited you to CanonTracker, where story teams keep their canon tied to its sources. Your new studio, ${o.studio}, is ready.`
    : `${o.inviter} invited you to join ${o.studio} on CanonTracker, where story teams keep their canon tied to its sources. Your role: ${role}.`
  const expires = new Date(o.expires).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  const how = 'Set a password and your account is ready. This link also confirms your e-mail.'
  const ask = shared ? 'us' : o.inviter
  const content = `<h1 class="ink" style="margin:0 0 16px 0;font-family:Literata,Georgia,'Times New Roman',serif;font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.3px;color:#261c30;">You’re invited</h1>
<p class="ink" style="${P}color:#261c30;">${esc(hi)}</p>
<p class="muted" style="${P}color:#594d66;">${esc(lead)}</p>
<p class="muted" style="${P}color:#594d66;">${esc(how)}</p>
${button(o.link, 'Set your password')}
<p class="muted" style="${P}font-size:14px;line-height:21px;color:#594d66;">The link works once and expires on ${esc(expires)}. If it expires, ask ${esc(ask)} for a new one.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="rule" style="border-top:1px solid #ead8c1;font-size:0;line-height:0;height:1px;">&nbsp;</td></tr></table>
<p class="faint" style="margin:16px 0 6px 0;font-size:13px;line-height:19px;color:#6b5f75;">Button not working? Paste this link into your browser:</p>
<p class="faint" style="margin:0;font-size:13px;line-height:19px;word-break:break-all;color:#6b5f75;"><a href="${esc(o.link)}" style="color:#865500;">${esc(o.link)}</a></p>`
  const html = await wrap({
    title: subject, preheader: `${o.inviter} invited you. Set your password to start.`, content, site: o.site,
    footer: 'You got this because someone at CanonTracker invited this address. If you weren’t expecting it, ignore this message and no account is made.',
  })
  const text = `${hi}\n\n${lead}\n${how}\n\nSet your password: ${o.link}\n\nThe link works once and expires on ${expires}. If it expires, ask ${ask} for a new one.\n\nIf you weren't expecting this, ignore this message and no account is made.\n\nCanonTracker · ${o.site}\n`
  return { subject, text, html }
}

/**
 * Mails an admin invite. 'sent', 'failed' (logged; the invite stays and a resend retries) or 'none' (no real mailbox, or log mode on a real host: nothing left the machine). Unlike the
 * other mails it waits for the outcome, so the operator's answer says whether it went out. The link never reaches the log.
 */
export async function sendAdminInvite(event: H3Event, to: string, o: { name: string | null, inviter: string, studio: string, newStudio: boolean, role: string, token: string, expires: string }): Promise<'sent' | 'failed' | 'none'> {
  if (!hasMailbox({ email: to })) return 'none'
  try {
    const site = siteOrigin(event)
    const link = `${site}/join/${o.token}`
    const rendered = await renderAdminInvite({ ...o, link, site })
    return (await deliver(to, rendered, { purpose: 'admin-invite', link }, [o.token])) ? 'sent' : 'none'
  } catch (e) {
    console.error('[mail] admin invite not sent:', e instanceof Error ? e.message.replaceAll(o.token, '[redacted]') : 'unknown error')
    return 'failed'
  }
}

/** m***@ugorur.com: enough to tell mails apart in the log, not the full address. */
export const maskEmail = (e: string) => { const at = e.lastIndexOf('@'); return at > 0 ? `${e.charAt(0)}***${e.slice(at)}` : '***' }

// secrets: values (a link token) that must never reach the server log; they still go into the message and the log-mode file.
// Returns false when nothing was sent or written (log mode on a real host), true otherwise.
async function deliver(to: string, m: Rendered, meta: Record<string, unknown> = {}, secrets: string[] = []): Promise<boolean> {
  const cfg = useRuntimeConfig()
  if (cfg.mailMode === 'smtp') {
    if (!cfg.smtpHost || !cfg.smtpFrom) {
      console.error('[mail] NUXT_SMTP_HOST and NUXT_SMTP_FROM are empty')
      throw new Error('Mail is not set up')
    }
    const secure = cfg.smtpSecure === 'starttls' || cfg.smtpSecure === 'none' ? cfg.smtpSecure : 'tls'
    await sendSmtp({ host: cfg.smtpHost, port: Number(cfg.smtpPort) || (secure === 'tls' ? 465 : 587), secure, user: cfg.smtpUser || undefined, pass: cfg.smtpPass || undefined, allowPlainAuth: plainAuthAllowed(cfg.smtpAllowPlainAuth) },
      { from: cfg.smtpFrom, to, subject: m.subject, text: m.text, html: m.html })
    console.log(`[mail] sent ${String(meta.purpose ?? 'mail')} to ${maskEmail(to)}`)
    return true
  }
  // Log mode on a real host (NUXT_SITE_URL is not localhost): nothing leaves the machine and no token is written anywhere.
  if (cfg.siteUrl && !isLocalOrigin(cfg.siteUrl)) {
    console.warn(`[mail:log] NOT SENT (mail mode is log): to=${to} subject=${JSON.stringify(m.subject)}`)
    return false
  }
  // Log mode on localhost: the message goes to the server log and .data/mail/. Probes read the file for the link.
  const dir = join('.data', 'mail')
  mkdirSync(dir, { recursive: true })
  const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`
  writeFileSync(join(dir, `${stamp}.json`), JSON.stringify({ to, subject: m.subject, text: m.text, html: m.html, at: now(), ...meta }, null, 2))
  writeFileSync(join(dir, `${stamp}.html`), m.html)
  const shown = secrets.reduce((t, x) => (x ? t.replaceAll(x, '[redacted]') : t), m.text)
  console.log(`[mail:log] to=${to} subject=${JSON.stringify(m.subject)}\n${shown}`)
  return true
}

export const isLocalOrigin = (origin: string) => { try { const h = new URL(origin).hostname; return h === 'localhost' || h === '::1' || h === '[::1]' || /^127\./.test(h) } catch { return false } }

/**
 * The origin links in mail point at: NUXT_SITE_URL when set, else the request's own origin but only for localhost. Never built from
 * X-Forwarded-* or an arbitrary Host header: someone could ask for a mail to a victim's address whose link goes to their host.
 */
export function siteOrigin(event: H3Event) {
  const configured = String(useRuntimeConfig().siteUrl || '').trim().replace(/\/+$/, '')
  if (configured) {
    try { return new URL(configured).origin } catch {
      console.error('[mail] NUXT_SITE_URL is not a valid URL')
      throw new Error('The site address is not a valid URL')
    }
  }
  const own = getRequestURL(event, { xForwardedHost: false, xForwardedProto: false }).origin
  if (isLocalOrigin(own)) return own
  console.error('[mail] NUXT_SITE_URL is not set, so mail links can’t be built')
  throw new Error('The site address is not set, so mail links can’t be built')
}

type Mailable = { id: string, name: string, email: string, guest?: number | null }

/**
 * Makes a confirmation link for `user`'s current e-mail and mails it. Returns 'sent', 'throttled' (3 per hour per person, counted
 * from the stored tokens so it holds across restarts), 'none' (a guest or template user) or 'failed' (the sender refused; the error
 * is logged, never shown with credentials). The token is random, only its sha256 is stored, single use, 48 h.
 */
export async function sendVerification(event: H3Event, user: Mailable, changed = false): Promise<'sent' | 'throttled' | 'none' | 'failed'> {
  if (!hasMailbox(user)) return 'none'
  let site: string
  try { site = siteOrigin(event) } catch (e) { console.error('[mail]', e instanceof Error ? e.message : e); return 'failed' }
  const db = useDb()
  // Count and insert in one synchronous block (no await in between), so parallel requests can't all pass the limit.
  const since = new Date(Date.now() - 3_600_000).toISOString()
  const n = (db.prepare('select count(*) as n from email_tokens where user_id = ? and created_at > ?').get(user.id, since) as { n: number }).n
  if (n >= VERIFY_SENDS_PER_HOUR) return 'throttled'
  const token = randomBytes(32).toString('base64url')
  const at = new Date()
  db.prepare('insert into email_tokens (id, user_id, email, token_hash, created_at, expires_at) values (?, ?, ?, ?, ?, ?)')
    .run(newId('emt'), user.id, user.email, hashMailToken(token), at.toISOString(), new Date(at.getTime() + VERIFY_TTL_MS).toISOString())
  const link = `${site}/verify-email?token=${token}`
  const delivery = renderVerifyEmail({ name: user.name, link, site, changed })
    .then(rendered => deliver(user.email, rendered, { purpose: 'verify-email', user_id: user.id, link }))
    .then(() => 'sent' as const, (e) => { console.error('[mail] verification mail not sent:', e instanceof Error ? e.message : e); return 'failed' as const })
  // A slow relay doesn't hold the request: after ~8 s the answer is "sent" and delivery carries on (a late failure is only logged).
  return Promise.race([delivery, new Promise<'sent'>(res => setTimeout(() => res('sent'), SEND_WAIT_MS).unref())])
}

/** When the oldest send in the last hour ages out, i.e. when the next one is allowed (ISO), or null when sending is open. */
export function verifyRetryAt(userId: string): string | null {
  const since = new Date(Date.now() - 3_600_000).toISOString()
  const rows = useDb().prepare('select created_at from email_tokens where user_id = ? and created_at > ? order by created_at').all(userId, since) as { created_at: string }[]
  if (rows.length < VERIFY_SENDS_PER_HOUR) return null
  return new Date(new Date(rows[rows.length - VERIFY_SENDS_PER_HOUR]!.created_at).getTime() + 3_600_000).toISOString()
}

/** Marks the token's address verified. Throws 400 for unknown, used, expired or outdated (e-mail changed since) tokens. */
export function consumeVerification(token: string) {
  const db = useDb()
  const bad = (message: string, code = 'INVALID_TOKEN') => createError({ statusCode: 400, statusMessage: code, message })
  const row = token.length >= 20 && token.length <= 200
    ? db.prepare('select t.*, u.email as current_email from email_tokens t join users u on u.id = t.user_id where t.token_hash = ?').get(hashMailToken(token)) as
      { id: string, user_id: string, email: string, current_email: string, expires_at: string, used_at: string | null } | undefined
    : undefined
  if (!row) throw bad('This confirmation link isn’t valid. Ask for a new one from your Profile.')
  if (row.used_at) throw bad('This link was already used. If your e-mail shows as confirmed, you’re done.', 'TOKEN_USED')
  if (row.expires_at <= now()) throw bad('This link has expired. Ask for a new one from your Profile.', 'TOKEN_EXPIRED')
  if (row.email !== row.current_email) throw bad('The e-mail on your account changed after this link was sent. Use the newest message, or ask for a new one.', 'TOKEN_OUTDATED')
  const at = now()
  // One transaction: the token is used up and the address verified together, and only while it is still the account's address.
  db.exec('begin immediate')
  try {
    // Single use: the update only counts if nobody consumed it between the read and now.
    const r = db.prepare('update email_tokens set used_at = ? where id = ? and used_at is null').run(at, row.id)
    if (!r.changes) { db.exec('rollback'); throw bad('This link was already used. If your e-mail shows as confirmed, you’re done.', 'TOKEN_USED') }
    const u = db.prepare('update users set email_verified_at = ? where id = ? and email = ?').run(at, row.user_id, row.email)
    if (!u.changes) { db.exec('rollback'); throw bad('The e-mail on your account changed after this link was sent. Use the newest message, or ask for a new one.', 'TOKEN_OUTDATED') }
    db.exec('commit')
  } catch (e) {
    try { db.exec('rollback') } catch { /* already rolled back */ }
    throw e
  }
  return { user_id: row.user_id, email: row.email, at }
}

/** Password reset mail (server/utils/password-reset.ts): branded HTML + plain text, single-use 1-hour link. */
export async function renderPasswordReset(o: { name: string, link: string, site: string }): Promise<Rendered> {
  const first = o.name.trim().split(/\s+/)[0] || ''
  const hi = first ? `Hi ${first},` : 'Hi,'
  const subject = 'Reset your CanonTracker password'
  const lead = 'Someone asked to reset the password for your CanonTracker account.'
  const ignore = 'If you didn’t ask for this, ignore this message; your password stays the same.'
  const content = `<h1 class="ink" style="margin:0 0 16px 0;font-family:Literata,Georgia,'Times New Roman',serif;font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.3px;color:#261c30;">Reset your password</h1>
<p class="ink" style="${P}color:#261c30;">${esc(hi)}</p>
<p class="muted" style="${P}color:#594d66;">${esc(lead)}</p>
${button(o.link, 'Choose a new password')}
<p class="muted" style="${P}font-size:14px;line-height:21px;color:#594d66;">The link works once and expires in one hour. ${esc(ignore)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="rule" style="border-top:1px solid #ead8c1;font-size:0;line-height:0;height:1px;">&nbsp;</td></tr></table>
<p class="faint" style="margin:16px 0 6px 0;font-size:13px;line-height:19px;color:#6b5f75;">Button not working? Paste this link into your browser:</p>
<p class="faint" style="margin:0;font-size:13px;line-height:19px;word-break:break-all;color:#6b5f75;"><a href="${esc(o.link)}" style="color:#865500;">${esc(o.link)}</a></p>`
  const html = await wrap({
    title: subject, preheader: 'Choose a new password. The link works for one hour.', content, site: o.site,
    footer: 'You got this because a password reset was requested for this CanonTracker account.',
  })
  const text = `${hi}\n\n${lead}\n\nChoose a new password: ${o.link}\n\nThe link works once and expires in one hour.\nIf you didn't ask for this, ignore this message; your password stays the same.\n\nCanonTracker · ${o.site}\n`
  return { subject, text, html }
}

/**
 * Queues a password reset mail after the HTTP answer: never awaited, so response timing never depends on mail delivery or
 * reveals whether an address has an account. Log mode writes the link to .data/mail/ and redacts the token in the server log.
 */
export function queuePasswordResetMail(event: H3Event, user: Mailable, token: string) {
  if (!hasMailbox(user)) return
  let site: string
  try { site = siteOrigin(event) } catch (e) { console.error('[mail]', e instanceof Error ? e.message : e); return }
  const link = `${site}/reset-password/${token}`
  setImmediate(() => {
    void renderPasswordReset({ name: user.name, link, site })
      .then(rendered => deliver(user.email, rendered, { purpose: 'password-reset', user_id: user.id, link }, [token]))
      .catch((e) => {
        const msg = e instanceof Error ? e.message.replaceAll(token, '[redacted]') : 'unknown error'
        console.error('[mail] password reset mail not sent:', msg)
      })
  })
}

/** Short security notice sent after a password reset or a password change in Profile. */
export async function renderPasswordChanged(o: { name: string, site: string }): Promise<Rendered> {
  const first = o.name.trim().split(/\s+/)[0] || ''
  const hi = first ? `Hi ${first},` : 'Hi,'
  const subject = 'Your CanonTracker password was changed'
  const lead = 'The password on your CanonTracker account was just changed, and every other signed-in browser was signed out.'
  const action = 'If this wasn’t you, reset your password right away and contact CanonTracker.'
  const resetLink = `${o.site}/forgot-password`
  const content = `<h1 class="ink" style="margin:0 0 16px 0;font-family:Literata,Georgia,'Times New Roman',serif;font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.3px;color:#261c30;">Your password was changed</h1>
<p class="ink" style="${P}color:#261c30;">${esc(hi)}</p>
<p class="muted" style="${P}color:#594d66;">${esc(lead)}</p>
<p class="muted" style="${P}color:#594d66;">${esc(action)}</p>
${button(resetLink, 'Reset your password')}`
  const html = await wrap({
    title: subject, preheader: 'Your password was changed. Reset it right away if that wasn’t you.', content, site: o.site,
    footer: 'This is a security notice for your CanonTracker account.',
  })
  const text = `${hi}\n\n${lead}\n\nIf this wasn't you, reset your password right away (${resetLink}) and contact CanonTracker.\n\nCanonTracker · ${o.site}\n`
  return { subject, text, html }
}

/** Queues the password-changed notice after the response (never awaited, failures logged). */
export function queuePasswordChangedMail(event: H3Event, user: Mailable) {
  if (!hasMailbox(user)) return
  let site: string
  try { site = siteOrigin(event) } catch (e) { console.error('[mail]', e instanceof Error ? e.message : e); return }
  setImmediate(() => {
    void renderPasswordChanged({ name: user.name, site })
      .then(rendered => deliver(user.email, rendered, { purpose: 'password-changed', user_id: user.id }))
      .catch(e => console.error('[mail] password changed mail not sent:', e instanceof Error ? e.message : 'unknown error'))
  })
}
