import { connect as tcpConnect } from 'node:net'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'
import { randomBytes } from 'node:crypto'

// A small SMTP client (RFC 5321) for transactional mail: implicit TLS (port 465) or STARTTLS (587), AUTH PLAIN / LOGIN,
// one message per connection, multipart/alternative with a plain-text and an HTML part. No Nitro imports, so
// scripts/mail-check.ts can run it against a local fake server.

export interface SmtpConfig {
  host: string, port: number
  /** 'tls' = encrypted from the start (465); 'starttls' = upgrade after EHLO (587); 'none' = plain (local relays and tests only). */
  secure: 'tls' | 'starttls' | 'none'
  user?: string, pass?: string
  /** Set false only for tests with a self-signed certificate. */
  rejectUnauthorized?: boolean
  /** Opt-in for a relay on a private overlay network: AUTH may go over a plain connection to a non-loopback host. */
  allowPlainAuth?: boolean
  timeoutMs?: number
}
export interface MailMessage { from: string, to: string, subject: string, text: string, html: string, headers?: Record<string, string> }

const crlf = (s: string) => s.replace(/\r\n|\r|\n/g, '\r\n')
const b64lines = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n')
// Header values are one line: a CR or LF in a name or subject must never start a new header.
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim()
const encodeWord = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? oneLine(s) : `=?UTF-8?B?${Buffer.from(oneLine(s), 'utf8').toString('base64')}?=`)
export const isLoopback = (h: string) => h === 'localhost' || h === '::1' || h === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(h)
/** NUXT_SMTP_ALLOW_PLAIN_AUTH=1 (or true): AUTH without TLS to a non-loopback host, for a relay on a private overlay network only. */
export const plainAuthAllowed = (v: unknown) => v === true || v === 1 || /^(1|true|yes)$/i.test(String(v ?? '').trim())
const address = (s: string) => (s.match(/<([^<>]+)>/)?.[1] ?? s).trim()

export function buildMime(m: MailMessage, host = 'localhost') {
  const boundary = `cb_${randomBytes(12).toString('hex')}`
  const head = [
    `From: ${oneLine(m.from)}`, `To: ${oneLine(m.to)}`, `Subject: ${encodeWord(m.subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${randomBytes(12).toString('hex')}@${host}>`,
    'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ...Object.entries(m.headers ?? {}).map(([k, v]) => `${k.replace(/[^\w-]/g, '')}: ${oneLine(v)}`),
  ]
  const part = (type: string, body: string) => `--${boundary}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64lines(body)}\r\n`
  return `${head.join('\r\n')}\r\n\r\n${part('text/plain', crlf(m.text))}${part('text/html', crlf(m.html))}--${boundary}--\r\n`
}

type Sock = ReturnType<typeof tcpConnect> | TLSSocket

