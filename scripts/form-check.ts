// Self-check for the streaming multipart reader (server/utils/form.ts): node scripts/form-check.ts
// Compares readLimitedForm with h3's readMultipartFormData on the same bodies across every split of a small body,
// 1-byte chunks, and many seeded random splits; then checks RFC 2046 boundary rules, every limit (maxTotal, maxPart,
// maxParts, maxField, 16 KB header cap, Content-Length refusal, connection: close), in-process MCP buffers, and disk mode
// cleanup on every exit path (success, refusal, error, 413 mid-stream, client disconnect).
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const authUtils = realpathSync(join(root, 'node_modules/nuxt-auth-utils'))
const h3Path = join(realpathSync(join(authUtils, '..', 'h3')), 'dist/index.mjs')
const h3 = await import(pathToFileURL(h3Path).href)
const { bodyChunks } = await import('../server/utils/body.ts')

// Wire the Nitro auto-imports that server/utils/form.ts reads.
Object.assign(globalThis, {
  getHeader: h3.getHeader,
  setResponseHeader: h3.setResponseHeader,
  createError: h3.createError,
  bodyChunks,
})
const { readLimitedForm, parseBoundary } = await import('../server/utils/form.ts')

const LIM = { maxTotal: 2_000_000, maxPart: 1_000_000, maxParts: 30, maxField: 4096, tooLarge: 'TOO BIG', notMultipart: 'NOT MULTIPART' }

// Deterministic PRNG so failures reproduce.
let seed = 0x5eed761
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000 }
const randInt = (n: number) => Math.floor(rand() * n)

function makeEvent(headers: Record<string, string>, streamOrBuf: AsyncIterable<Buffer> | Buffer) {
  const resHeaders: Record<string, string> = {}
  const res = {
    getHeader: (k: string) => resHeaders[k.toLowerCase()],
    setHeader: (k: string, v: string) => { resHeaders[k.toLowerCase()] = v },
  }
  const req = Buffer.isBuffer(streamOrBuf)
    ? Object.assign(Readable.from([]), { headers, method: 'POST', url: '/', body: streamOrBuf })
    : Object.assign(Readable.from(streamOrBuf), { headers, method: 'POST', url: '/' })
  const ev = h3.createEvent(req, res)
  return { ev, resHeaders }
}

async function h3Parse(raw: Buffer, boundary: string) {
  const { ev } = makeEvent({ 'content-type': `multipart/form-data; boundary=${boundary}` }, Buffer.alloc(0))
  ev._requestBody = raw
  return await h3.readMultipartFormData(ev) ?? []
}

async function ourParse(chunks: Buffer[] | Buffer, ct: string, lim = LIM) {
  const { ev, resHeaders } = makeEvent({ 'content-type': ct }, Buffer.isBuffer(chunks) ? chunks : (async function* () { for (const c of chunks) yield c })())
  const parts = await readLimitedForm(ev, lim)
  return { parts, resHeaders }
}

const splitAt = (buf: Buffer, cuts: number[]) => {
  const out: Buffer[] = []
  let prev = 0
  for (const c of cuts) { out.push(buf.subarray(prev, c)); prev = c }
  out.push(buf.subarray(prev))
  return out
}
const oneByteChunks = (buf: Buffer) => Array.from({ length: buf.length }, (_, i) => buf.subarray(i, i + 1))
const randomChunks = (buf: Buffer, maxSize: number) => {
  const out: Buffer[] = []
  for (let i = 0; i < buf.length;) {
    const n = 1 + randInt(Math.min(maxSize, buf.length - i))
    out.push(buf.subarray(i, i + n))
    i += n
  }
  return out
}

const t0 = performance.now()

