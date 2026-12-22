import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { mkdir, mkdtemp, open, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Audio for Muse Voice Transcribe. The API takes one format only: RIFF/WAVE, mono, 16-bit PCM, 16 or 24 kHz, at most
// 10 minutes and 32 MB per request (dev.meta.ai/docs/speech-to-text). Uploads in other formats are converted with ffmpeg on
// the server; a WAV already in that shape is used as it is (rewritten with a plain 44-byte header). The stored copy is the
// WAV the model heard, so turn timestamps play back exactly.

export const AUDIO_EXTENSIONS = ['wav', 'mp3', 'm4a', 'ogg', 'oga', 'opus', 'webm', 'flac', 'aac'] as const
export const MAX_AUDIO_MS = 30 * 60_000 // one recording; longer than CHUNK_MS is sent in chunks
export const VOICE_REQUEST_MAX_BYTES = 25 * 1024 * 1024 // our gateway's 25 MiB per-request limit (whole request, form included)
export const CHUNK_MS = 3 * 60_000 // 8.64 MB at 24 kHz; stays under the provider's ~120 s request limit and our gateway's 25 MiB per-request limit

const bad = (statusCode: number, statusMessage: string, message: string) => createError({ statusCode, statusMessage, message })
export const UNSUPPORTED = 'Unsupported audio. Upload MP3, WAV, M4A, OGG, WebM or FLAC.'

export interface Wav { rate: number, data: Buffer, duration_ms: number }

/** The PCM inside a WAV, if it is the shape Muse accepts (mono, 16-bit integer PCM, 16 or 24 kHz); otherwise null. */
export function acceptedWav(buf: Buffer): Wav | null {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null
  let fmt: { format: number, channels: number, rate: number, bits: number } | null = null
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('ascii', at, at + 4)
    const size = buf.readUInt32LE(at + 4)
    const body = at + 8
    if (id === 'fmt ' && size >= 16 && body + 16 <= buf.length)
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) }
    if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.channels !== 1 || fmt.bits !== 16 || ![16000, 24000].includes(fmt.rate)) return null
      // A streamed WAV may say 0 or 0xFFFFFFFF here: the data then runs to the end of the file.
      const end = size && body + size <= buf.length ? body + size : buf.length
      const data = buf.subarray(body, end - ((end - body) % 2))
      return { rate: fmt.rate, data, duration_ms: Math.round(data.length / 2 / fmt.rate * 1000) }
    }
    at = body + size + (size % 2)
  }
  return null
}

function writeWavHeader(h: Buffer, rate: number, dataLen: number) {
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + dataLen, 4)
  h.write('WAVEfmt ', 8, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(dataLen, 40)
}

/** A plain WAV file (44-byte header) around 16-bit mono PCM. */
export function wavFile(rate: number, data: Buffer) {
  const out = Buffer.allocUnsafe(44 + data.length)
  writeWavHeader(out, rate, data.length)
  data.copy(out, 44)
  return out
}

const IO_CHUNK = 2 * 1024 * 1024

// Hash in pieces so a 64 MB recording never blocks other requests on the main thread.
async function sha256Async(buf: Buffer) {
  const h = createHash('sha256')
  for (let at = 0; at < buf.length; at += IO_CHUNK) {
    if (at > 0) await new Promise<void>(r => setImmediate(r))
    h.update(buf.subarray(at, at + IO_CHUNK))
  }
  return h.digest('hex')
}

// Inspect only the RIFF/WAVE chunk headers on disk so unreadable or over-long files are caught without loading 64 MB.
async function probeAcceptedWav(handle: FileHandle, fileSize: number): Promise<{ rate: number, offset: number, length: number, duration_ms: number } | null> {
  if (fileSize < 44) return null
  const head = Buffer.alloc(12)
  if ((await handle.read(head, 0, 12, 0)).bytesRead < 12) return null
  if (head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') return null
  let fmt: { format: number, channels: number, rate: number, bits: number } | null = null
  const hdr = Buffer.alloc(8)
  const fmtBuf = Buffer.alloc(16)
  for (let at = 12, hops = 0; at + 8 <= fileSize && hops < 1024; hops++) {
    if ((await handle.read(hdr, 0, 8, at)).bytesRead < 8) return null
    const id = hdr.toString('ascii', 0, 4)
    const size = hdr.readUInt32LE(4)
    const body = at + 8
    if (id === 'fmt ' && size >= 16 && body + 16 <= fileSize) {
      if ((await handle.read(fmtBuf, 0, 16, body)).bytesRead < 16) return null
      fmt = { format: fmtBuf.readUInt16LE(0), channels: fmtBuf.readUInt16LE(2), rate: fmtBuf.readUInt32LE(4), bits: fmtBuf.readUInt16LE(14) }
    }
    if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.channels !== 1 || fmt.bits !== 16 || ![16000, 24000].includes(fmt.rate)) return null
      const end = size && body + size <= fileSize ? body + size : fileSize
      const length = end - body - ((end - body) % 2)
      return { rate: fmt.rate, offset: body, length, duration_ms: Math.round(length / 2 / fmt.rate * 1000) }
    }
    at = body + size + (size % 2)
  }
  return null
}

