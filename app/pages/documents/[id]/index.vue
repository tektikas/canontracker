<script setup lang="ts">
const { label, medium } = useDocumentTypes()
const route = useRoute()
const me = useMe()
const editor = computed(() => canEdit(me.value))
const { data: doc, error, refresh } = await useFetch(() => `/api/documents/${route.params.id}`)
// :target does not update on client-side navigation, so highlight from the route hash.
const active = computed(() => route.hash.slice(1))
const lineOf = (ev: Record<string, any>) => (ev.start_ms != null ? `At ${clockMs(ev.start_ms)}` : `Line ${ev.start_line}${ev.end_line !== ev.start_line ? `–${ev.end_line}` : ''}`)
// Evidence from this document, any version. One that cites another version is shown as such, never as this text.
const here = (f: Record<string, any>) => f.evidence.filter((ev: any) => ev.document_key === doc.value?.filename)
// Every citation, re-pinned ones too (c181: a fact's history row still opens and marks its quote on the version it came from).
const cites = (f: Record<string, any>) => [...f.evidence, ...f.evidence_history ?? []]
// ?ev=<evidence id> (a citation's link, c192): that citation's own quote is the one marked; others cited in the same passage are
// marked lighter (`also`), so overlapping quotes are all visible. Without it, the first verified quote of the passage.
const quotesHere = computed(() => (doc.value?.facts.flatMap(cites) ?? []).filter(ev => ev.verified && ev.passage_id === active.value))
const activeQuote = computed(() => (quotesHere.value.find(ev => ev.id === route.query.ev) ?? quotesHere.value[0])?.quote)
const alsoQuotes = computed(() => [...new Set(quotesHere.value.map(ev => ev.quote as string))].filter(q => q !== activeQuote.value))
// Unfinished re-review tasks on this document (any version), grouped by the change that caused them.
const { data: allTasks } = await useFetch('/api/tasks', { default: () => [] })
const taskGroups = computed(() => {
  const g = new Map<string, { id: string, statement: string, n: number, first: string }>()
  for (const t of allTasks.value) {
    if (t.filename !== doc.value?.filename || (t.status !== 'open' && t.status !== 'in_progress')) continue
    const x = g.get(t.change_id) ?? { id: t.change_id, statement: t.change_statement, n: 0, first: t.id }
    x.n++
    g.set(t.change_id, x)
  }
  return [...g.values()]
})
const taskTotal = computed(() => taskGroups.value.reduce((n, g) => n + g.n, 0))
// Tags are labels on the document (every version): the organise call never touches text or hash.
const { data: lib, refresh: refreshLib } = await useFetch('/api/library', { default: () => ({ tags: [] as { id: string, name: string }[] }) })
const allTags = computed(() => lib.value.tags as { id: string, name: string }[])
const hasTag = (id: string) => !!doc.value?.tags.some(t => t.id === id)
const tagError = ref('')
async function setTag(id: string, on: boolean) {
  try {
    tagError.value = ''
    await $fetch('/api/library/organise', { method: 'POST', body: { document_ids: [doc.value!.latest.id], [on ? 'add_tags' : 'remove_tags']: [id] } })
    await Promise.all([refresh(), refreshLib()])
  } catch (e) { tagError.value = errorMessage(e) }
}
const latest = computed(() => !doc.value || doc.value.latest.id === doc.value.id)
// Candidates citing any version of this document, waiting in Review (opened filtered to this document).
const pendingHere = computed(() => doc.value?.facts.filter((f: { status: string }) => f.status === 'pending').length ?? 0)
// Facts and notes are only added to the latest version: an older one is already superseded.
const annotate = computed(() => editor.value && latest.value)