// 1. Exhaustive splits of a compact multi-part body (every 2-way split, many 3-way splits, and 1-byte chunks).
{
  const bnd = 'ab-1'
  const small = Buffer.from(
    `pre\r\n--${bnd}\r\nContent-Disposition: form-data; name="a"\r\n\r\nhi\r\n` +
    `--${bnd}\r\nContent-Disposition: form-data; name="f"; filename="café.txt"\r\nContent-Type: text/plain\r\n\r\n\r\n` +
    `--${bnd}\r\nContent-Disposition: form-data; name="a"\r\n\r\n2\r\n--${bnd}--\r\n`,
  )
  const expected = await h3Parse(small, bnd)
  assert.equal(expected.length, 3)
  const ct = `multipart/form-data; boundary=${bnd}`
  assert.deepEqual((await ourParse(oneByteChunks(small), ct)).parts, expected, 'small 1-byte chunks')
  assert.deepEqual((await ourParse(small, ct)).parts, expected, 'small in-process single Buffer (MCP shape)')
  for (let i = 1; i < small.length; i++) {
    assert.deepEqual((await ourParse(splitAt(small, [i]), ct)).parts, expected, `small split at ${i}`)
  }
  for (let t = 0; t < 200; t++) {
    const a = 1 + randInt(small.length - 2)
    const b = a + 1 + randInt(small.length - a - 1)
    assert.deepEqual((await ourParse(splitAt(small, [a, b]), ct)).parts, expected, `small 3-way split ${a},${b}`)
  }
}
console.log('ok  exhaustive splits of small body match h3')

// 2. Diverse bodies compared with h3 across 1-byte chunks, in-process single Buffer, and random chunk splits.
const bnd = '----CanonTrackerForm761'
const fd = new FormData()
fd.append('folder_id', 'fld_123')
fd.append('files', new Blob(['hello world\n']), 'scene-01.md')
fd.append('files', new Blob([]), 'empty.txt')
fd.append('files', new Blob([Buffer.from([0, 1, 13, 10, 45, 45, 13, 10, 255])]), 'café-şğü-東.bin')
fd.append('tag', 'a')
fd.append('tag', 'b')
const fdRes = new Response(fd)
const fdCt = fdRes.headers.get('content-type')!
const fdBnd = parseBoundary(fdCt)!
const fdRaw = Buffer.from(await fdRes.arrayBuffer())

const cases: [string, Buffer, string, string][] = [
  ['real FormData (fetch/browser/MCP)', fdRaw, fdBnd, fdCt],
  ['repeated names, empty file, empty filename, UTF-8, unquoted', Buffer.concat([
    Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name=plain\r\n\r\nval\r\n`),
    Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="files"; filename="empty.wav"\r\nContent-Type: audio/wav\r\n\r\n\r\n`),
    Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="files"; filename=""\r\n\r\nabc\r\n`),
    Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="files"; filename="şğü-日本語 🎬.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n`),
    Buffer.from([0, 13, 10, 45, 45, 13, 10, 13, 10, 254, 255]),
    Buffer.from(`\r\n--${bnd}\r\nContent-Disposition: form-data; name="plain"\r\n\r\n\r\n--${bnd}--\r\n`),
  ]), bnd, `multipart/form-data; boundary="${bnd}"`],
  ['empty headers', Buffer.from(`--${bnd}\r\n\r\nbody\r\n--${bnd}--\r\n`), bnd, `multipart/form-data; boundary=${bnd}`],
  ['only closing marker', Buffer.from(`--${bnd}--\r\n`), bnd, `multipart/form-data; boundary=${bnd}`],
  ['no trailing CRLF after closing marker', Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="x"\r\n\r\nok\r\n--${bnd}--`), bnd, `multipart/form-data; boundary=${bnd}`],
  ['closing marker without -- at EOF', Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="x"\r\n\r\nok\r\n--${bnd}`), bnd, `multipart/form-data; boundary=${bnd}`],
  ['no closing marker (single part dropped, like h3)', Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="x"\r\n\r\nunfinished`), bnd, `multipart/form-data; boundary=${bnd}`],
  ['2 parts, 2nd unclosed (1st kept, 2nd dropped, like h3)', Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="a"\r\n\r\nfirst\r\n--${bnd}\r\nContent-Disposition: form-data; name="b"\r\n\r\nunfinished`), bnd, `multipart/form-data; boundary=${bnd}`],
  ['preamble + epilogue + trailing CRLF in data', Buffer.from(`preamble line 1\r\nline 2\r\n--${bnd}\r\nContent-Disposition: form-data; name="a"\r\n\r\nline\r\n\r\n--${bnd}--\r\nepilogue\r\n`), bnd, `Multipart/Form-Data; boundary=${bnd}`],
]