// Read the PCM straight into one canonical WAV buffer in async pieces while hashing, so only one copy ever sits in memory.
async function loadWavFromFile(handle: FileHandle, info: { rate: number, offset: number, length: number, duration_ms: number }): Promise<Wav & { file: Buffer, sha256: string }> {
  const file = Buffer.allocUnsafe(44 + info.length)
  writeWavHeader(file, info.rate, info.length)
  const h = createHash('sha256')
  h.update(file.subarray(0, 44))
  let read = 0
  while (read < info.length) {
    const want = Math.min(IO_CHUNK, info.length - read)
    const { bytesRead } = await handle.read(file, 44 + read, want, info.offset + read)
    if (!bytesRead) throw bad(415, 'UNSUPPORTED', `${UNSUPPORTED} This file could not be read as audio.`)
    h.update(file.subarray(44 + read, 44 + read + bytesRead))
    read += bytesRead
  }
  return { rate: info.rate, data: file.subarray(44), duration_ms: info.duration_ms, file, sha256: h.digest('hex') }
}

// Demuxers ffmpeg may use: plain audio containers only, so a "file" that is really a playlist (HLS, concat) is refused
// instead of being followed to other files or URLs.
const DEMUXERS = 'wav,mp3,mov,ogg,matroska,flac,aac'
const run = (cmd: 'ffmpeg' | 'ffprobe', args: string[]) => new Promise<string>((resolve, reject) =>
  execFile(cmd, ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-format_whitelist', DEMUXERS, ...args],
    { timeout: 120_000, maxBuffer: 1_000_000 }, (e, out) => (e ? reject(e) : resolve(out))))
const unreadable = (e: NodeJS.ErrnoException) => {
  if (e.code === 'ENOENT') {
    console.error('[audio] ffmpeg is not installed, so only mono 16-bit WAV (16 or 24 kHz) can be read')
    throw bad(415, 'UNSUPPORTED', 'This kind of audio can’t be converted right now. Upload a mono 16-bit WAV at 16 or 24 kHz.')
  }
  throw bad(415, 'UNSUPPORTED', `${UNSUPPORTED} This file could not be read as audio.`)
}

/** Any supported upload (file path or Buffer) as the WAV Muse takes. A WAV already in that shape skips ffmpeg. Long audio
 * is refused before any heavy work: the length the container states (ffprobe) is checked first, and the conversion itself
 * stops just past `maxMs` (and at that much WAV), for files that state no length or a wrong one. */
export async function toMuseWav(input: Buffer | string, filename: string, { maxMs = MAX_AUDIO_MS, tooLong }: { maxMs?: number, tooLong?: string } = {}): Promise<Wav & { file: Buffer, sha256: string }> {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? ''
  if (!(AUDIO_EXTENSIONS as readonly string[]).includes(ext)) throw bad(415, 'UNSUPPORTED', UNSUPPORTED)
  const long = (ms: number) => bad(413, 'TOO_LONG', tooLong ?? `Recordings can be up to ${maxMs / 60_000} minutes; this one is ${Math.ceil(ms / 60_000)}.`)
  const readWavPath = async (path: string, requireValid: boolean) => {
    const h = await open(path, 'r')
    try {
      const { size } = await h.stat()
      const info = await probeAcceptedWav(h, size)
      if (!info) {
        if (requireValid) throw bad(415, 'UNSUPPORTED', UNSUPPORTED)
        return null
      }
      if (!info.length) throw bad(422, 'NO_AUDIO', 'The file has no audio.')
      if (info.duration_ms > maxMs) throw long(info.duration_ms)
      return await loadWavFromFile(h, info)
    } finally {
      await h.close()
    }
  }
  if (typeof input === 'string') {
    const direct = await readWavPath(input, false)
    if (direct) return direct
  } else {
    const wav = acceptedWav(input)
    if (wav) {
      if (!wav.data.length) throw bad(422, 'NO_AUDIO', 'The file has no audio.')
      if (wav.duration_ms > maxMs) throw long(wav.duration_ms)
      const hdr = Buffer.allocUnsafe(44)
      writeWavHeader(hdr, wav.rate, wav.data.length)
      const canonical = input.length === 44 + wav.data.length && wav.data.byteOffset === input.byteOffset + 44 && input.subarray(0, 44).equals(hdr)
      const file = canonical ? input : wavFile(wav.rate, wav.data)
      return { rate: wav.rate, data: file.subarray(44), duration_ms: wav.duration_ms, file, sha256: await sha256Async(file) }
    }
  }
  let dir: string | null = null
  try {
    let inPath: string
    if (typeof input === 'string') {
      inPath = input
    } else {
      dir = await mkdtemp(join(tmpdir(), 'sb-audio-'))
      inPath = join(dir, 'in')
      await writeFile(inPath, input)
    }
    const stated = Number.parseFloat(await run('ffprobe', ['-show_entries', 'format=duration', '-of', 'csv=p=0', inPath]).catch(unreadable)) * 1000
    if (stated > maxMs) throw long(stated)
    dir ??= await mkdtemp(join(tmpdir(), 'sb-audio-'))
    const capS = maxMs / 1000 + 1 // one second over, so a longer file still comes out longer than the limit
    const outPath = join(dir, 'out.wav')
    await run('ffmpeg', ['-nostdin', '-i', inPath, '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', '-map_metadata', '-1',
      '-fflags', '+bitexact', '-flags:a', '+bitexact', '-t', String(capS), '-fs', String(44 + capS * 48_000), '-y', outPath]).catch(unreadable)
    return (await readWavPath(outPath, true))!
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true })
  }
}

