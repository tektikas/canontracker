// Self-check for the SMTP client (server/utils/smtp.ts) against a local fake server: STARTTLS-free plain mode, AUTH PLAIN,
// dot-stuffing, a rejected recipient. Run: node scripts/mail-check.ts. Sends nothing outside this machine.
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { buildMime, plainAuthAllowed, sendSmtp } from '../server/utils/smtp.ts'

function fake(rcptReply = '250 ok', bind = '127.0.0.1') {
  const seen: string[] = []
  let data = ''
  const server = createServer((sock) => {
    sock.setEncoding('utf8')
    let inData = false
    let buf = ''
    sock.write('220 fake ESMTP\r\n')
    sock.on('data', (d: string) => {
      buf += d
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n')
          if (end < 0) return
          data = buf.slice(0, end)
          buf = buf.slice(end + 5)
          inData = false
          sock.write('250 queued\r\n')
          continue
        }
        const i = buf.indexOf('\r\n')
        if (i < 0) return
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        seen.push(line)
        if (line.startsWith('EHLO')) sock.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n')
        else if (line.startsWith('AUTH PLAIN')) sock.write('235 ok\r\n')
        else if (line.startsWith('MAIL FROM')) sock.write('250 ok\r\n')
        else if (line.startsWith('RCPT TO')) sock.write(`${rcptReply}\r\n`)
        else if (line === 'DATA') { inData = true; sock.write('354 go\r\n') }
        else if (line === 'QUIT') { sock.write('221 bye\r\n'); sock.end() }
      }
    })
  })
  return new Promise<{ port: number, seen: string[], data: () => string, close: () => void }>((res) => {
    server.listen(0, bind, () => res({ port: (server.address() as { port: number }).port, seen, data: () => data, close: () => server.close() }))
  })
}

const msg = { from: 'CanonTracker <hello@example.test>', to: 'ada@example.test', subject: 'Café ☕', text: 'Hi\n.\nline starting with a dot', html: '<p>Hi</p>\n.dot' }

const ok = await fake()
await sendSmtp({ host: '127.0.0.1', port: ok.port, secure: 'none', user: 'u', pass: 'p' }, msg)
assert.ok(ok.seen.includes(`AUTH PLAIN ${Buffer.from('\0u\0p').toString('base64')}`), 'AUTH PLAIN sent')
assert.ok(ok.seen.includes('MAIL FROM:<hello@example.test>'), 'envelope sender is the bare address')
assert.ok(ok.seen.includes('RCPT TO:<ada@example.test>'))
const mime = ok.data()
assert.match(mime, /Subject: =\?UTF-8\?B\?/, 'non-ASCII subject is encoded')
assert.match(mime, /multipart\/alternative/)
assert.ok(mime.includes('text/plain') && mime.includes('text/html'), 'both parts present')
assert.ok(!/^\.\r?$/m.test(mime), 'no bare dot line ends the message early')
ok.close()

const parts = buildMime({ ...msg, subject: 'a\r\nBcc: evil@example.test' })
assert.ok(!/^Bcc:/m.test(parts), 'a newline in the subject can not start a header')

const refuse = await fake('550 no such user')
await assert.rejects(sendSmtp({ host: '127.0.0.1', port: refuse.port, secure: 'none' }, msg), /550/)
refuse.close()
// AUTH over plain text to a non-loopback host is refused before anything connects.
await assert.rejects(sendSmtp({ host: 'mail.example.test', port: 25, secure: 'none', user: 'u', pass: 'p' }, msg), /without TLS/)
// With the explicit opt-in the same plain AUTH goes through to a non-loopback address (the local fake listens on every interface).
const lan = Object.values(networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address
if (lan) {
  const wide = await fake('250 ok', '0.0.0.0')
  await assert.rejects(sendSmtp({ host: lan, port: wide.port, secure: 'none', user: 'u', pass: 'p' }, msg), /without TLS/, 'refused without the flag')
  assert.ok(!wide.seen.some(l => l.startsWith('AUTH')), 'nothing was sent without the flag')
  await sendSmtp({ host: lan, port: wide.port, secure: 'none', user: 'u', pass: 'p', allowPlainAuth: true }, msg)
  assert.ok(wide.seen.includes(`AUTH PLAIN ${Buffer.from('\0u\0p').toString('base64')}`), 'AUTH PLAIN sent with the flag')
  wide.close()
} else console.log('mail-check: no non-loopback address here, flag case skipped')
assert.ok(plainAuthAllowed('1') && plainAuthAllowed('true') && !plainAuthAllowed('') && !plainAuthAllowed('0') && !plainAuthAllowed(undefined), 'flag parsing')
// A recipient with brackets or a comma is not a plain address.
for (const to of ['<postmaster>x@y.test', 'a@b.test,c@d.test', '"x"@y.test', 'a b@c.test']) await assert.rejects(sendSmtp({ host: '127.0.0.1', port: 1, secure: 'none' }, { ...msg, to }), /plain address/, to)

// A reply split across TCP chunks right after "250" is not taken as a finished line (the AUTH capability sits in the second part).
const split = createServer((sock) => {
  sock.setEncoding('utf8')
  let buf = ''
  sock.write('220 split\r\n')
  sock.on('data', async (d: string) => {
    buf += d
    for (;;) {
      const i = buf.indexOf('\r\n')
      if (i < 0) return
      const line = buf.slice(0, i)
      buf = buf.slice(i + 2)
      if (line.startsWith('EHLO')) { sock.write('250'); await new Promise(r => setTimeout(r, 60)); sock.write('-PIPELINING\r\n250 AUTH PLAIN\r\n') }
      else if (line.startsWith('AUTH PLAIN')) sock.write('235 ok\r\n')
      else if (line.startsWith('MAIL') || line.startsWith('RCPT')) sock.write('250 ok\r\n')
      else if (line === 'DATA') sock.write('354 go\r\n')
      else if (line === '.') sock.write('250 queued\r\n')
      else if (line === 'QUIT') sock.end()
    }
  })
})
await new Promise<void>(res => split.listen(0, '127.0.0.1', () => res()))
const sawAuth: string[] = []
split.on('connection', s => s.on('data', (d: Buffer) => { if (String(d).includes('AUTH PLAIN')) sawAuth.push('x') }))
await sendSmtp({ host: '127.0.0.1', port: (split.address() as { port: number }).port, secure: 'none', user: 'u', pass: 'p' }, msg)
assert.equal(sawAuth.length, 1, 'AUTH PLAIN was chosen from the full EHLO reply')
split.close()
console.log('mail-check ok')