for (const [label, raw, b, ct] of cases) {
  const expected = await h3Parse(raw, b)
  assert.deepEqual((await ourParse(raw, ct)).parts, expected, `${label}: single Buffer`)
  assert.deepEqual((await ourParse(oneByteChunks(raw), ct)).parts, expected, `${label}: 1-byte chunks`)
  for (let i = 0; i < 15; i++) {
    assert.deepEqual((await ourParse(randomChunks(raw, 1 + randInt(40)), ct)).parts, expected, `${label}: random split #${i}`)
  }
}

// Larger random binary payload (~128 KB) across random chunk sizes compared with h3.
{
  const bin = randomBytes(128 * 1024)
  const raw = Buffer.concat([
    Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="f"; filename="rand.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    bin,
    Buffer.from(`\r\n--${bnd}\r\nContent-Disposition: form-data; name="note"\r\n\r\ndone\r\n--${bnd}--\r\n`),
  ])
  const expected = await h3Parse(raw, bnd)
  const ct = `multipart/form-data; boundary=${bnd}`
  for (const size of [7, 64, 513, 4096, 32768]) {
    assert.deepEqual((await ourParse(randomChunks(raw, size), ct)).parts, expected, `128 KB random split max ${size}`)
  }
}
console.log(`ok  ${cases.length} form shapes + 128 KB binary match h3 across 1-byte and random splits`)

// 3. Tricky bodies beyond h3: false boundary inside data, transport padding, quoted filenames with ; = \" and backslashes.
{
  const b = 'bnd'
  const ct = `multipart/form-data; boundary=${b}`
  const trickyData = Buffer.from(`before\r\n--${b}X\r\n--${b}-\r\n--${b}\r\r\n--${b}  x\r\nafter`)
  const tricky = Buffer.concat([
    Buffer.from(`--${b}-\r\n--${b} \t \r\nContent-Disposition: form-data; name="f"; filename="a;b=c \\"q\\" C:\\dir\\x.txt"\r\n\r\n`),
    trickyData,
    Buffer.from(`\r\n--${b}--\r\n`),
  ])
  // 5 look-alikes + 2 real delimiters = 7 markers: intact within maxParts, 413 once look-alikes push markers over maxParts.
  for (const chunks of [tricky, oneByteChunks(tricky), randomChunks(tricky, 5), randomChunks(tricky, 19)]) {
    const { parts } = await ourParse(chunks, ct, { ...LIM, maxParts: 7 })
    assert.equal(parts.length, 1)
    assert.equal(parts[0]!.name, 'f')
    assert.equal(parts[0]!.filename, 'a;b=c "q" C:\\dir\\x.txt')
    assert.deepEqual(parts[0]!.data, trickyData)
  }
  await assert.rejects(() => ourParse(tricky, ct, { ...LIM, maxParts: 6 }), (e: any) => e.statusCode === 413 && e.statusMessage === 'TOO_LARGE')
}
console.log('ok  false boundaries inside data, transport padding, and quoted filenames')

// 4. RFC 2046 boundary validation (400 INVALID with lim.notMultipart).
const badCts = [
  '', 'application/json', 'multipart/form-data', 'multipart/form-data; boundary=',
  'multipart/form-data; boundary=a b', 'multipart/form-data; boundary="trailing "',
  `multipart/form-data; boundary=${'x'.repeat(71)}`, 'multipart/form-data; boundary=a; boundary=b',
  'multipart/form-data; boundary="review;different"', 'multipart/form-data; boundary=bad@char',
]
for (const ct of badCts) {
  await assert.rejects(() => ourParse(Buffer.alloc(0), ct), (e: any) => e.statusCode === 400 && e.statusMessage === 'INVALID' && e.message === LIM.notMultipart, `bad ct: ${ct}`)
}
assert.equal(parseBoundary(`multipart/form-data; boundary=${'x'.repeat(70)}`), 'x'.repeat(70))
assert.equal(parseBoundary('multipart/form-data; boundary="a b"'), 'a b')
console.log('ok  RFC 2046 boundary rules (400 INVALID)')