const CHUNK_QUIET_SEARCH_MS = 15_000
const CHUNK_QUIET_WINDOW_MS = 200

// Quietest 200 ms window within the last 15 s before `maxEnd` (sample indices), returning its midpoint.
// If every window in the search range has the same energy (e.g. uniform silence), cut at `maxEnd`.
function quietCutSample(data: Buffer, rate: number, start: number, maxEnd: number): number {
  const win = Math.floor(rate * CHUNK_QUIET_WINDOW_MS / 1000)
  const search = Math.floor(rate * CHUNK_QUIET_SEARCH_MS / 1000)
  const from = Math.max(start, maxEnd - search)
  if (win <= 0 || maxEnd - from <= win) return maxEnd
  let energy = 0
  for (let i = from; i < from + win; i++) {
    const s = data.readInt16LE(i * 2)
    energy += s * s
  }
  let minEnergy = energy, maxEnergy = energy, bestStart = from, bestEnd = from
  const lastStart = maxEnd - win
  for (let s = from + 1; s <= lastStart; s++) {
    const outSample = data.readInt16LE((s - 1) * 2)
    const inSample = data.readInt16LE((s + win - 1) * 2)
    energy += inSample * inSample - outSample * outSample
    if (energy < minEnergy) { minEnergy = energy; bestStart = s; bestEnd = s }
    else if (energy === minEnergy) {
      if (s === bestEnd + 1) bestEnd = s
      else { bestStart = s; bestEnd = s }
    }
    if (energy > maxEnergy) maxEnergy = energy
  }
  if (minEnergy === maxEnergy) return maxEnd
  return Math.floor((bestStart + bestEnd) / 2) + Math.floor(win / 2)
}

/** Pieces of at most CHUNK_MS, each a WAV of its own, cut at the quietest 200 ms in the last 15 s (no overlap). */
export function* wavChunks(w: Wav) {
  const totalSamples = Math.floor(w.data.length / 2)
  const maxSamples = Math.floor(w.rate * CHUNK_MS / 1000)
  for (let at = 0; at < totalSamples;) {
    const end = at + maxSamples >= totalSamples ? totalSamples : quietCutSample(w.data, w.rate, at, at + maxSamples)
    const slice = w.data.subarray(at * 2, end * 2)
    yield {
      offset_ms: Math.round(at / w.rate * 1000),
      duration_ms: Math.round((end - at) / w.rate * 1000),
      file: wavFile(w.rate, slice),
    }
    at = end
  }
}

// One turn per passage: whitespace folded to single spaces, a leading # dropped (it would turn the passage into a heading).
const cleanTurn = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '')
export interface Turn { start_ms: number, end_ms: number, text: string, speaker: string | null }
/** The transcript document's text: one paragraph per turn, so splitPassages gives exactly one passage per kept turn. */
export function transcriptOf(turns: Turn[]) {
  const kept = turns.map(t => ({ ...t, text: cleanTurn(t.text) })).filter(t => t.text)
  return { content: kept.map(t => t.text).join('\n\n'), turns: kept }
}

// Transcription is paid per second of audio: hourly limits in seconds of audio per person (dictation and recordings apart)
// and per project. ponytail: per-process counters (throttle.ts), a restart forgets them; a shared store for several nodes.
const HOUR = 3_600_000
export const AUDIO_LIMIT_MIN = { dictation: 10, recording: 45, project: 90 }
const perUser = { dictation: fixedWindow(AUDIO_LIMIT_MIN.dictation * 60, HOUR), recording: fixedWindow(AUDIO_LIMIT_MIN.recording * 60, HOUR) }
const perProject = fixedWindow(AUDIO_LIMIT_MIN.project * 60, HOUR)