type Side = 'facts' | 'notes' | 'images' | 'chat'
const side = ref<Side>(route.query.notes ? 'notes' : route.query.images ? 'images' : 'facts')
// The palette can open a note while this page is already showing: follow the link.
watch(() => route.fullPath, () => { if (route.query.notes) side.value = 'notes' })
const openNotes = computed(() => doc.value?.notes.filter(n => n.status !== 'done').length ?? 0)
const sideTabs = computed(() => [
  { value: 'facts' as Side, label: 'Facts', count: doc.value?.facts.length ?? 0 },
  { value: 'notes' as Side, label: 'Notes', count: openNotes.value },
  { value: 'images' as Side, label: 'Images', count: gallery.value?.images.length ?? 0 },
  { value: 'chat' as Side, label: 'Ask' },
])
// The chat sits in the side panel's Ask tab while the panel is beside the text (wide screens); ⌘/Ctrl+J, the floating button
// and "Research this" switch to it. Narrower, the panel drops below the text and they open the drawer instead.
const chat = useChat()
const wide = ref(false)
onMounted(() => {
  const mq = matchMedia('(min-width: 901px)')
  wide.value = mq.matches
  mq.addEventListener('change', e => { wide.value = e.matches })
})
useChatDock('reader', () => wide.value)
watch(() => chat.value.tick, async () => {
  if (chat.value.dock !== 'reader') return
  side.value = 'chat'
  await nextTick()
  document.querySelector<HTMLTextAreaElement>('.side-chat textarea')?.focus({ preventScroll: true })
})
// What this page is about, attached to a question as removable chips: the document, and the passage in the address.
useChatContext(() => {
  if (!doc.value) return []
  const p = doc.value.passages.find(x => x.id === active.value)
  return [{ type: 'document' as const, id: doc.value.id, label: doc.value.title },
    ...(p ? [{ type: 'passage' as const, id: p.id, label: `${doc.value.title}, line ${p.start_line}${p.end_line !== p.start_line ? `–${p.end_line}` : ''}` }] : [])]
})
// This version's image history (uploads and generated together); one of them may be the cover.
const { data: gallery, refresh: refreshImages } = await useFetch('/api/images', { query: computed(() => ({ target_type: 'document', target_id: String(route.params.id) })) })
const coverChanged = () => Promise.all([refresh(), refreshImages()])
const sortedNotes = computed(() => [...(doc.value?.notes ?? [])].sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done')))

// The last thing added here, with a link to where it now shows up.
const added = ref<{ kind: 'fact' | 'note', text: string, to: 'canon' | 'review' | 'note', entity?: { id: string, name: string } }>()
const lookup = useEntityLookup()
async function onSaved(kind: 'fact' | 'note', r: Record<string, any>) {
  await Promise.all([refresh(), refreshNuxtData('stats'), kind === 'fact' ? refreshEntities() : null])
  const e = kind === 'fact' && r.to === 'canon' ? lookup.value.byName.get(normName(r.subject)) : undefined
  added.value = { kind, text: kind === 'fact' ? r.statement : r.body, to: kind === 'note' ? 'note' : r.to, entity: e && { id: e.id, name: e.name } }
  if (kind === 'note') side.value = 'notes'
}
async function showNotes(passageId: string) {
  side.value = 'notes'
  await nextTick()
  const el = document.querySelector<HTMLElement>(`.notes-list [data-anchor="${passageId}"] .note`)
  el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  el?.focus({ preventScroll: true })
}

// A cover (uploaded or generated) is editorial: shown above the source, never written into it.
const generator = ref<{ open: () => void }>()
// Create entity from this document (c169): the AI's page proposal, sent to Review by the person.
const fromDoc = ref<{ open: (d: { id: string, title: string }) => void }>()
// Change type (c190): the same dialog as the Library's. The AI starts reading the document again when it moves back to Works or World.
const typeDlg = ref<{ open: (d: { id: string, title: string, kind: string, origin: string, type: LibraryType, work_state: WorkState | null }[]) => void }>()
const docType = computed(() => (doc.value?.type ? { type: doc.value.type, state: doc.value.work_state ?? null, text: label({ ...doc.value, type: doc.value.type }), icon: typeIcon({ ...doc.value, type: doc.value.type }) } : null))
const typed = ref<{ ok: string | null, failed: string | null }>()
// The notice is about the document it was made on: another document (the version picker, a link) starts without it.
watch(() => route.params.id, () => { typed.value = undefined })
const changeType = () => { if (doc.value && docType.value) typeDlg.value?.open([{ id: doc.value.latest.id, title: doc.value.title, kind: doc.value.kind, origin: doc.value.origin, type: docType.value.type, work_state: docType.value.state }]) }
// What changed here is told to the Library (client-side state): back on a Library still filtered on the old type, it clears the
// filter and says so rather than hiding the document (library.vue, `movedOnPage`).
const movedOnPage = useState<{ id: string, title: string, text: string }[]>('library-type-moved', () => [])
async function typeChanged(r: TypeChange) {
  movedOnPage.value = r.changed.filter(c => c.outcome !== 'failed').map(c => ({ id: c.id, title: c.title, text: label({ type: c.type_to, work_state: c.state_to, kind: c.kind_to }) }))
  for (const c of r.changed) if (c.extraction) extractions.track(c.id, c.extraction, { title: c.title })
  typed.value = typeChangeText(r, medium.value) // a failed document is said here, with its reason, never closed silently
  await Promise.all([refresh(), refreshNuxtData('stats')])
}
const unquotedChanged = () => Promise.all([refresh(), refreshNuxtData('stats')])
const undo = ref('')
async function undoRemove() {
  const id = undo.value
  undo.value = ''
  try {
    await $fetch(`/api/images/${id}/apply`, { method: 'POST', body: { undo: true } })
    await coverChanged()
  } catch (e) {
    coverError.value = errorMessage(e)
  }
}
// Upload onto the cover (button or drop on the cover or its empty slot): the first image becomes the cover at once.
const coverInput = ref<HTMLInputElement>()
async function uploadCover(files: File[]) {
  coverError.value = ''
  if (!files.length) return
  const problem = files.map(imageUploadProblem).find(Boolean)
  if (problem) {
    coverError.value = problem
    return
  }
  coverBusy.value = true
  undo.value = ''
  try {
    const r = await sendImages('document', doc.value!.id, files.slice(0, IMAGE_BATCH_FILES), { apply: true })
    const refused = r.results.find(x => x.status === 'refused')
    if (refused) coverError.value = `${refused.name}: ${refused.message}`
    await coverChanged()
  } catch (e) {
    coverError.value = errorMessage(e)
  } finally {
    coverBusy.value = false
  }
}
function onCoverPick(ev: Event) {
  const input = ev.target as HTMLInputElement
  uploadCover([...input.files ?? []])
  input.value = ''
}
const { over: overCover, on: coverDrop } = useFileDrop(uploadCover, () => editor.value)
const coverBusy = ref(false)
const coverError = ref('')
async function removeCover() {
  coverBusy.value = true
  coverError.value = ''
  try {
    const id = doc.value!.cover!.id
    await $fetch(`/api/images/${id}/apply`, { method: 'DELETE' })
    await coverChanged()
    undo.value = id
  } catch (e) {
    coverError.value = errorMessage(e)
  } finally {
    coverBusy.value = false
  }
}
// A background extraction of this version (an upload, or Try again) shows its status in the header; its candidates appear when it ends.
const extractions = useExtractions(() => refresh())
// Re-extract: runs extraction again on the latest version in the background (a long chapter can take over a minute, past
// what a proxy waits for one request); the header's status follows it and its candidates appear when it ends.
// It only ever adds pending candidates.
const reextracting = ref(false)
const reextracted = ref<{ tone: 'info' | 'warn' | 'bad', text: string, review?: boolean }>()
async function reextract() {
  reextracting.value = true
  reextracted.value = undefined
  try {
    await extractions.retry(doc.value!.id)
    reextracted.value = { tone: 'info', text: 'The AI is reading the latest version. New candidates go to review when it finishes.', review: true }
  } catch (e) {
    reextracted.value = { tone: 'bad', text: errorMessage(e) }
  } finally {
    reextracting.value = false
  }
}
// Upload new version: the file picked becomes this document's next version whatever its own name (the document keeps its name
// and folder); the AI reads it in the background and the header's status follows it. Text that reads as the latest version is skipped.
const versionInput = ref<HTMLInputElement>()
const versionBusy = ref(false)
const versioned = ref<{ tone: 'info' | 'bad', text: string }>()
async function uploadVersion(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  versioned.value = undefined
  const problem = AUDIO_UPLOAD.test(file.name) ? 'Audio becomes a recording of its own: upload it in the Library.' : uploadProblem(file)
  if (problem) return (versioned.value = { tone: 'bad', text: problem })
  versionBusy.value = true
  try {
    const form = new FormData()
    form.append('files', file, file.name)
    form.append('document_id', doc.value!.latest.id)
    form.append('background', '1')
    const r = (await $fetch<{ results: Record<string, any>[] }>('/api/documents', { method: 'POST', body: form })).results[0]!
    if (r.status === 'error') versioned.value = { tone: 'bad', text: r.error }
    else if (r.status === 'duplicate') versioned.value = { tone: 'info', text: `${file.name} reads the same as v${r.same_as.version}, so no version was added.` }
    else {
      if (r.extraction) extractions.track(r.document_id, r.extraction, { filename: doc.value!.name, title: r.title, version: r.version })
      await navigateTo(`/documents/${r.document_id}`)
    }
  } catch (e) {
    versioned.value = { tone: 'bad', text: errorMessage(e) }
  } finally {
    versionBusy.value = false
  }
}
// Archive hides the document from the Library, reading order and book exports; canon citing it stays canon. Unarchive brings it back.
const archiveError = ref('')
async function setArchived(on: boolean) {
  archiveError.value = ''
  try {
    await $fetch('/api/library/organise', { method: 'POST', body: { document_ids: [doc.value!.latest.id], archived: on } })
    await refresh()
  } catch (e) { archiveError.value = errorMessage(e) }
}
// A recording: the full player shares the one audio element with the passages' play buttons.
const clip = useClip()
const audioEl = ref<HTMLAudioElement | null>(null)
watch(audioEl, a => clip.attach(a))
onBeforeUnmount(() => clip.attach(null))
const transcribing = ref(false)
const transcribed = ref<{ tone: 'info' | 'bad', text: string }>()
async function transcribeAgain() {
  transcribing.value = true
  transcribed.value = undefined
  try {
    const r = await $fetch(`/api/documents/${doc.value!.id}/transcribe`, { method: 'POST' }) as Record<string, any>
    if (r.status === 'duplicate') transcribed.value = { tone: 'info', text: `The new transcript reads the same as v${r.same_as.version}, so no version was added.` }
    else await navigateTo(`/documents/${r.document_id}`)
  } catch (e) {
    transcribed.value = { tone: 'bad', text: errorMessage(e) }
  } finally {
    transcribing.value = false
  }
}
const readerBox = ref<HTMLElement>()
const pickVersion = (id: string) => navigateTo(`/documents/${id}`)
</script>

<template>
  <UiPanel v-if="error">
    <UiEmptyState title="Document not found" icon="file">
      It may have been removed, or it belongs to another project.
      <template #actions><UiButton to="/library">Back to the library</UiButton></template>
    </UiEmptyState>
  </UiPanel>
  <template v-else-if="doc">
    <nav class="crumbs small" aria-label="Breadcrumb">
      <NuxtLink to="/library">Library</NuxtLink><span aria-hidden="true">/</span>
      <template v-if="doc.folder"><NuxtLink :to="`/library?folder=${doc.folder.id}`">{{ doc.folder.path }}</NuxtLink><span aria-hidden="true">/</span></template>
      <span :title="doc.name">{{ doc.title }}</span>
    </nav>
    <UiPageHeader :title="doc.title">
      <span class="meta">
        <template v-if="docType">
          <button v-if="editor" type="button" class="type-badge" :title="`${docType.text}. Change type`" :aria-label="`${docType.text}. Change type`" data-test="doc-type" @click="changeType"><UiBadge :tone="docType.type === 'works' ? 'accent' : 'neutral'"><UiIcon :name="docType.icon" :size="12" />{{ docType.text }}</UiBadge></button>
          <span v-else data-test="doc-type"><UiBadge :tone="docType.type === 'works' ? 'accent' : 'neutral'"><UiIcon :name="docType.icon" :size="12" />{{ docType.text }}</UiBadge></span>
          <button v-if="editor" type="button" class="type-change small" data-test="doc-change-type" @click="changeType">Change type</button>
          <UiButton v-if="editor && latest" size="sm" icon="entities" data-test="doc-create-entity" title="The AI lists the entities this document mentions and finds each one’s facts; they go to Review as candidates" @click="fromDoc?.open({ id: doc.latest.id, title: doc.title })">Create entity</UiButton>
        </template>
        <select v-if="doc.versions.length > 1" class="version-pick" aria-label="Version" :value="doc.id" @change="pickVersion(($event.target as HTMLSelectElement).value)">
          <option v-for="v in doc.versions" :key="v.id" :value="v.id">v{{ v.version }}{{ v.id === doc.latest.id ? ' · latest' : '' }} · {{ shortDate(v.imported_at) }}</option>
        </select>
        <UiBadge v-else>v{{ doc.version }}</UiBadge>
        <span v-for="t in doc.tags" :key="t.id" class="tag-chip">
          <NuxtLink :to="{ path: '/library', query: { tag: t.id } }" :title="`Show every document tagged ${t.name}`"><UiBadge :tone="(t.color as TagTone)">{{ t.name }}</UiBadge></NuxtLink>
          <button v-if="editor" type="button" class="tag-x" :aria-label="`Remove tag ${t.name}`" title="Remove tag" @click="setTag(t.id, false)"><UiIcon name="close" :size="12" /></button>
        </span>
        <span v-if="tagError" class="field-error" role="alert">{{ tagError }}</span>
        <UiMenu v-if="editor" label="Tags" class="tag-menu">
          <template #trigger><UiIcon name="tag" :size="14" />{{ doc.tags.length ? 'Tags' : 'Add tag' }}</template>
          <template #default>
            <button v-for="t in allTags" :key="t.id" type="button" class="menu-item" role="menuitemcheckbox" :aria-checked="hasTag(t.id)" @click="setTag(t.id, !hasTag(t.id))">
              <UiIcon :name="hasTag(t.id) ? 'checked' : 'square'" :size="16" />{{ t.name }}
            </button>
            <p v-if="!allTags.length" class="menu-label">No tags yet.</p>
            <NuxtLink to="/library" class="menu-item"><UiIcon name="tag" :size="16" />Manage tags in Library</NuxtLink>
          </template>
        </UiMenu>
        <UiBadge v-if="doc.recording" tone="good" title="The transcript is the source: quotes match it word for word. Transcribing again makes a new version; it is never edited.">Read-only transcript</UiBadge>
        <UiBadge v-else tone="good" :title="doc.origin === 'written' ? 'Each save is a new version; saved versions never change' : 'CanonTracker never edits imported sources; Edit saves your changes as a new version'">{{ doc.origin === 'written' ? 'Saved version' : 'Read-only source' }}</UiBadge>
        <span v-if="doc.origin === 'written'" class="small muted">Written in CanonTracker<template v-if="doc.created_by_name"> by {{ doc.created_by_name }}</template>, {{ shortDate(doc.imported_at) }}</span>
        <ExtractionStatus :id="doc.id" />
        <NuxtLink v-if="pendingHere" :to="`/review?doc=${doc.latest.id}`" class="small" data-test="review-doc">Review {{ pendingHere }} from this document</NuxtLink>
        <span class="mono faint" :title="`sha256 ${doc.sha256}`">sha256 {{ String(doc.sha256).slice(0, 12) }}…</span>
      </span>
      <template #actions>
        <a v-if="doc.original" class="btn" :href="`/api/documents/${doc.id}/original`" download title="The .docx exactly as it was uploaded. The text here was converted from it."><UiIcon name="download" :size="16" />Original Word file</a>
        <UiButton icon="history" :to="`/documents/${doc.id}/history`">History<template v-if="doc.versions.length > 1"> · {{ doc.versions.length }}</template></UiButton>
        <template v-if="editor">
          <UiButton v-if="latest" icon="refresh" :loading="reextracting" :title="'Run extraction again; new candidates go to review'" @click="reextract">Re-extract</UiButton>
          <UiButton v-if="latest && !doc.recording" icon="review" :to="`/write?doc=${doc.latest.id}`">Edit</UiButton>
          <UiButton v-if="!doc.recording" icon="upload" :loading="versionBusy" title="Pick a file to save as the next version of this document, whatever its name" @click="versionInput?.click()">Upload new version</UiButton>
          <!-- Phones: the empty cover slot gives way to this, so the story text starts higher. -->
          <UiMenu v-if="!doc.cover" label="Add cover" class="cover-menu">
            <template #trigger><UiIcon name="image" :size="16" />Add cover</template>
            <template #default="{ close }">
              <button type="button" class="menu-item" :disabled="coverBusy" @click="close(); coverInput?.click()"><UiIcon name="upload" :size="16" />Upload cover</button>
              <button type="button" class="menu-item" :disabled="coverBusy" @click="close(); generator?.open()"><UiIcon name="image" :size="16" />Generate cover</button>
            </template>
          </UiMenu>
          <UiButton v-if="!doc.archived_at" icon="archive" variant="ghost" title="Hide from the Library, reading order and book exports. Canon citing it stays canon." @click="setArchived(true)">Archive</UiButton>
        </template>
      </template>
    </UiPageHeader>
    <ImageGenerator v-if="editor" :id="doc.id" ref="generator" type="document" @changed="coverChanged" />
    <EntityFromDocument v-if="editor" ref="fromDoc" />
    <LibraryTypeDialog v-if="editor" ref="typeDlg" @changed="typeChanged" />
    <UndoToast v-if="undo" message="Cover removed. It stays in Images." @undo="undoRemove" @close="undo = ''" />
    <input v-if="editor" ref="coverInput" type="file" :accept="IMAGE_UPLOAD_TYPES.join(',')" hidden @change="onCoverPick">
    <input v-if="editor && !doc.recording" ref="versionInput" type="file" :accept="TEXT_ACCEPT" hidden aria-label="Upload new version" @change="uploadVersion">
    <p v-if="versioned" class="notice gap" :class="versioned.tone" :role="versioned.tone === 'bad' ? 'alert' : 'status'"><UiIcon :name="versioned.tone === 'bad' ? 'conflicts' : 'upload'" :size="16" /><span>{{ versioned.text }}</span></p>
    <p v-if="doc.archived_at" class="notice warn gap" role="status">
      <UiIcon name="archive" :size="16" />
      <span>Archived: hidden from the Library, reading order and book exports. Canon citing it stays canon.</span>
      <UiButton v-if="editor" size="sm" @click="setArchived(false)">Unarchive</UiButton>
    </p>
    <p v-if="archiveError" class="field-error" role="alert">{{ archiveError }}</p>

    <figure v-if="doc.cover" class="cover panel" :class="{ over: overCover }" v-on="coverDrop">
      <img :src="doc.cover.url" :alt="doc.cover.caption || `Cover for ${doc.title}`">
      <span v-if="overCover" class="cover-drop" aria-hidden="true"><UiIcon name="upload" :size="22" />Drop to replace the cover</span>
      <figcaption>
        <details v-if="doc.cover.source === 'generated'" class="small">
          <summary class="expand"><UiBadge tone="pencil">Generated by AI</UiBadge> Cover by {{ doc.cover.created_by_name ?? 'unknown' }}, {{ shortDate(doc.cover.created_at) }}</summary>
          <p class="prompt">{{ doc.cover.prompt }}</p>
        </details>
        <p v-else class="small up-note">
          <UiBadge><UiIcon name="upload" :size="12" />Uploaded</UiBadge> Cover uploaded by {{ doc.cover.created_by_name ?? 'unknown' }}, {{ shortDate(doc.cover.created_at) }}<template v-if="doc.cover.caption"> · {{ doc.cover.caption }}</template>
        </p>
        <div v-if="editor" class="row">
          <UiButton size="sm" icon="upload" :loading="coverBusy" @click="coverInput?.click()">Replace</UiButton>
          <UiButton size="sm" icon="image" :disabled="coverBusy" @click="generator?.open()">Generate</UiButton>
          <UiButton size="sm" variant="ghost" :disabled="coverBusy" @click="removeCover">Remove cover</UiButton>
        </div>
        <p v-if="coverError" class="field-error" role="alert">{{ coverError }}</p>
      </figcaption>
    </figure>
    <div v-else-if="editor" class="cover-slot" :class="{ over: overCover, live: coverBusy || coverError }" v-on="coverDrop">
      <UiIcon name="image" :size="18" />
      <span class="small muted"><template v-if="overCover">Drop to use it as the cover</template><template v-else>No cover yet.<span class="hide-sm"> Drop an image here, or</span></template></span>
      <div v-if="!overCover" class="row">
        <UiButton size="sm" icon="upload" :loading="coverBusy" @click="coverInput?.click()">Upload cover</UiButton>
        <UiButton size="sm" icon="image" :disabled="coverBusy" @click="generator?.open()">Generate cover</UiButton>
      </div>
      <p v-if="coverError" class="field-error" role="alert">{{ coverError }}</p>
    </div>

    <UiPanel v-if="doc.recording" class="rec">
      <audio ref="audioEl" class="rec-audio" controls preload="metadata" :src="doc.recording.audio" />
      <div class="rec-info">
        <p class="small muted">
          <UiIcon name="mic" :size="14" /> {{ clockMs(doc.recording.duration_ms) }} of audio · {{ counted(doc.passages.length, 'timed passage') }}.
          Transcribed by AI; the transcript is the source, and quotes are checked against it, not the audio.
        </p>
        <p class="small">
          <template v-if="doc.recording.script">Script: <NuxtLink :to="`/documents/${doc.recording.script.id}`">{{ doc.recording.script.title }}</NuxtLink></template>
          <span v-else class="muted">Not compared with a script yet.</span>
        </p>
      </div>
      <div class="row">
        <UiButton icon="dialogue" :to="`/documents/${doc.id}/script`">{{ doc.recording.script ? 'Script vs recording' : 'Compare with a script' }}</UiButton>
        <UiButton v-if="editor && latest" icon="refresh" variant="ghost" :loading="transcribing" title="Transcribe the audio again; a different transcript becomes a new version" @click="transcribeAgain">Transcribe again</UiButton>
      </div>
      <p v-if="transcribed" class="notice" :class="transcribed.tone" :role="transcribed.tone === 'bad' ? 'alert' : 'status'">{{ transcribed.text }}</p>
    </UiPanel>

    <p v-if="taskGroups.length" class="notice warn gap" role="status" data-test="doc-task-notice">
      <UiIcon name="tasks" :size="16" />
      <span v-if="taskGroups.length === 1">{{ counted(taskGroups[0]!.n, 're-review task') }} from change “{{ taskGroups[0]!.statement.length > 70 ? `${taskGroups[0]!.statement.slice(0, 70)}…` : taskGroups[0]!.statement }}”. <NuxtLink :to="`/tasks?change=${taskGroups[0]!.id}&doc=${encodeURIComponent(doc.filename)}`">Open tasks</NuxtLink></span>
      <span v-else>{{ counted(taskTotal, 're-review task') }} from {{ counted(taskGroups.length, 'change') }}. <NuxtLink :to="`/tasks?doc=${encodeURIComponent(doc.filename)}`">Open tasks</NuxtLink></span>
    </p>
    <p v-if="!latest" class="notice warn gap" role="status">
      <UiIcon name="file" :size="16" />
      <span>You’re reading v{{ doc.version }}. The latest is v{{ doc.latest.version }}; new facts and notes go there. <NuxtLink :to="`/documents/${doc.latest.id}`">Open v{{ doc.latest.version }}</NuxtLink></span>
    </p>
    <p v-if="typed?.ok" class="notice ok gap" role="status" data-test="type-ok"><UiIcon name="check" :size="16" /><span>{{ typed.ok }}</span></p>
    <p v-if="typed?.failed" class="notice bad gap" role="alert" data-test="type-failed"><UiIcon name="conflicts" :size="16" /><span>{{ typed.failed }}</span></p>
    <p v-if="reextracted" class="notice gap" :class="reextracted.tone" :role="reextracted.tone === 'bad' ? 'alert' : 'status'">
      <UiIcon :name="reextracted.tone === 'bad' ? 'conflicts' : 'refresh'" :size="16" />
      <span>{{ reextracted.text }} <NuxtLink v-if="reextracted.review" to="/review">Open review</NuxtLink></span>
    </p>
    <p v-if="added" class="notice info gap" role="status">
      <UiIcon name="check" :size="16" />
      <span>
        <b>{{ added.to === 'canon' ? 'Added to canon.' : added.to === 'review' ? 'Sent to review.' : 'Note added.' }}</b>
        {{ added.text }}
        <NuxtLink v-if="added.entity" :to="`/entities/${added.entity.id}`">See {{ added.entity.name }}</NuxtLink>
        <NuxtLink v-else-if="added.to === 'review'" to="/review">Open review</NuxtLink>
      </span>
    </p>

    <PublishedQuotes v-if="latest" :key="doc.id" :doc="doc" :editor="editor" @changed="unquotedChanged" />

    <div class="layout">
      <UiPanel class="doc">
        <ReaderTools :content="doc.content" :passages="doc.passages" :target="readerBox" />
        <p v-if="annotate" class="small faint hint" :class="{ known: doc.facts.length || doc.notes.length }"><UiIcon name="canon" :size="14" />Select words to add a fact, an entity or a note, to research them or to check their continuity. <span class="key-hint">Then press <kbd>F</kbd>, <kbd>E</kbd>, <kbd>N</kbd>, <kbd>R</kbd> or <kbd>C</kbd>.</span></p>
        <p v-else class="small faint hint" :class="{ known: doc.facts.length || doc.notes.length }"><UiIcon name="research" :size="14" />Select words to research them or check their continuity. <span class="key-hint">Then press <kbd>{{ keyLabel('reader.research') }}</kbd> or <kbd>{{ keyLabel('reader.continuity') }}</kbd>.</span></p>
        <div ref="readerBox">
          <PassageReader :doc="doc" :active="active" :quote="activeQuote" :also="alsoQuotes" :annotate="annotate" research :notes="doc.notes" @saved="onSaved" @notes="showNotes" />
        </div>
      </UiPanel>

      <UiPanel as="aside" class="side" :class="{ chatting: side === 'chat' }">
        <UiTabs v-model="side" :items="sideTabs" class="side-tabs" />
        <template v-if="side === 'facts'">
          <p v-if="!doc.facts.length" class="small muted none">No canon facts or pending candidates cite this document.<template v-if="annotate"> Select words in the text to add one.</template></p>
          <ul v-else class="fact-list">
            <li v-for="f in doc.facts" :key="f.id" :class="{ current: cites(f).some((ev: any) => ev.passage_id === active) }">
              <div class="fact-top">
                <UiBadge :tone="f.status === 'canon' ? 'accent' : 'pencil'">{{ f.status === 'canon' ? 'Canon' : 'Pending review' }}</UiBadge>
                <template v-for="ev in here(f)" :key="ev.id">
                  <NuxtLink v-if="ev.document_id !== doc.id" :to="`/documents/${ev.document_id}${ev.passage_id ? `?ev=${ev.id}#${ev.passage_id}` : ''}`" class="small line-link other" :title="ev.document_version < doc.version ? 'Cites an older version of this document. Re-check it still holds.' : undefined">
                    {{ ev.document_version < doc.version ? `Cites v${ev.document_version}, ${lineOf(ev).toLowerCase()} · re-check` : `Cites v${ev.document_version}` }}
                  </NuxtLink>
                  <NuxtLink v-else-if="ev.passage_id" :to="{ query: { ...route.query, ev: ev.id }, hash: `#${ev.passage_id}` }" class="small line-link">{{ lineOf(ev) }}</NuxtLink>
                  <span v-else class="small line-link bad">Quote not found in this source</span>
                </template>
              </div>
              <div class="statement">{{ f.statement }}</div>
              <span v-if="f.origin === 'human'" class="small faint">Added by {{ f.created_by_name ?? 'a teammate' }}</span>
              <span v-else-if="f.origin === 'sample'" class="small faint">Sample canon (preloaded)</span>
              <NuxtLink v-if="f.status === 'pending'" :to="`/review?fact=${f.id}`" class="small">Review this candidate →</NuxtLink>
            </li>
          </ul>
        </template>
        <ChatThread v-else-if="side === 'chat'" v-model:conv="chat.conv" contained class="side-chat">
          <template #empty><p class="small muted chat-empty">Ask about this document. Canon answers from accepted canon only; Research looks outside and never becomes canon. The whole team sees the conversation.</p></template>
        </ChatThread>
        <ImageHistory v-else-if="side === 'images' && gallery" v-model:images="gallery.images" type="document" :id="doc.id" :name="doc.title" noun="cover" :editable="editor" @changed="coverChanged" />
        <template v-else>
          <p v-if="!doc.notes.length" class="small muted none">No notes yet.<template v-if="annotate"> Select words in the text and choose Add note.</template></p>
          <ul v-else class="notes-list">
            <li v-for="n in sortedNotes" :key="n.id" :data-anchor="n.anchor">
              <NoteCard :note="n" @changed="refresh(); refreshNuxtData('stats')" />
            </li>
          </ul>
          <NuxtLink v-if="doc.notes.length" to="/notes" class="small all-notes">All notes in the project →</NuxtLink>
        </template>
      </UiPanel>
    </div>
  </template>
</template>

<style scoped>
.tag-menu :deep(.menu-pop) { min-width: 220px; }
.type-change { padding: 0; border: 0; background: none; color: var(--accent); text-decoration: underline; cursor: pointer; }
.type-badge { padding: 0; border: 0; background: none; cursor: pointer; }
.type-badge:hover :deep(.chip), .type-badge:focus-visible :deep(.chip) { text-decoration: underline; }
.tag-chip { display: inline-flex; align-items: center; gap: 2px; }
.tag-chip a { text-decoration: none; }
.tag-x { display: inline-grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--muted); cursor: pointer; }
.tag-x:hover { color: var(--bad, var(--ink)); background: var(--sunken); }
.crumbs { display: flex; gap: var(--s-2); align-items: center; color: var(--muted); margin-bottom: var(--s-2); }
.crumbs a { color: var(--muted); }
.version-pick { width: auto; min-height: 26px; padding: 1px 28px 1px 8px; font-size: var(--text-xs); font-weight: 600; background-position: right 8px center; }
.meta { display: inline-flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; }
.gap { margin-bottom: var(--s-4); }
.gap svg { flex: none; margin-top: 2px; }
.cover { position: relative; margin: 0 0 var(--s-4); padding: 0; overflow: hidden; }
.cover.over, .cover-slot.over { outline: 2px dashed var(--action-edge); outline-offset: 2px; }
.cover-drop { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: var(--s-2); background: color-mix(in srgb, var(--raised) 80%, transparent); color: var(--accent-strong); font-weight: 600; pointer-events: none; }
.cover-slot { display: flex; flex-wrap: wrap; gap: var(--s-2) var(--s-3); align-items: center; margin: 0 0 var(--s-4); padding: var(--s-3) var(--s-4); border: 1px dashed var(--line-strong); border-radius: var(--r-lg); background: var(--pencil-soft); color: var(--faint); }
.cover-slot .field-error { flex-basis: 100%; margin: 0; }
.up-note { display: flex; flex: 1 1 320px; flex-wrap: wrap; gap: 4px var(--s-2); align-items: center; margin: 0; color: var(--muted); }
.up-note .chip { gap: 4px; }
.cover img { display: block; width: 100%; max-height: 320px; object-fit: cover; background: var(--sunken); }
.cover figcaption { display: flex; flex-wrap: wrap; gap: var(--s-2) var(--s-4); align-items: flex-start; justify-content: space-between; padding: var(--s-3) var(--s-4); border-top: 1px solid var(--line); }
.cover details { flex: 1 1 320px; min-width: 0; }
.cover summary { display: flex; flex-wrap: wrap; gap: 4px var(--s-2); align-items: center; cursor: pointer; color: var(--muted); }
.cover .prompt { margin: var(--s-2) 0 0; padding: var(--s-2) var(--s-3); border-left: 2px solid var(--line-strong); white-space: pre-line; color: var(--muted); overflow-wrap: anywhere; max-width: 70ch; }
.rec { display: grid; gap: var(--s-3); margin-bottom: var(--s-4); }
.rec-audio { width: 100%; }
.rec-info p { margin: 0; }
.rec-info svg { vertical-align: -2px; }
.rec .notice { margin: 0; }
.layout { display: grid; gap: var(--s-4); grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); align-items: start; }
.doc { padding: var(--s-5) var(--s-4); align-self: stretch; background: var(--raised); }
.hint { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 0 0 var(--s-3); padding-left: 10px; }
.side { position: sticky; top: var(--s-5); max-height: calc(100vh - 2 * var(--s-5)); overflow-y: auto; padding-top: var(--s-2); }
.side-tabs { margin-bottom: var(--s-3); }
.side.chatting { display: flex; flex-direction: column; height: calc(100vh - 2 * var(--s-5)); overflow: hidden; padding-bottom: 0; }
.side-chat { flex: 1; min-height: 0; margin: 0 calc(-1 * var(--s-4)); }
.chat-empty { margin: var(--s-2) 0; }
.none { margin: 0; }
.fact-list, .notes-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-2); }
.fact-list li { display: grid; gap: 6px; padding: var(--s-3); border-radius: var(--r-md); border: 1px solid var(--line); }
.fact-list li.current { border-color: var(--accent); background: var(--accent-soft); }
.fact-list .statement { font-size: var(--text-base); line-height: 1.5; }
.fact-top { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; }
.line-link { color: var(--muted); font-variant-numeric: tabular-nums; }
.line-link.bad { color: var(--bad); text-decoration: none; }
.line-link.other { color: var(--warn); }
.all-notes { display: inline-block; margin-top: var(--s-3); }
@media (max-width: 900px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  .side { position: static; max-height: none; }
}
@media (max-width: 720px) {
  .version-pick { min-height: 44px; }
  .type-change, .type-badge { min-height: 44px; padding: 0 var(--s-2); }
  .meta :deep(.btn) { min-height: 44px; }
  .doc { padding: var(--s-3) var(--s-2); }
}
/* "Add cover" is a quiet text button in the action row on phones only; wider screens keep the cover slot with its drop target. */
.cover-menu { display: none; }
.cover-menu :deep(.menu-trigger) { justify-content: center; gap: 6px; width: auto; min-height: 44px; padding: 6px 16px; border-radius: var(--r-pill); color: var(--muted); font-weight: 600; white-space: nowrap; }
.cover-menu :deep(.menu-trigger:hover), .cover-menu :deep(.menu-trigger[aria-expanded=true]) { color: var(--ink); }
.cover-menu :deep(.menu-pop .menu-item) { min-height: 44px; }
@media (max-width: 640px) {
  .cover-menu { display: block; }
  .cover-slot:not(.live) { display: none; } /* it comes back while an upload runs or to show why one failed */
  /* Once the document has facts or notes the reader knows what selecting does: the hint gives the text its room back. */
  .hint.known { display: none; }
}
</style>