// 5. Limits & 413 with connection: close while streaming (must stop reading before consuming the whole stream).
async function expect413(label: string, headers: Record<string, string>, gen: () => AsyncGenerator<Buffer>, lim = LIM) {
  let yielded = 0
  const { ev, resHeaders } = makeEvent(headers, (async function* () {
    for await (const c of gen()) { yielded++; yield c }
  })())
  await assert.rejects(() => readLimitedForm(ev, lim), (e: any) => e.statusCode === 413 && e.statusMessage === 'TOO_LARGE' && e.message === lim.tooLarge, label)
  assert.equal(resHeaders.connection, 'close', `${label}: connection: close`)
  return yielded
}

// Content-Length over maxTotal: refused BEFORE reading a single chunk.
assert.equal(await expect413('Content-Length > maxTotal', { 'content-type': 'multipart/form-data; boundary=b', 'content-length': '500' }, async function* () { yield Buffer.from('should not read') }, { ...LIM, maxTotal: 100 }), 0)

// maxTotal while streaming: stops early.
assert.ok((await expect413('maxTotal streaming', { 'content-type': 'multipart/form-data; boundary=b' }, async function* () {
  yield Buffer.from('--b\r\nContent-Disposition: form-data; name="f"; filename="a.bin"\r\n\r\n')
  for (let i = 0; i < 100; i++) yield Buffer.alloc(1000)
}, { ...LIM, maxTotal: 5000 })) < 10)

// maxPart while streaming (body and preamble).
assert.ok((await expect413('maxPart body', { 'content-type': 'multipart/form-data; boundary=b' }, async function* () {
  yield Buffer.from('--b\r\nContent-Disposition: form-data; name="f"; filename="a.bin"\r\n\r\n')
  for (let i = 0; i < 100; i++) yield Buffer.alloc(1000)
}, { ...LIM, maxTotal: 500_000, maxPart: 4000 })) < 10)

assert.ok((await expect413('maxPart preamble', { 'content-type': 'multipart/form-data; boundary=b' }, async function* () {
  for (let i = 0; i < 100; i++) yield Buffer.alloc(1000, 0x61)
}, { ...LIM, maxTotal: 500_000, maxPart: 4000 })) < 10)

// maxParts: exact passes, +1 fails while streaming.
{
  const makeN = (n: number) => Buffer.concat([...Array.from({ length: n }, (_, i) => Buffer.from(`--b\r\nContent-Disposition: form-data; name="f${i}"\r\n\r\nx\r\n`)), Buffer.from('--b--\r\n')])
  const lim3 = { ...LIM, maxParts: 4 } // 3 parts + closing = 4 markers
  assert.equal((await ourParse(makeN(3), 'multipart/form-data; boundary=b', lim3)).parts.length, 3)
  await expect413('maxParts exceeded', { 'content-type': 'multipart/form-data; boundary=b' }, async function* () {
    for (let i = 0; i < 20; i++) yield Buffer.from(`--b\r\nContent-Disposition: form-data; name="f${i}"\r\n\r\nx\r\n`)
    yield Buffer.from('--b--\r\n')
  }, lim3)

  // Flood of look-alikes (`\r\n--bx`) in memory mode: refused 413 early after at most maxParts look-alikes, not full body.
  const limFlood = { ...LIM, maxParts: 8 }
  const lookAlikesRead = await expect413('look-alike flood (memory)', { 'content-type': 'multipart/form-data; boundary=b' }, async function* () {
    yield Buffer.from('--b\r\nContent-Disposition: form-data; name="f"; filename="a.bin"\r\n\r\n')
    for (let i = 0; i < 200; i++) yield Buffer.from('\r\n--bx')
    yield Buffer.from('\r\n--b--\r\n')
  }, limFlood)
  // 1 opener + 8 look-alikes (9th marker > maxParts) + at most 1 chunk prefetched by Readable.from.
  assert.ok(lookAlikesRead <= limFlood.maxParts + 2, `expected early refusal after <= ${limFlood.maxParts} look-alikes, read ${lookAlikesRead} chunks`)
}