/** Counts `ms` of audio against the hourly limits, or refuses with 429 and counts nothing. `ms = 0` only checks that a
 * limit isn't used up already (before reading and converting an upload). A failed transcription still counts. */
export function spendAudio(kind: 'dictation' | 'recording', ms: number) {
  const s = Math.ceil(ms / 1000)
  const { user, project } = access()
  const later = (w: number) => { const m = Math.ceil(w / 60_000); return `Try again in ${m} minute${m === 1 ? '' : 's'}.` }
  let wait = perUser[kind](user.id, s, false)
  if (wait) throw bad(429, 'TOO_MANY_REQUESTS', `${kind === 'dictation' ? 'Voice input' : 'Recordings'} can use up to ${AUDIO_LIMIT_MIN[kind]} minutes of audio per person per hour. ${later(wait)}`)
  wait = perProject(project.id, s, false)
  if (wait) throw bad(429, 'TOO_MANY_REQUESTS', `This project can transcribe up to ${AUDIO_LIMIT_MIN.project} minutes of audio per hour. ${later(wait)}`)
  if (s) {
    perUser[kind](user.id, s)
    perProject(project.id, s)
  }
}

export const recordingDir = (projectId = pid()) => join('.data', 'recordings', projectId)
export const audioPath = (sha256: string, projectId = pid()) => join(recordingDir(projectId), `${sha256}.wav`)
export async function storeAudio(sha256: string, file: Buffer) {
  const dir = recordingDir()
  const dest = join(dir, `${sha256}.wav`)
  // Write to a unique temp file in the same folder and rename into place (same pattern as Word originals), so a cut-short
  // write never leaves a truncated file at `dest` or exposes a half-written file to a concurrent upload.
  try {
    await stat(dest)
    return
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  await mkdir(dir, { recursive: true })
  const tmp = `${dest}.${newId('tmp')}`
  try {
    await writeFile(tmp, file)
    await rename(tmp, dest)
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}
export const removeAudioIfUnused = (sha256: string) => {
  if (!useDb().prepare('select 1 from recordings where project_id = ? and audio_sha256 = ?').get(pid(), sha256)) rmSync(audioPath(sha256), { force: true })
}

/** Names the project already knows (wiki pages and their aliases), sent as recognition hints so invented names come out
 * spelled the way the story spells them. A hint, not a guarantee. Muse refuses keywords over 30 characters: see transcriptionHints. */
export function transcriptionKeywords() {
  const { counts } = canonNameCounts()
  return transcriptionHints(listEntities().map((e) => {
    const names = namesOf(e)
    return { title: e.name, names, facts: [...new Set(names.map(normName))].reduce((n, k) => n + (counts.get(k) ?? 0), 0) }
  }))
}

export interface RecordingRow {
  document_id: string, audio_sha256: string, bytes: number, duration_ms: number, original_name: string, model_id: string, mode: string
  session_ids: string, script_key: string | null, created_by: string, created_at: string, project_id: string
}
export const getRecording = (documentId: string) =>
  useDb().prepare('select * from recordings where document_id = ? and project_id = ?').get(documentId, pid()) as unknown as RecordingRow | undefined

/** Transcribe a recording and add the transcript as a document version (importDocument: hash, versions, passages with the
 * turns' times, extraction). `name`/`folderId` pick the document like an upload does: the same name in the same folder is
 * its next version. Nothing is stored when transcription fails. */
export async function importRecording(name: string, wav: Wav & { file: Buffer, sha256: string }, opts: { folderId: string | null, scriptKey: string | null, target: { type: string, id: string }, background?: boolean }) {
  const t = await transcribeAudio(wav, opts.target)
  const { content, turns } = transcriptOf(t.turns)
  await storeAudio(wav.sha256, wav.file)
  try {
    const r = await importDocument(name, content, undefined, opts.folderId, {
      turns, audio_sha256: wav.sha256, bytes: wav.file.length, duration_ms: wav.duration_ms, original_name: name,
      model_id: transcribeModelInfo().id, mode: t.mode, session_ids: t.session_ids, script_key: opts.scriptKey,
    }, undefined, undefined, opts.background)
    return { ...r, duration_ms: wav.duration_ms }
  } finally {
    removeAudioIfUnused(wav.sha256) // a duplicate transcript or a failed import leaves no audio behind
  }
}

/** The script a recording is compared with, by document id (any version of it); null clears the link. */
export function scriptKeyOf(id: unknown) {
  if (id == null || id === '') return null
  const doc = typeof id === 'string' ? useDb().prepare('select filename, origin from documents where id = ? and project_id = ?').get(id, pid()) as { filename: string, origin: string } | undefined : undefined
  if (!doc) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Script document not found.' })
  if (doc.origin === 'recording') throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'Pick a script, not another recording.' })
  return doc.filename
}
