/** Resolve labels against the active project, including after a project switch. */
export function useDocumentTypes() {
  const me = useMe()
  const medium = computed(() => me.value?.current?.project.medium)
  const label = (doc: DocumentTypeInfo) => typeLabel(doc, medium.value)
  const standing = (doc: DocumentTypeInfo) => sourceStandingText(doc, medium.value)
  const group = (type: LibraryType, work_state?: WorkState | null) =>
    type === 'works' ? `${label({ type })}s${work_state ? ` · ${work_state}` : ''}` : label({ type })
  const scene = computed(() => {
    const One = label({ type: 'works' })
    const Many = group('works')
    return { One, Many, one: One.toLowerCase(), many: Many.toLowerCase() }
  })
  return { label, standing, group, scene, medium }
}

// Tag colours are design-token tones (DESIGN.md); the names are the palette's (TYPE_COLORS), what a person picks from.
export const TAG_TONES: { value: 'accent' | 'good' | 'warn' | 'bad' | 'pencil', label: string }[] = [
  { value: 'accent', label: 'Marigold' }, { value: 'good', label: 'Green' }, { value: 'warn', label: 'Rust' },
  { value: 'bad', label: 'Red pencil' }, { value: 'pencil', label: 'Pencil' },
]
export type TagTone = typeof TAG_TONES[number]['value']

// "Keep as one document": the uploader sends a whole book as one document instead of splitting it into chapters. Per tab.
export const useKeepWhole = () => useState('upload-keep-whole', () => false)

// Same limits the server applies (server/api/documents/index.post.ts), checked first so a person hears at once.
export const UPLOAD_MAX_BYTES = 4_000_000
// Audio becomes a recording: transcribed, and the transcript is the document (server/api/recordings). Same list as the server.
export const AUDIO_UPLOAD = /\.(wav|mp3|m4a|ogg|oga|opus|webm|flac|aac)$/i
export const AUDIO_MAX_BYTES = 64 * 1024 * 1024
export function uploadProblem(f: File) {
  if (AUDIO_UPLOAD.test(f.name)) return f.size > AUDIO_MAX_BYTES ? `Too big: ${(f.size / 1e6).toFixed(1)} MB, recordings can be up to 64 MB.` : f.size ? null : 'Empty file.'
  const bad = uploadNameProblem(f.name, 'Not a text, Word or audio file: use .md, .txt, .fountain, .yarn, .ink, .csv, .tsv, .json, .docx, or MP3, WAV, M4A, OGG, WebM or FLAC audio.')
  if (bad) return bad
  if (f.size > UPLOAD_MAX_BYTES) return `Too big: ${(f.size / 1e6).toFixed(1)} MB, the limit is 4 MB per file.`
  if (!f.size) return 'Empty file.'
  return null
}

/** Why a canon quote is outdated in version `v` of its source: gone (count 0) or no longer in one place (count 2+). */
export const quoteLost = (count: number, v: number) =>
  count === 0 ? `Quote not in v${v}` : `Quote appears ${count === 2 ? 'twice' : `${count} times`} in v${v}`