// maxField: exact passes, +1 fails while streaming.
{
  const limF = { ...LIM, maxField: 100 }
  const okBody = Buffer.from(`--b\r\nContent-Disposition: form-data; name="a"\r\n\r\n${'x'.repeat(100)}\r\n--b--\r\n`)
  assert.equal((await ourParse(oneByteChunks(okBody), 'multipart/form-data; boundary=b', limF)).parts[0]!.data.length, 100)
  const overBody = Buffer.from(`--b\r\nContent-Disposition: form-data; name="a"\r\n\r\n${'x'.repeat(101)}\r\n--b--\r\n`)
  await expect413('maxField +1', { 'content-type': 'multipart/form-data; boundary=b' }, async function* () { yield overBody }, limF)
  assert.ok((await expect413('maxField huge streaming', { 'content-type': 'multipart/form-data; boundary=b' }, async function* () {
    yield Buffer.from('--b\r\nContent-Disposition: form-data; name="a"\r\n\r\n')
    for (let i = 0; i < 100; i++) yield Buffer.alloc(1000, 0x61)
  }, limF)) < 5)
}

// 16 KB header block cap: 16384 passes (including split on the last byte of \r\n\r\n), 16385 fails with 413.
{
  const prefix = 'Content-Disposition: form-data; name="a"\r\nX-Pad: '
  const exactHdr = prefix + 'p'.repeat(16384 - prefix.length)
  assert.equal(Buffer.byteLength(exactHdr), 16384)
  const okHdr = Buffer.from(`--b\r\n${exactHdr}\r\n\r\nhi\r\n--b--\r\n`)
  assert.equal((await ourParse(splitAt(okHdr, [5 + 16384 + 3]), 'multipart/form-data; boundary=b')).parts[0]!.data.toString(), 'hi')
  const overHdr = Buffer.from(`--b\r\n${exactHdr}p\r\n\r\nhi\r\n--b--\r\n`)
  await expect413('16 KB header cap +1', { 'content-type': 'multipart/form-data; boundary=b' }, async function* () { yield overHdr })
}
console.log('ok  all limits (Content-Length, maxTotal, maxPart, maxParts, maxField, 16 KB header) enforce 413 + connection: close')

