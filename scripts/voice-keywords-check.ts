// Self-check for the recognition hints sent to Muse Voice Transcribe (transcriptionHints, shared/utils/entities.ts; used by
// transcriptionKeywords in server/utils/audio.ts). Run: node scripts/voice-keywords-check.ts
// Muse answers 400 for any keyword over 30 characters, so a long page title must never be sent; its short names still are.
// Over the 100-keyword cap, the most-cited pages win (canon fact count, ties by title), not the alphabetically first.
import assert from 'node:assert/strict'
import { KEYWORD_MAX_CHARS, transcriptionHints } from '../shared/utils/entities.ts'

// Pages as namesOf gives them for the Sherlock canon (title, aliases, analysis name), long ones included: the 5th keyword in
// the live 400 was "a husband and father of two children".
const pages = [
  { title: 'Watson', names: ['Watson', 'Dr. Watson', 'John H. Watson'], facts: 120 },
  { title: 'Sherlock Holmes', names: ['Sherlock Holmes', 'Holmes'], facts: 300 },
  { title: 'Baker Street', names: ['Baker Street', '221B Baker Street'], facts: 12 },
  { title: 'a husband and father of two children', names: ['a husband and father of two children'], facts: 2 }, // 36: dropped
  { title: 'the Fifth Northumberland Fusiliers regiment', names: ['the Fifth Northumberland Fusiliers regiment', 'Fifth Northumberland Fusiliers'], facts: 1 }, // 43 dropped, 30 kept
  { title: 'Mary Morstan', names: ['  Mary   Morstan ', 'Mary Morstan', 'WATSON'], facts: 12 }, // spacing and case duplicates
  { title: 'Ödön', names: ['Ödön Lehel-Szentgyörgyiné Ab'], facts: 0 }, // 28 characters with diacritics: kept
]
const hints = transcriptionHints(pages)
assert.ok(hints.every(h => h.length <= KEYWORD_MAX_CHARS), 'no keyword over 30 characters')
assert.deepEqual(hints, [
  'Sherlock Holmes', 'Holmes', 'Watson', 'Dr. Watson', 'John H. Watson', 'Baker Street', '221B Baker Street', 'Mary Morstan',
  'Fifth Northumberland Fusiliers', 'Ödön Lehel-Szentgyörgyiné Ab',
])
// The count limit holds, counts kept names only, and keeps the most-cited pages: 150 named "Aaa…" with no facts lose to
// 150 cited pages that sort after them by name; ties go by title.
const many = [
  ...Array.from({ length: 150 }, (_, i) => ({ title: `Aaa ${i}`, names: [`Aaa ${i}`], facts: 0 })),
  ...Array.from({ length: 150 }, (_, i) => ({ title: `Zed ${i}`, names: [`Zed ${i}`, `A very long alias for page number ${i}`], facts: 1 + (i % 3) })),
]
const capped = transcriptionHints(many)
assert.equal(capped.length, 100)
assert.ok(capped.every(h => h.startsWith('Zed ')), 'cited pages first')
assert.deepEqual(capped.slice(0, 3), ['Zed 101', 'Zed 104', 'Zed 107'], 'most facts first, ties by title')
assert.deepEqual(transcriptionHints([{ title: 'x', names: ['', '   '], facts: 3 }]), [])