/** Sends one message. Rejects with the server's reply (or the timeout) in the message; nothing is retried here. */
export function sendSmtp(cfg: SmtpConfig, m: MailMessage): Promise<void> {
  // The password is never sent in the clear to a remote host. Checked before anything connects.
  if (cfg.user && cfg.secure === 'none' && !isLoopback(cfg.host) && !cfg.allowPlainAuth) {
    console.error('[smtp] use tls or starttls, or set NUXT_SMTP_ALLOW_PLAIN_AUTH=1 on a private network')
    return Promise.reject(new Error('SMTP: refusing to send a password without TLS'))
  }
  // The recipient goes to RCPT exactly as stored, so it must be a plain address: no brackets, quotes, commas, semicolons or spaces.
  if (!/^[^\s@<>",;\\]+@[^\s@<>",;\\]+$/.test(m.to)) return Promise.reject(new Error('SMTP: the recipient is not a plain address'))
  return new Promise((resolve, reject) => {
    const timeout = cfg.timeoutMs ?? 20_000
    let sock: Sock
    let buf = ''
    let waiter: ((r: { code: number, lines: string[] }) => void) | null = null
    let done = false
    const finish = (err?: Error) => {
      if (done) return
      done = true
      clearTimeout(timer)
      sock?.destroy()
      err ? reject(err) : resolve()
    }
    const timer = setTimeout(() => finish(new Error(`SMTP timed out after ${Math.round(timeout / 1000)} s`)), timeout)
    const pump = () => {
      // A reply is complete at its last line: "250 text" (a space after the code); "250-text" continues.
      // Only lines that ended in CRLF count; the tail after the last CRLF may be half a line.
      const parts = buf.split('\r\n')
      const lines = parts.slice(0, -1)
      const last = lines.findIndex(l => /^\d{3}( |$)/.test(l))
      if (last < 0 || !waiter) return
      const got = lines.slice(0, last + 1)
      buf = lines.slice(last + 1).map(l => `${l}\r\n`).join('') + parts.at(-1)
      const w = waiter
      waiter = null
      w({ code: Number(got[last]!.slice(0, 3)), lines: got })
    }
    const attach = (s: Sock) => {
      sock = s
      s.setEncoding('utf8')
      s.on('data', (d: string) => { buf += d; pump() })
      s.on('error', e => finish(e))
      s.on('close', () => finish(new Error('SMTP connection closed early')))
    }
    const reply = () => new Promise<{ code: number, lines: string[] }>((res) => { waiter = res; pump() })
    const cmd = async (line: string | null, ok: number[]) => {
      if (line !== null) sock.write(`${line}\r\n`)
      const r = await reply()
      if (!ok.includes(r.code)) throw new Error(`SMTP ${r.lines.at(-1)?.slice(0, 200)}`)
      return r
    }
    const run = async () => {
      await cmd(null, [220])
      let ehlo = await cmd(`EHLO canontracker`, [250])
      if (cfg.secure === 'starttls') {
        await cmd('STARTTLS', [220])
        const plain = sock as ReturnType<typeof tcpConnect>
        plain.removeAllListeners('data')
        plain.removeAllListeners('close')
        plain.removeAllListeners('error')
        buf = ''
        const secured = tlsConnect({ socket: plain, servername: cfg.host, rejectUnauthorized: cfg.rejectUnauthorized !== false })
        await new Promise<void>((res, rej) => { secured.once('secureConnect', () => res()); secured.once('error', rej) })
        attach(secured)
        ehlo = await cmd('EHLO canontracker', [250])
      }
      if (cfg.user) {
        const methods = ehlo.lines.join(' ').toUpperCase()
        if (methods.includes('PLAIN')) await cmd(`AUTH PLAIN ${Buffer.from(`\0${cfg.user}\0${cfg.pass ?? ''}`).toString('base64')}`, [235])
        else {
          await cmd('AUTH LOGIN', [334])
          await cmd(Buffer.from(cfg.user).toString('base64'), [334])
          await cmd(Buffer.from(cfg.pass ?? '').toString('base64'), [235])
        }
      }
      await cmd(`MAIL FROM:<${address(m.from)}>`, [250])
      await cmd(`RCPT TO:<${m.to}>`, [250, 251])
      await cmd('DATA', [354])
      // Dot-stuffing: a line that starts with "." gets a second one.
      sock.write(`${buildMime(m, cfg.host).replace(/^\./gm, '..')}.\r\n`)
      const r = await reply()
      if (r.code !== 250) throw new Error(`SMTP ${r.lines.at(-1)?.slice(0, 200)}`)
      sock.write('QUIT\r\n')
    }
    try {
      const opts = { host: cfg.host, port: cfg.port }
      const first = cfg.secure === 'tls' ? tlsConnect({ ...opts, servername: cfg.host, rejectUnauthorized: cfg.rejectUnauthorized !== false }) : tcpConnect(opts)
      attach(first)
      run().then(() => finish(), e => finish(e instanceof Error ? e : new Error(String(e))))
    } catch (e) { finish(e instanceof Error ? e : new Error(String(e))) }
  })
}
