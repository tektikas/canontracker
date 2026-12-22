import { chmod, mkdtemp, open, rm, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { H3Event } from 'h3'

export type FormLimits = {
  maxTotal: number // whole body, bytes
  maxPart: number // any one part (file or field), bytes
  maxParts: number // part markers, including the closing one
  maxField: number // a part without a filename, bytes
  tooLarge: string
  notMultipart: string
}

export type FormFieldPart = { name?: string, filename?: undefined, type?: string, data: Buffer }
export type FormFilePart = { name?: string, filename: string, type?: string, data: Buffer }
export type FormDiskFilePart = { name?: string, filename: string, type?: string, path: string, size: number }
export type FormPart = FormFieldPart | FormFilePart
export type DiskFormPart = FormFieldPart | FormDiskFilePart

const MAX_HEADER_BYTES = 16 * 1024
const DISK_FLUSH_BYTES = 256 * 1024
const EMPTY = Buffer.alloc(0)
const CRLF = Buffer.from('\r\n')
const CRLF2 = Buffer.from('\r\n\r\n')

const S_PREAMBLE = 0, S_AFTER = 1, S_HEADERS = 2, S_BODY = 3, S_EPILOGUE = 4
type State = 0 | 1 | 2 | 3 | 4

type PartMeta = { name?: string, filename?: string, type?: string }

// RFC 2046: boundary is a token or quoted-string, 1-70 chars from a fixed set, no trailing space.
export function parseBoundary(ct: string): string | null {
  const params = ct.trim().match(/^multipart\/form-data\s*((?:;(?:[^;"]|"[^"]*")*)*)$/i)?.[1]
  const found = params?.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(x => x.trim().match(/^boundary=(?:"([^"]*)"|([^"]*))$/i)).filter(Boolean)
  const boundary = found?.length === 1 ? (found[0]![1] ?? found[0]![2]!) : ''
  const quoted = found?.[0]?.[1] !== undefined
  if (!boundary || !/^[0-9A-Za-z'()+_,\-./:=? ]{1,70}$/.test(boundary) || boundary.endsWith(' ') || (!quoted && boundary.includes(' '))) return null
  return boundary
}

function parseDisposition(cd: string): { name?: string, filename?: string } {
  let name: string | undefined, filename: string | undefined
  for (let i = 0; i < cd.length;) {
    while (i < cd.length && (cd[i] === ';' || cd[i] === ' ' || cd[i] === '\t')) i++
    const start = i
    while (i < cd.length && cd[i] !== '=' && cd[i] !== ';') i++
    if (i >= cd.length || cd[i] === ';') { i++; continue }
    const key = cd.slice(start, i).trim().toLowerCase()
    i++
    while (i < cd.length && (cd[i] === ' ' || cd[i] === '\t')) i++
    let val = ''
    if (cd[i] === '"') {
      i++
      while (i < cd.length && cd[i] !== '"') {
        if (cd[i] === '\\' && cd[i + 1] === '"') { val += '"'; i += 2 }
        else val += cd[i++]
      }
      if (cd[i] === '"') i++
      while (i < cd.length && cd[i] !== ';') i++
    } else {
      const vStart = i
      while (i < cd.length && cd[i] !== ';') i++
      val = cd.slice(vStart, i).trim()
    }
    if (key === 'name' && name === undefined) name = val
    else if (key === 'filename' && filename === undefined) filename = val
  }
  return { name, filename }
}

function parseHeaders(raw: Buffer): PartMeta {
  let cd: string | undefined, ct: string | undefined
  for (const line of raw.toString('utf8').split('\r\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).toLowerCase()
    const val = line.slice(colon + 1).trim()
    if (key === 'content-disposition' && cd === undefined) cd = val
    else if (key === 'content-type' && ct === undefined) ct = val
  }
  const meta: PartMeta = {}
  if (cd) {
    const { name, filename } = parseDisposition(cd)
    if (name !== undefined) meta.name = name
    if (filename !== undefined) meta.filename = filename
  }
  if (ct) meta.type = ct
  return meta
}

// Classify the bytes immediately following `--boundary`: `--` closes, `[ \t]*\r\n` opens the next part, anything else is not a delimiter.
function classifyAfter(b: Buffer): { kind: 'close' | 'next', used: number } | { kind: 'false' | 'need', used: number } {
  if (!b.length) return { kind: 'need', used: 0 }
  if (b[0] === 45) {
    if (b.length < 2) return { kind: 'need', used: 0 }
    return b[1] === 45 ? { kind: 'close', used: 2 } : { kind: 'false', used: 0 }
  }
  let i = 0
  while (i < b.length && (b[i] === 32 || b[i] === 9)) {
    if (++i > 128) return { kind: 'false', used: 0 }
  }
  if (i === b.length) return { kind: 'need', used: 0 }
  if (b[i] !== 13) return { kind: 'false', used: 0 }
  if (i + 1 === b.length) return { kind: 'need', used: 0 }
  return b[i + 1] === 10 ? { kind: 'next', used: i + 2 } : { kind: 'false', used: 0 }
}

async function writeAll(handle: FileHandle, bufs: Buffer[]) {
  let i = 0, off = 0
  while (i < bufs.length) {
    const slice = off ? [bufs[i]!.subarray(off), ...bufs.slice(i + 1)] : bufs.slice(i)
    const { bytesWritten } = await handle.writev(slice)
    if (!bytesWritten) throw new Error('Short write to temporary upload file.')
    let rem = bytesWritten
    while (i < bufs.length && rem > 0) {
      const left = bufs[i]!.length - off
      if (rem < left) { off += rem; rem = 0 }
      else { rem -= left; i++; off = 0 }
    }
  }
}

// Read a multipart form with hard limits enforced while the body streams in, so an oversized or endless request is cut
// off with 413 before it is held in memory. With `filesToDisk: true`, file parts stream to a fresh private temp folder
// (`0700`) and the callback receives `{ path, size }`; the folder is always removed in `finally`. Use this for every upload route.
export async function readLimitedForm(event: H3Event, lim: FormLimits & { filesToDisk?: false }): Promise<FormPart[]>
export async function readLimitedForm<T>(event: H3Event, lim: FormLimits & { filesToDisk: true }, fn: (parts: DiskFormPart[]) => Promise<T> | T): Promise<T>
export async function readLimitedForm<T>(
  event: H3Event,
  lim: FormLimits & { filesToDisk?: boolean },
  fn?: (parts: DiskFormPart[]) => Promise<T> | T,
): Promise<FormPart[] | T> {
  const tooLarge = () => {
    setResponseHeader(event, 'connection', 'close') // don't read the rest of the body: close once the 413 is sent
    return createError({ statusCode: 413, statusMessage: 'TOO_LARGE', message: lim.tooLarge })
  }
  const boundary = parseBoundary(getHeader(event, 'content-type') ?? '')
  if (!boundary) throw createError({ statusCode: 400, statusMessage: 'INVALID', message: lim.notMultipart })
  if (Number(getHeader(event, 'content-length') ?? 0) > lim.maxTotal) throw tooLarge()

  const filesToDisk = !!lim.filesToDisk
  const needle = Buffer.from(`\r\n--${boundary}`)
  const N = needle.length
  const parts: (FormPart | DiskFormPart)[] = []

  let dir: string | null = null
  let fileIndex = 0
  let filePath = ''
  let writeBufs: Buffer[] = []
  let writeBytes = 0

  // Kept on an object so TypeScript doesn't narrow across closure mutations (feed / startPart / finishPart).
  const st = {
    state: S_PREAMBLE as State,
    afterFrom: S_PREAMBLE as typeof S_PREAMBLE | typeof S_BODY,
    fileHandle: null as FileHandle | null,
  }
  // Virtual leading CRLF lets the first boundary at byte 0 match the exact same `\r\n--boundary` needle as later parts.
  let carry: Buffer = CRLF
  let afterBuf: Buffer = EMPTY
  let headerBuf: Buffer = EMPTY

  let total = 0, markers = 0, inPart = -CRLF.length // offset the 2-byte virtual CRLF in Preamble
  let meta: PartMeta = {}
  let partChunks: Buffer[] = []
  let partBytes = 0

  const flushFile = async () => {
    if (!st.fileHandle || !writeBufs.length) return
    const bufs = writeBufs
    writeBufs = []
    writeBytes = 0
    await writeAll(st.fileHandle, bufs)
  }

  const startPart = async (m: PartMeta) => {
    meta = m
    partChunks = []
    partBytes = 0
    carry = EMPTY
    if (filesToDisk && m.filename !== undefined) {
      if (!dir) {
        dir = await mkdtemp(join(tmpdir(), 'sb-upload-'))
        await chmod(dir, 0o700)
      }
      // Never use the client's filename on disk.
      filePath = join(dir, `part-${fileIndex++}`)
      st.fileHandle = await open(filePath, 'w', 0o600)
    }
  }

  const emitBody = async (slice: Buffer) => {
    if (!slice.length) return
    partBytes += slice.length
    inPart += slice.length
    if (inPart > lim.maxPart || (meta.filename === undefined && partBytes > lim.maxField)) throw tooLarge()
    if (st.fileHandle) {
      writeBufs.push(slice)
      writeBytes += slice.length
      if (writeBytes >= DISK_FLUSH_BYTES) await flushFile()
    } else {
      partChunks.push(slice)
    }
  }

  const finishPart = async () => {
    if (meta.filename === undefined && partBytes > lim.maxField) throw tooLarge()
    if (st.fileHandle) {
      await flushFile()
      await st.fileHandle.close()
      st.fileHandle = null
      parts.push({ ...meta, filename: meta.filename!, path: filePath, size: partBytes })
    } else {
      const data = partBytes === 0 ? EMPTY : Buffer.concat(partChunks, partBytes)
      parts.push({ ...meta, data } as FormPart)
    }
    partChunks = []
    partBytes = 0
  }

  // Search `carry` + `buf.subarray(pos)` for `needle` without copying `buf`: only a `<= 2*N-2` bridge crosses the join.
  const scanForNeedle = async (buf: Buffer, pos: number, emit: boolean): Promise<{ found: boolean, nextPos: number }> => {
    if (carry.length) {
      const take = Math.min(buf.length - pos, N - 1)
      const bridge = take ? Buffer.concat([carry, buf.subarray(pos, pos + take)]) : carry
      const at = bridge.indexOf(needle)
      if (at !== -1) {
        if (emit) await emitBody(carry.subarray(0, at))
        else { inPart += at; if (inPart > lim.maxPart) throw tooLarge() }
        const consumed = at + N - carry.length
        carry = EMPTY
        return { found: true, nextPos: pos + consumed }
      }
      if (buf.length - pos < N - 1) {
        const safe = Math.max(0, bridge.length - (N - 1))
        if (safe) {
          if (emit) await emitBody(bridge.subarray(0, safe))
          else { inPart += safe; if (inPart > lim.maxPart) throw tooLarge() }
        }
        carry = Buffer.from(bridge.subarray(safe))
        return { found: false, nextPos: buf.length }
      }
      const oldCarry = carry
      carry = EMPTY
      if (emit) await emitBody(oldCarry)
      else { inPart += oldCarry.length; if (inPart > lim.maxPart) throw tooLarge() }
    }
    const idx = buf.indexOf(needle, pos)
    if (idx !== -1) {
      if (emit) await emitBody(buf.subarray(pos, idx))
      else { inPart += idx - pos; if (inPart > lim.maxPart) throw tooLarge() }
      return { found: true, nextPos: idx + N }
    }
    const rem = buf.length - pos
    const keep = Math.min(rem, N - 1)
    const safeEnd = buf.length - keep
    if (safeEnd > pos) {
      if (emit) await emitBody(buf.subarray(pos, safeEnd))
      else { inPart += safeEnd - pos; if (inPart > lim.maxPart) throw tooLarge() }
    }
    // Copy the small tail so we never pin the incoming chunk slab.
    carry = keep ? Buffer.from(buf.subarray(safeEnd)) : EMPTY
    return { found: false, nextPos: buf.length }
  }

  const feed = async (buf: Buffer) => {
    let pos = 0
    while (pos < buf.length) {
      if (st.state === S_EPILOGUE) return
      if (st.state === S_PREAMBLE) {
        const { found, nextPos } = await scanForNeedle(buf, pos, false)
        pos = nextPos
        if (found) { st.state = S_AFTER; st.afterFrom = S_PREAMBLE; afterBuf = EMPTY }
      } else if (st.state === S_BODY) {
        const { found, nextPos } = await scanForNeedle(buf, pos, true)
        pos = nextPos
        if (found) { st.state = S_AFTER; st.afterFrom = S_BODY; afterBuf = EMPTY }
      } else if (st.state === S_AFTER) {
        const take = Math.min(buf.length - pos, 132 - afterBuf.length)
        const combined = afterBuf.length ? Buffer.concat([afterBuf, buf.subarray(pos, pos + take)]) : buf.subarray(pos, pos + take)
        const res = classifyAfter(combined)
        if (res.kind === 'need') {
          afterBuf = Buffer.from(combined)
          pos += take
          continue
        }
        // Count look-alikes toward maxParts too, so a body full of `--boundaryX` is refused early instead of slicing the stream.
        if (++markers > lim.maxParts) throw tooLarge()
        if (res.kind === 'close' || res.kind === 'next') {
          pos += res.used - afterBuf.length
          afterBuf = EMPTY
          if (st.afterFrom === S_BODY) await finishPart()
          if (res.kind === 'close') { st.state = S_EPILOGUE; continue }
          inPart = 0
          headerBuf = EMPTY
          st.state = S_HEADERS
          continue
        }
        // Not a real delimiter: replay the matched needle and buffered bytes into the previous state.
        const replay = afterBuf
        afterBuf = EMPTY
        st.state = st.afterFrom
        if (st.afterFrom === S_BODY) await emitBody(needle)
        else { inPart += needle.length; if (inPart > lim.maxPart) throw tooLarge() }
        if (replay.length) await feed(replay)
      } else if (st.state === S_HEADERS) {
        // Fast path when headers arrive in one chunk: inspect only the first MAX_HEADER_BYTES + 4 bytes without copying the body.
        const need = MAX_HEADER_BYTES + 4 - headerBuf.length
        const sliceEnd = Math.min(buf.length, pos + Math.max(need, 0))
        const probe = headerBuf.length ? Buffer.concat([headerBuf, buf.subarray(pos, sliceEnd)]) : buf.subarray(pos, sliceEnd)
        if (probe.length >= 2 && probe[0] === 13 && probe[1] === 10) {
          pos += 2 - headerBuf.length
          inPart += 2
          if (inPart > lim.maxPart) throw tooLarge()
          headerBuf = EMPTY
          await startPart({})
          st.state = S_BODY
          continue
        }
        const sep = probe.indexOf(CRLF2)
        if (sep !== -1) {
          if (sep > MAX_HEADER_BYTES) throw tooLarge()
          pos += sep + 4 - headerBuf.length
          inPart += sep + 4
          if (inPart > lim.maxPart) throw tooLarge()
          const raw = probe.subarray(0, sep)
          headerBuf = EMPTY
          await startPart(parseHeaders(raw))
          st.state = S_BODY
          continue
        }
        if (probe.length > MAX_HEADER_BYTES + 3) throw tooLarge()
        headerBuf = Buffer.from(probe)
        pos = sliceEnd
      }
    }
  }

  try {
    for await (const raw of bodyChunks(event)) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
      total += chunk.length
      if (total > lim.maxTotal) throw tooLarge()
      await feed(chunk)
    }
    // Match h3: a body ending right on `--boundary` closes the last part; an unclosed part (mid-body/mid-headers) is dropped.
    if (st.state === S_AFTER && st.afterFrom === S_BODY && afterBuf.length === 0) {
      if (++markers > lim.maxParts) throw tooLarge()
      await finishPart()
    } else if (st.fileHandle) {
      await st.fileHandle.close()
      st.fileHandle = null
    }
    if (filesToDisk) return await fn!(parts as DiskFormPart[])
    return parts as FormPart[]
  } finally {
    if (st.fileHandle) await st.fileHandle.close().catch(() => {})
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