// 6. Disk mode: private 0700 dir, client filename never in path, back-pressured multi-flush write, cleanup on EVERY exit.
{
  const payload = randomBytes(600 * 1024) // crosses 256 KB flush threshold twice
  const raw = Buffer.concat([
    Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="field"\r\n\r\nhello\r\n`),
    Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="file"; filename="../../etc/passwd"\r\nContent-Type: audio/wav\r\n\r\n`),
    payload,
    Buffer.from(`\r\n--${bnd}\r\nContent-Disposition: form-data; name="empty"; filename="zero.wav"\r\n\r\n\r\n--${bnd}--\r\n`),
  ])
  const ct = `multipart/form-data; boundary=${bnd}`

  // Success exit: inspect dir mode, file mode, path safety, bytes; then verify dir is deleted after callback.
  let seenDir = ''
  const ret = await readLimitedForm(makeEvent({ 'content-type': ct }, (async function* () {
    for (const c of randomChunks(raw, 4096)) yield c
  })()).ev, { ...LIM, filesToDisk: true }, async (parts) => {
    assert.equal(parts.length, 3)
    assert.equal(parts[0]!.filename, undefined)
    assert.equal(parts[0]!.data!.toString(), 'hello')
    const f = parts[1]!
    assert.ok('path' in f)
    assert.equal(f.filename, '../../etc/passwd')
    assert.equal(f.size, payload.length)
    assert.ok(!f.path.includes('passwd') && !f.path.includes('..'), `path must never use client filename: ${f.path}`)
    seenDir = dirname(f.path)
    assert.equal((await stat(seenDir)).mode & 0o777, 0o700, 'temp dir is 0700')
    assert.equal((await stat(f.path)).mode & 0o777, 0o600, 'temp file is 0600')
    assert.deepEqual(await readFile(f.path), payload)
    const z = parts[2]!
    assert.ok('path' in z && z.size === 0 && (await readFile(z.path)).length === 0)
    return 'done'
  })
  assert.equal(ret, 'done')
  assert.equal(existsSync(seenDir), false, 'temp dir removed on success')

  // Error thrown inside callback (415, 422, 503, arbitrary error): temp dir removed.
  for (const status of [415, 422, 503, 500]) {
    let d = ''
    await assert.rejects(() => readLimitedForm(makeEvent({ 'content-type': ct }, raw).ev, { ...LIM, filesToDisk: true }, async (parts) => {
      const f = parts[1]!
      assert.ok('path' in f)
      d = dirname(f.path)
      assert.equal(existsSync(d), true)
      throw status === 500 ? new Error('boom') : h3.createError({ statusCode: status, statusMessage: 'ERR', message: 'fail' })
    }))
    assert.equal(existsSync(d), false, `temp dir removed after ${status}`)
  }

  // Mid-stream 413 and client disconnect while writing to disk: use a fresh private TMPDIR to verify nothing is left behind.
  const { mkdtempSync, readdirSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const prevTmp = process.env.TMPDIR
  const probeTmp = mkdtempSync(join(tmpdir(), 'form-check-tmp-'))
  process.env.TMPDIR = probeTmp
  try {
    await assert.rejects(() => readLimitedForm(makeEvent({ 'content-type': ct }, (async function* () {
      yield Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="file"; filename="big.wav"\r\n\r\n`)
      for (let i = 0; i < 20; i++) yield Buffer.alloc(64 * 1024)
    })()).ev, { ...LIM, maxTotal: 400_000, filesToDisk: true }, async () => 'nope'), (e: any) => e.statusCode === 413)
    assert.deepEqual(readdirSync(probeTmp), [], 'nothing left behind after mid-stream 413')

    // Look-alike flood in disk mode: refused 413 early (at most maxParts look-alikes), connection: close, and no folder left.
    {
      const limFlood = { ...LIM, maxParts: 8, filesToDisk: true as const }
      let yielded = 0
      const { ev, resHeaders } = makeEvent({ 'content-type': 'multipart/form-data; boundary=b' }, (async function* () {
        yielded++; yield Buffer.from('--b\r\nContent-Disposition: form-data; name="file"; filename="flood.wav"\r\n\r\n')
        for (let i = 0; i < 200; i++) { yielded++; yield Buffer.from('\r\n--bx') }
        yielded++; yield Buffer.from('\r\n--b--\r\n')
      })())
      await assert.rejects(() => readLimitedForm(ev, limFlood, async () => 'nope'),
        (e: any) => e.statusCode === 413 && e.statusMessage === 'TOO_LARGE' && e.message === LIM.tooLarge)
      assert.equal(resHeaders.connection, 'close', 'look-alike flood (disk): connection: close')
      assert.ok(yielded <= limFlood.maxParts + 2, `disk flood expected early refusal, read ${yielded} chunks`)
      assert.deepEqual(readdirSync(probeTmp), [], 'nothing left behind after look-alike flood in disk mode')
    }

    await assert.rejects(() => readLimitedForm(makeEvent({ 'content-type': ct }, (async function* () {
      yield Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="file"; filename="cut.wav"\r\n\r\n`)
      yield Buffer.alloc(300 * 1024)
      throw Object.assign(new Error('aborted'), { code: 'ECONNRESET' })
    })()).ev, { ...LIM, filesToDisk: true }, async () => 'nope'), (e: any) => e.code === 'ECONNRESET')
    assert.deepEqual(readdirSync(probeTmp), [], 'nothing left behind after client disconnect')

    // Unclosed file part at EOF: callback receives [] and temp dir is still removed.
    const unclosed = await readLimitedForm(makeEvent({ 'content-type': ct }, Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="file"; filename="eof.wav"\r\n\r\npartial`)).ev,
      { ...LIM, filesToDisk: true }, async (parts) => parts.length)
    assert.equal(unclosed, 0)
    assert.deepEqual(readdirSync(probeTmp), [], 'nothing left behind after unclosed file part')
  } finally {
    if (prevTmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = prevTmp
    rmSync(probeTmp, { recursive: true, force: true })
  }
}
console.log('ok  disk mode: private 0700 folder, safe paths, cleanup on success/refusal/413/disconnect/EOF')

const ms = Math.round(performance.now() - t0)
assert.ok(ms < 10_000, `form-check took ${ms} ms (limit 10000)`)
console.log(`form check passed in ${ms} ms`)