// storeAudio (server/utils/audio.ts): temp file in the same folder + rename; cleanup on cut-short write; skip when final exists.
{
  const { randomUUID } = await import('node:crypto')
  const { mkdtempSync, readdirSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  Object.assign(globalThis, {
    fixedWindow: () => () => 0,
    pid: () => 'prj_test',
    newId: (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
  })
  const { CHUNK_MS, MAX_AUDIO_MS, VOICE_REQUEST_MAX_BYTES, wavChunks, storeAudio, audioPath, recordingDir } = await import('../server/utils/audio.ts')
  const prevCwd = process.cwd()
  const work = mkdtempSync(join(tmpdir(), 'audio-store-check-'))
  process.chdir(work)
  try {
    const sha = 'a'.repeat(64)
    const dir = recordingDir()
    // Cut-short write: writeFile creates the temp file and writes a partial chunk before failing; temp is removed, final absent.
    const partial = (function* () { yield Buffer.from('partial'); throw new Error('disk full') })() as unknown as Buffer
    await assert.rejects(() => storeAudio(sha, partial), /disk full/)
    assert.deepEqual(readdirSync(dir), [], 'cut-short write leaves neither final file nor temp file')

    // Retry after failed write: writes complete file via temp + rename, leaves no temp files.
    const full = Buffer.from('RIFFcomplete-audio-bytes')
    await storeAudio(sha, full)
    assert.deepEqual(readFileSync(audioPath(sha)), full)
    assert.deepEqual(readdirSync(dir), [`${sha}.wav`])

    // Final file already exists: write is skipped and original bytes stay intact.
    await storeAudio(sha, Buffer.from('overwrite-attempt'))
    assert.deepEqual(readFileSync(audioPath(sha)), full)
    assert.deepEqual(readdirSync(dir), [`${sha}.wav`])

    // Concurrent writes of the same audio use unique temp names and leave no temp file behind.
    const sha2 = 'b'.repeat(64)
    await Promise.all([storeAudio(sha2, full), storeAudio(sha2, full)])
    assert.deepEqual(readFileSync(audioPath(sha2)), full)
    assert.deepEqual(readdirSync(dir).sort(), [`${sha}.wav`, `${sha2}.wav`])
  } finally {
    process.chdir(prevCwd)
    rmSync(work, { recursive: true, force: true })
  }

  // wavChunks (server/utils/audio.ts): largest 24 kHz piece + 64 KB form overhead stays under 25 MiB; 30 min → 10 pieces, 10 min → 4 pieces,
  // and a cut falls in a silent gap placed in the last 15 s of a piece.
  {
    const rate = 24_000
    assert.equal(CHUNK_MS, 3 * 60_000)
    const maxPiece = 44 + Math.floor(rate * CHUNK_MS / 1000) * 2
    assert.equal(VOICE_REQUEST_MAX_BYTES, 26_214_400)
    assert.ok(maxPiece + 64 * 1024 < VOICE_REQUEST_MAX_BYTES,
      `largest 24 kHz piece (${maxPiece}) + 64 KB must stay under ${VOICE_REQUEST_MAX_BYTES}`)
    const thirtyMin = { rate, data: Buffer.alloc(MAX_AUDIO_MS / 1000 * rate * 2), duration_ms: MAX_AUDIO_MS }
    const chunks = [...wavChunks(thirtyMin)]
    assert.equal(chunks.length, 10)
    assert.deepEqual(chunks.map(c => c.offset_ms), Array.from({ length: 10 }, (_, i) => i * CHUNK_MS))
    assert.ok(chunks.every(c => c.file.length + 64 * 1024 < VOICE_REQUEST_MAX_BYTES), 'every piece + 64 KB stays under 25 MiB')
    assert.equal(chunks.reduce((n, c) => n + c.file.length - 44, 0), thirtyMin.data.length, 'no PCM lost or doubled')

    // 10 min WAV with loud tone and a 500 ms silent gap at 172.0–172.5 s (inside the last 15 s of piece 1): 4 pieces, cut inside the gap.
    const r16 = 16_000
    const tenMinData = Buffer.alloc(10 * 60 * r16 * 2)
    const samples = new Int16Array(tenMinData.buffer, tenMinData.byteOffset, 10 * 60 * r16)
    for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin(i / 7) * 8000)
    samples.fill(0, 172 * r16, Math.round(172.5 * r16))
    const tenChunks = [...wavChunks({ rate: r16, data: tenMinData, duration_ms: 10 * 60_000 })]
    assert.equal(tenChunks.length, 4, '10 min WAV splits into 4 pieces')
    assert.ok(tenChunks[1]!.offset_ms >= 172_000 && tenChunks[1]!.offset_ms <= 172_500,
      `first cut landed at ${tenChunks[1]!.offset_ms} ms, expected inside silent gap 172000..172500 ms`)
    assert.ok(tenChunks.every(c => c.duration_ms <= CHUNK_MS), 'no piece exceeds CHUNK_MS')
    assert.equal(tenChunks.reduce((n, c) => n + c.file.length - 44, 0), tenMinData.length, 'no overlap or lost PCM')
  }
}

console.log('voice-keywords-check: ok')
