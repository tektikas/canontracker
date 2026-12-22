import type { FormDiskFilePart } from '../../utils/form'

// Dictation and voice questions: a short clip from the browser's microphone (MediaRecorder: WebM/Ogg/MP4) becomes text the
// person reviews before using it. Nothing is stored but the model_calls row. Viewers may use it too (to ask by voice).
// Hourly audio limits per person and project: spendAudio (audio.ts).
const MAX_BYTES = 16 * 1024 * 1024
const DICTATION_MAX_MS = 5 * 60_000
const TOO_LARGE = 'Voice clips can be up to 16 MB.'

export default defineEventHandler(async (event) => {
  spendAudio('dictation', 0)
  return readLimitedForm(event, {
    maxTotal: MAX_BYTES + 16_000, maxPart: MAX_BYTES + 8_000, maxParts: 3, maxField: 100,
    tooLarge: TOO_LARGE, notMultipart: 'Send the clip as a multipart form upload.',
    filesToDisk: true,
  }, async (form) => {
    const file = form.find((p): p is FormDiskFilePart => p.name === 'audio' && Boolean(p.filename))
    if (!file) throw createError({ statusCode: 400, statusMessage: 'NO_FILE', message: 'Attach the recorded clip.' })
    if (file.size > MAX_BYTES) throw createError({ statusCode: 413, statusMessage: 'TOO_LARGE', message: TOO_LARGE })
    const wav = await toMuseWav(file.path, file.filename, { maxMs: DICTATION_MAX_MS, tooLong: 'Voice clips can be up to 5 minutes. Add longer audio as a recording in the Library.' })
    const t = await transcribeAudio(wav, { type: 'dictation', id: newId('dct') })
    return { text: transcriptOf(t.turns).turns.map(x => x.text).join(' '), duration_ms: wav.duration_ms }
  })
})
