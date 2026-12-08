<script setup lang="ts">
import type { IconName } from '~/components/ui/Icon.vue'
// Every source document, at its latest version, with the labels a team files them under. Folders, tags, kind and title are
// editorial: they never touch a document's text or hash (server/api/library/organise.post.ts). Viewers read only.
useHead({ title: 'Library · CanonTracker' })
const me = useMe()
const editor = computed(() => canEdit(me.value))
// Create entity from this document (row menu, c169): the AI's page proposal, sent to Review by the person.
const fromDoc = ref<{ open: (d: { id: string, title: string }) => void }>()
const { docKind, kinds: kindOptions } = useDocKinds()
const keepWhole = useKeepWhole()
const route = useRoute()
const router = useRouter()
// Archived documents come too (?archived=1): hidden from every count and list unless the Archived filter is on.
const { data: allDocs, refresh: refreshDocs } = await useFetch('/api/documents', { key: 'library-docs', query: { archived: '1' }, default: () => [] })
const docs = computed(() => allDocs.value.filter(d => !d.archived_at))
const archivedDocs = computed(() => allDocs.value.filter(d => d.archived_at))
const { data: lib, refresh: refreshLib } = await useFetch('/api/library', { default: () => ({ folders: [], tags: [], colors: [], kinds: [] }) })
const { data: stats } = await useFetch('/api/stats', { key: 'stats' })
await useTimelines()
const { timelines, branched, name: tlName } = useTimelineNames()
const refreshAll = () => Promise.all([refreshDocs(), refreshLib(), refreshNuxtData('stats'), refreshTimelines()])
// A background extraction finishing changes a row's candidate counts.
const { track } = useExtractions(() => refreshDocs())

// Filters live in the URL so a filtered view can be linked and survives a reload.
const param = (k: string) => computed<string>({
  get: () => (typeof route.query[k] === 'string' ? route.query[k] as string : ''),
  set: v => router.replace({ query: { ...route.query, [k]: v || undefined } }),
})
const folderSel = param('folder') // '' all · 'none' unfiled · folder id (includes its subfolders)
const tagSel = param('tag')
const kindSel = param('kind')
const tlSel = param('timeline') // '' all · 'main' · branch id (the documents on it, not its shared history)
const typeSel = param('type') // '' all · 'works' | 'world' | 'research' | 'notes' · 'works:draft' | 'works:finished' | 'works:published' (shared/utils/document-type.ts)
const staleOnly = computed({ get: () => route.query.stale === '1', set: v => router.replace({ query: { ...route.query, stale: v ? '1' : undefined } }) })
const archivedOnly = computed({ get: () => route.query.archived === '1', set: v => router.replace({ query: { ...route.query, archived: v ? '1' : undefined } }) })
const q = ref(typeof route.query.q === 'string' ? route.query.q : '')
watch(q, v => router.replace({ query: { ...route.query, q: v.trim() || undefined } }))
type SortKey = 'title' | 'updated' | 'citations' | 'stale'
const sort = param('sort')
const sortKey = computed<SortKey>(() => (['title', 'updated', 'citations', 'stale'].includes(sort.value) ? sort.value as SortKey : 'updated'))
const desc = computed(() => (route.query.dir ? route.query.dir === 'desc' : sortKey.value !== 'title'))
function sortBy(k: SortKey) {
  const dir = sortKey.value === k ? (desc.value ? 'asc' : 'desc') : (k === 'title' ? 'asc' : 'desc')
  router.replace({ query: { ...route.query, sort: k, dir } })
}
const ariaSort = (k: SortKey) => (sortKey.value === k ? (desc.value ? 'descending' : 'ascending') : undefined)

type Folder = { id: string, name: string, parent_id: string | null }
const folders = computed(() => lib.value.folders as Folder[])
const folderById = computed(() => new Map(folders.value.map(f => [f.id, f])))
const tops = computed(() => folders.value.filter(f => !f.parent_id))
const childrenOf = (id: string) => folders.value.filter(f => f.parent_id === id)
const folderPath = (id: string | null) => {
  const f = id ? folderById.value.get(id) : undefined
  if (!f) return ''
  const p = f.parent_id ? folderById.value.get(f.parent_id) : undefined
  return p ? `${p.name} / ${f.name}` : f.name
}
const inFolder = (docFolder: string | null, id: string) => docFolder === id || (!!docFolder && folderById.value.get(docFolder)?.parent_id === id)
const folderCount = (id: string) => docs.value.filter(d => inFolder(d.folder_id, id)).length
const tags = computed(() => lib.value.tags as { id: string, name: string, color: TagTone }[])
const tagById = computed(() => new Map(tags.value.map(t => [t.id, t])))
const tagCount = (id: string) => docs.value.filter(d => d.tags.includes(id)).length

type Doc = typeof docs.value[number]
// The type filter: a type, or Works in one state. Counts are of the documents the list shows (the archived ones with Archived on).
const typeMatches = (d: Doc) => { const [t, st] = typeSel.value.split(':'); return d.type === t && (!st || d.work_state === st) }
const typeOptions = computed(() => {
  const list = archivedOnly.value ? archivedDocs.value : docs.value // the same list the rows come from (Archived on shows the archived)
  return DOCUMENT_TYPES.flatMap(t => [{ value: t as string, label: documentTypeText(t, null), n: list.filter(d => d.type === t).length },
    ...(t === 'works' ? WORK_STATES.map(st => ({ value: `works:${st}`, label: `\u2003${documentTypeText('works', st)}`, n: list.filter(d => d.type === 'works' && d.work_state === st).length })) : [])])
})
const shown = computed(() => {
  const s = q.value.trim().toLowerCase()
  const list = (archivedOnly.value ? archivedDocs : docs).value.filter(d =>
    (!folderSel.value || (folderSel.value === 'none' ? !d.folder_id : inFolder(d.folder_id, folderSel.value)))
    && (!tagSel.value || d.tags.includes(tagSel.value))
    && (!kindSel.value || d.kind === kindSel.value)
    && (!tlSel.value || d.timeline_id === tlSel.value)
    && (!typeSel.value || typeMatches(d))
    && (!staleOnly.value || d.stale_facts > 0)
    && (!s || d.title.toLowerCase().includes(s) || d.name.toLowerCase().includes(s)))
  const key: Record<SortKey, (d: Doc) => string | number> = {
    title: d => d.title.toLowerCase(), updated: d => d.imported_at, citations: d => d.canon_facts, stale: d => d.stale_facts,
  }
  const k = key[sortKey.value]
  // Titles sort with numbers in order, and a book split on upload by its chapters' order (byReadingOrder).
  const byTitle = (a: Doc, b: Doc) => byReadingOrder({ folder: null, title: a.title, filename: a.filename }, { folder: null, title: b.title, filename: b.filename })
  return [...list].sort((a, b) => (sortKey.value === 'title' ? byTitle(a, b) : k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : byTitle(a, b)) * (desc.value ? -1 : 1))
})
// Phones: the filters other than the search sit behind one Filter button; it says how many are on, and opens by itself when a
// link arrives already filtered.
const activeFilters = computed(() => [folderSel.value, tagSel.value, kindSel.value, tlSel.value, typeSel.value, staleOnly.value, archivedOnly.value].filter(Boolean).length)
const filtersOpen = ref(activeFilters.value > 0)
const filtered = computed(() => !!(folderSel.value || tagSel.value || kindSel.value || tlSel.value || typeSel.value || staleOnly.value || archivedOnly.value || q.value.trim()))
function clearFilters() {
  q.value = ''
  router.replace({ query: { sort: route.query.sort, dir: route.query.dir } })
}
const versionsTotal = computed(() => docs.value.reduce((n, d) => n + d.version, 0))
const currentFolder = computed(() => (folderSel.value && folderSel.value !== 'none' && folderById.value.get(folderSel.value) ? { id: folderSel.value, label: folderPath(folderSel.value) } : null))
const typeSelText = computed(() => {
  const [t, st] = typeSel.value.split(':')
  return isDocumentType(t) ? documentTypeText(t, isWorkState(st) ? st : null) : ''
})
const viewTitle = computed(() => [typeSelText.value, folderSel.value === 'none' ? 'Unfiled' : currentFolder.value?.label ?? ''].filter(Boolean).join(' › ') || 'All documents')

// The sidebar (c201): the four library types in their fixed order, each with its count, Works with its three states, and inside
// each type the folders that hold documents of that type, counted for that type. Folders have no type: a folder holding Works and
// Notes shows under both; one with no document in its subtree shows once under "Empty folders" (still renamed, deleted, picked).
// A row is a place (type, Works state, folder): clicking it filters to exactly that through the same ?type= and ?folder= the
// toolbar uses. Counts come from the list the rows come from (the archived documents with Archived on).
const listed = computed(() => (archivedOnly.value ? archivedDocs.value : docs.value))
const TYPE_ICONS: Record<LibraryType, IconName> = { works: 'canon', world: 'location', research: 'research', notes: 'note' }
const TYPE_HINTS: Record<LibraryType, string> = {
  works: 'Your story’s own text: chapters, scenes, scripts.',
  world: 'The world’s rules and history: lore, characters, places.',
  research: 'Real-world knowledge you draw on. Never a conflict.',
  notes: 'Ideas and loose information. Not facts.',
}
type PlaceRow = { key: string, kind: 'state' | 'unfiled' | 'folder' | 'new-sub', label: string, path: string, n: number | null, depth: number, type: string, folder: string, on: boolean, f?: Folder }
// Both parameters in one navigation: two setters in a row would each spread the query the other hasn't written yet.
const setPlace = (type: string, folder: string) => router.replace({ query: { ...route.query, type: type || undefined, folder: folder || undefined } })
// A row is marked only when the list shows exactly its place: the same type, Works state and folder. A Works state with a folder
// (only the toolbar can pick it) is no sidebar place, so no row is marked then, and a click on any row goes to that row's place.
const atPlace = (type: string, folder: string) => typeSel.value === type && folderSel.value === folder
const subtree = (list: Doc[], id: string) => list.filter(d => inFolder(d.folder_id, id)).length
const newSubRow = (parent: Folder, at: string, depth: number): PlaceRow[] => editing.value?.kind === 'folder-new' && editing.value.parent === parent.id && editing.value.at === at
  ? [{ key: `new-${parent.id}`, kind: 'new-sub', label: '', path: '', n: null, depth, type: '', folder: '', on: false, f: parent }]
  : []
const typeGroups = computed(() => DOCUMENT_TYPES.map((t) => {
  const list = listed.value.filter(d => d.type === t)
  const folderRow = (f: Folder, n: number, depth: number): PlaceRow => ({ key: f.id, kind: 'folder', label: f.name, path: folderPath(f.id), n, depth, type: t, folder: f.id, on: atPlace(t, f.id), f })
  const unfiled = list.filter(d => !d.folder_id).length
  const rows: PlaceRow[] = [
    ...(t === 'works' ? WORK_STATES.map(st => ({ key: st, kind: 'state' as const, label: WORK_STATE_LABELS[st], path: WORK_STATE_LABELS[st], n: list.filter(d => d.work_state === st).length, depth: 1, type: `works:${st}`, folder: '', on: atPlace(`works:${st}`, '') })) : []),
    ...(unfiled ? [{ key: 'none', kind: 'unfiled' as const, label: 'Unfiled', path: 'Unfiled', n: unfiled, depth: 1, type: t, folder: 'none', on: atPlace(t, 'none') }] : []),
    ...tops.value.flatMap((f) => {
      const n = subtree(list, f.id)
      if (!n) return []
      const kids = childrenOf(f.id).map(c => ({ c, n: subtree(list, c.id) })).filter(k => k.n)
      return [folderRow(f, n, 1), ...kids.map(k => folderRow(k.c, k.n, 2)), ...newSubRow(f, t, 2)]
    }),
  ]
  return { type: t, n: list.length, on: atPlace(t, ''), rows }
}))
const emptyRows = computed<PlaceRow[]>(() => {
  const row = (f: Folder, depth: number, path: string): PlaceRow => ({ key: f.id, kind: 'folder', label: depth ? f.name : path, path, n: null, depth, type: '', folder: f.id, on: atPlace('', f.id), f })
  return tops.value.flatMap((f) => {
    if (!subtree(listed.value, f.id)) return [row(f, 0, f.name), ...childrenOf(f.id).map(c => row(c, 1, folderPath(c.id))), ...newSubRow(f, 'empty', 1)]
    return childrenOf(f.id).filter(c => !subtree(listed.value, c.id)).map(c => row(c, 0, folderPath(c.id)))
  })
})
// A click on the row that is already on goes one step out: a folder or a state to its type, a type to all documents.
function pickRow(r: PlaceRow) {
  if (!r.on) return setPlace(r.type, r.folder)
  setPlace(r.type.split(':')[0] ?? '', '')
}
const pickType = (t: LibraryType, on: boolean) => setPlace(on ? '' : t, '')
// The phone's one select for the same places (the sidebar sits below the documents there).
const placeValue = computed(() => `${typeSel.value}|${folderSel.value}`)
const placeKnown = computed(() => placeValue.value === '|' || typeGroups.value.some(g => placeValue.value === `${g.type}|` || g.rows.some(r => r.kind !== 'new-sub' && `${r.type}|${r.folder}` === placeValue.value))
  || emptyRows.value.some(r => `|${r.folder}` === placeValue.value))
function pickPlace(v: string) {
  const [type = '', folder = ''] = v.split('|')
  setPlace(type, folder)
}

// Selection and bulk actions.
const selected = ref<Set<string>>(new Set())
watch([docs, archivedOnly], () => { selected.value = new Set([...selected.value].filter(id => shown.value.some(d => d.id === id))) })
const allShown = computed(() => shown.value.length > 0 && shown.value.every(d => selected.value.has(d.id)))
function toggle(id: string) {
  const s = new Set(selected.value)
  if (!s.delete(id)) s.add(id)
  selected.value = s
}
function toggleAll() {
  selected.value = allShown.value ? new Set() : new Set(shown.value.map(d => d.id))
}
const selDocs = computed(() => allDocs.value.filter(d => selected.value.has(d.id)))
const status = ref('')
const actionError = ref('')
const working = ref(false)
async function organise(body: Record<string, unknown>, done: string, ids = [...selected.value]) {
  working.value = true
  status.value = ''
  actionError.value = ''
  try {
    await $fetch('/api/library/organise', { method: 'POST', body: { document_ids: ids, ...body } })
    await refreshAll()
    status.value = done
  } catch (e) {
    actionError.value = errorMessage(e)
  } finally {
    working.value = false
  }
}
const nDocs = (n = selected.value.size) => counted(n, 'document')
const moveTo = (id: string | null) => organise({ folder_id: id }, id ? `Moved ${nDocs()} to ${folderPath(id)}.` : `Took ${nDocs()} out of their folders.`)
const setKind = (k: string) => organise({ kind: k }, `Set ${nDocs()} to ${docKind(k).label.toLowerCase()}.`)
const tagState = (id: string) => {
  const n = selDocs.value.filter(d => d.tags.includes(id)).length
  return n === 0 ? 'none' : n === selDocs.value.length ? 'all' : 'some'
}
// Archive hides documents from the Library, reading order and book exports; nothing is deleted and canon citing them stays.
const setArchived = (on: boolean, ids = [...selected.value]) => organise({ archived: on },
  on ? `Archived ${nDocs(ids.length)}. Find ${ids.length === 1 ? 'it' : 'them'} under Archived.` : `Brought back ${nDocs(ids.length)}.`, ids)
// Timelines (server/api/library/timeline.post.ts): every version of each document moves; on the web its accepted canon moves
// with it, and open conflicts the move separates close as resolved_by_timeline.
async function setTimeline(id: string, ids = [...selected.value]) {
  working.value = true
  status.value = ''
  actionError.value = ''
  try {
    const r = await $fetch<{ documents: number, canon_moved: number, conflicts_closed: number }>('/api/library/timeline', { method: 'POST', body: { document_ids: ids, timeline_id: id } })
    await refreshAll()
    status.value = !r.documents ? `Already on ${tlName(id)}.` : [`Put ${nDocs(r.documents)} on ${tlName(id)}.`,
      r.canon_moved ? `${counted(r.canon_moved, 'canon fact')} moved with ${r.documents === 1 ? 'it' : 'them'}.` : '',
      r.conflicts_closed ? `${counted(r.conflicts_closed, 'conflict')} closed: the facts no longer see each other.` : ''].filter(Boolean).join(' ')
  } catch (e) {
    actionError.value = errorMessage(e)
  } finally {
    working.value = false
  }
}
// Type (server/api/library/type.post.ts, shared/utils/document-type.ts): Works (draft | finished | published), World, Research, Notes.
// LibraryTypeDialog asks the route for a preview, words it, and confirms; this is what the page does with the route's answer, one
// line per kind of outcome so a failing document never hides the others.
const typeDlg = ref<{ open: (d: { id: string, title: string, type: LibraryType, work_state: WorkState | null }[], preset?: { type: LibraryType, state?: WorkState | null }) => void }>()
const openType = (list: Doc[], preset?: { type: LibraryType, state?: WorkState | null }) => typeDlg.value?.open(list.map(d => ({ id: d.id, title: d.title, type: d.type, work_state: d.work_state })), preset)
// Whether the type filter, as it stands, hides any of these documents in the list the rows come from (the archived ones with
// Archived on, else the rest): the same list `shown` filters, so an archived row is judged too.
const typeFilterHides = (ids: string[]) => {
  if (!typeSel.value) return false
  const list = archivedOnly.value ? archivedDocs.value : docs.value
  return ids.some((id) => { const d = list.find(x => x.id === id); return !!d && !typeMatches(d) })
}
// A type changed on a document's page (useState, kept across the client-side route change): coming back to a Library still
// filtered on the old type clears that filter and says so, instead of silently hiding the document.
const movedOnPage = useState<{ id: string, title: string, text: string }[]>('library-type-moved', () => [])
onMounted(() => {
  const moved = movedOnPage.value
  movedOnPage.value = []
  if (!moved.length || !typeFilterHides(moved.map(m => m.id))) return
  typeSel.value = ''
  status.value = `${moved.length === 1 ? `“${moved[0]!.title}” is now ${moved[0]!.text}.` : `${counted(moved.length, 'document')} changed type.`} The type filter is cleared so you still see ${moved.length === 1 ? 'it' : 'them'}.`
})
async function typeChanged(r: TypeChange) {
  actionError.value = ''
  for (const c of r.changed) if (c.extraction) track(c.id, c.extraction, { title: c.title })
  await refreshAll()
  const t = typeChangeText(r)
  // A type filter that no longer fits a document that just changed would hide it under "No documents match", which reads as a
  // failed change: clear the filter and say so, so the changed rows stay on screen.
  const hidden = typeFilterHides(r.changed.filter(c => c.outcome !== 'failed').map(c => c.id))
  if (hidden) typeSel.value = ''
  status.value = t.ok ? `${t.ok}${hidden ? ' The type filter is cleared so you still see the change.' : ''}` : ''
  actionError.value = t.failed ?? ''
}
const toggleTag = (id: string) => tagState(id) === 'all'
  ? organise({ remove_tags: [id] }, `Removed “${tagById.value.get(id)?.name}” from ${nDocs()}.`)
  : organise({ add_tags: [id] }, `Tagged ${nDocs()} “${tagById.value.get(id)?.name}”.`)

// Rename in place.
const renaming = ref('')
const renameText = ref('')
async function startRename(d: Doc) {
  renaming.value = d.id
  renameText.value = d.title
  await nextTick()
  document.querySelector<HTMLInputElement>('.rename-input')?.select()
}
async function saveRename(d: Doc) {
  if (renaming.value !== d.id) return
  const t = renameText.value.trim()
  renaming.value = ''
  if (t && t !== d.title) await organise({ title: t }, `Renamed to “${t}”. The file’s text is unchanged.`, [d.id])
}

// Folders and tags.
const uploader = ref<{ pick: () => void }>()
const libError = ref('')
async function call(fn: () => Promise<unknown>) {
  libError.value = ''
  try {
    await fn()
    await refreshAll()
    return true
  } catch (e) {
    libError.value = errorMessage(e)
    return false
  }
}
// One inline editor at a time: a new folder (under a parent or at the top), a folder rename, a new tag, a tag rename.
// `at` keeps a folder's editor in the one sidebar group it was opened from (a folder can show under two types).
const editing = ref<{ kind: 'folder-new' | 'folder-rename' | 'tag-new' | 'tag-rename', id?: string, parent?: string | null, at?: string } | null>(null)
const editText = ref('')
const newTagTone = ref<TagTone>('accent')
async function edit(e: NonNullable<typeof editing.value>, text = '') {
  editing.value = e
  editText.value = text
  libError.value = ''
  if (e.kind === 'tag-new') newTagTone.value = TAG_TONES.find(t => !tags.value.some(x => x.color === t.value))?.value ?? 'accent'
  await nextTick()
  document.querySelector<HTMLInputElement>('.side-input')?.select()
}
let saving = false
async function saveEdit() {
  const e = editing.value
  const name = editText.value.trim()
  if (!e || saving) return
  if (!name) return (editing.value = null)
  saving = true
  const ok = await call(() => e.kind === 'folder-new' ? $fetch('/api/library/folders', { method: 'POST', body: { name, parent_id: e.parent ?? null } })
    : e.kind === 'folder-rename' ? $fetch(`/api/library/folders/${e.id}`, { method: 'PATCH', body: { name } })
      : e.kind === 'tag-new' ? $fetch('/api/library/tags', { method: 'POST', body: { name, color: newTagTone.value } })
        : $fetch(`/api/library/tags/${e.id}`, { method: 'PATCH', body: { name } }))
  saving = false
  if (ok && editing.value === e) editing.value = null
}
async function deleteFolder(f: Folder) {
  const n = folderCount(f.id)
  const to = f.parent_id ? folderPath(f.parent_id) : 'Unfiled'
  if (!(await askConfirm({ title: `Delete the folder “${folderPath(f.id)}”?`, body: `${n ? `Its ${nDocs(n)} move to ${to}. ` : ''}No documents are deleted.`, confirm: 'Delete folder', danger: true }))) return
  call(() => $fetch(`/api/library/folders/${f.id}`, { method: 'DELETE' })).then((ok) => {
    if (ok && folderSel.value === f.id) folderSel.value = f.parent_id ?? ''
  })
}
async function deleteTag(t: { id: string, name: string }) {
  const n = tagCount(t.id)
  if (!(await askConfirm({ title: `Delete the tag “${t.name}”?`, body: `${n ? `It comes off ${nDocs(n)}. ` : ''}No documents are deleted.`, confirm: 'Delete tag', danger: true }))) return
  call(() => $fetch(`/api/library/tags/${t.id}`, { method: 'DELETE' })).then((ok) => {
    if (ok && tagSel.value === t.id) tagSel.value = ''
  })
}
const recolor = (id: string, color: TagTone) => call(() => $fetch(`/api/library/tags/${id}`, { method: 'PATCH', body: { color } }))
const pickTag = (id: string) => { tagSel.value = tagSel.value === id ? '' : id }
</script>

<template>
  <div class="lib">
    <UiPageHeader title="Library">
      <template v-if="docs.length">
        {{ counted(docs.length, 'document') }}, {{ counted(versionsTotal, 'version') }}<template v-if="stats?.recheck_outdated || stats?.recheck_unchanged">, <NuxtLink to="/canon?recheck=1">{{ stats.recheck_outdated ? `${counted(stats.recheck_outdated, 'canon fact')} with outdated evidence` : `${counted(stats.recheck_unchanged, 'unchanged citation')} to confirm` }}</NuxtLink></template>.
        Sources stay read-only: folders, tags and kinds are labels on top of them.
      </template>
      <template v-else>Your team’s lore, scenes and character sheets. Sources stay read-only: folders, tags and kinds are labels on top of them.</template>
      <template v-if="editor" #actions>
        <UiButton icon="review" to="/write">Write a document</UiButton>
        <label class="keep-whole small" title="A whole book in one file is split into one document per chapter unless this is ticked."><input v-model="keepWhole" type="checkbox"> Keep a book as one document</label>
        <UiButton variant="primary" icon="upload" @click="uploader?.pick()">Upload files</UiButton>
      </template>
    </UiPageHeader>

    <AiBlockedNotice v-if="editor" feature="AI extraction and voice transcription" />
    <div v-if="editor" class="up-wrap"><LibraryUpload ref="uploader" :folder="currentFolder" @uploaded="refreshAll" /></div>

    <div class="lib-grid">
      <aside class="panel side" aria-label="Types, folders and tags">
        <section data-test="type-tree">
          <div class="side-head">
            <h2>Types and folders</h2>
            <button v-if="editor" type="button" class="icon-btn sm" aria-label="New folder" title="New folder" @click="edit({ kind: 'folder-new', parent: null, at: 'empty' })"><UiIcon name="plus" :size="16" /></button>
          </div>
          <ul class="side-list" role="list">
            <li><div class="side-row"><button type="button" class="side-item" :class="{ on: atPlace('', '') }" :aria-pressed="atPlace('', '')" data-place="|" data-test="all-documents" @click="setPlace('', '')"><UiIcon name="library" :size="16" /><span class="name">All documents</span><span class="n">{{ listed.length }}</span></button><span v-if="editor" class="menu-slot" /></div></li>
          </ul>
          <div v-for="g in typeGroups" :key="g.type" class="type-group" :data-test="`type-group-${g.type}`">
            <div class="side-row">
              <button type="button" class="side-item type-item" :class="{ on: g.on }" :aria-pressed="g.on" :data-place="`${g.type}|`" data-test="type-item" @click="pickType(g.type, g.on)">
                <UiIcon :name="TYPE_ICONS[g.type]" :size="16" /><span class="name">{{ TYPE_LABELS[g.type] }}</span><span class="n" data-test="n">{{ g.n }}</span>
              </button>
              <span v-if="editor" class="menu-slot" />
            </div>
            <p v-if="!g.n" class="small faint type-hint" data-test="type-hint">{{ TYPE_HINTS[g.type] }}</p>
            <ul v-if="g.rows.length" class="side-list" role="list">
              <li v-for="r in g.rows" :key="r.key" :class="`d${r.depth}`">
                <form v-if="r.kind === 'new-sub'" class="side-form" @submit.prevent="saveEdit">
                  <input v-model="editText" class="side-input" type="text" :aria-label="`New folder in ${r.f!.name}`" placeholder="Subfolder name" maxlength="60" @keydown.esc="editing = null" @blur="saveEdit">
                </form>
                <form v-else-if="r.f && editing?.kind === 'folder-rename' && editing.id === r.f.id && editing.at === g.type" class="side-form" @submit.prevent="saveEdit">
                  <input v-model="editText" class="side-input" type="text" aria-label="Folder name" maxlength="60" @keydown.esc="editing = null" @blur="saveEdit">
                </form>
                <div v-else class="side-row">
                  <button type="button" class="side-item" :class="{ on: r.on, state: r.kind === 'state' }" :aria-pressed="r.on" :data-place="`${r.type}|${r.folder}`" :data-test="r.kind === 'folder' ? 'folder-item' : r.kind === 'state' ? `state-${r.key}` : 'unfiled'" :data-folder="r.f?.id" @click="pickRow(r)">
                    <UiIcon :name="r.kind === 'folder' ? 'folder' : r.kind === 'unfiled' ? 'file' : 'outline'" :size="16" /><span class="name" :title="r.path">{{ r.label }}</span><span class="n" data-test="n">{{ r.n }}</span>
                  </button>
                  <span v-if="editor && !r.f" class="menu-slot" />
                  <UiMenu v-if="editor && r.f" :label="`Folder actions for ${r.f.name}`" class="row-menu">
                    <template #trigger><UiIcon name="more" :size="16" /></template>
                    <template #default="{ close }">
                      <button v-if="!r.f.parent_id" type="button" class="menu-item" @click="close(); edit({ kind: 'folder-new', parent: r.f!.id, at: g.type })"><UiIcon name="plus" :size="16" />New subfolder</button>
                      <button type="button" class="menu-item" @click="close(); edit({ kind: 'folder-rename', id: r.f!.id, at: g.type }, r.f!.name)"><UiIcon name="review" :size="16" />Rename</button>
                      <button type="button" class="menu-item danger" @click="close(); deleteFolder(r.f!)"><UiIcon name="trash" :size="16" />Delete folder</button>
                    </template>
                  </UiMenu>
                </div>
              </li>
            </ul>
          </div>
          <div v-if="emptyRows.length || (editing?.kind === 'folder-new' && !editing.parent)" class="type-group" data-test="empty-folders">
            <h3 class="group-label">Empty folders</h3>
            <ul class="side-list" role="list">
              <li v-for="r in emptyRows" :key="r.key" :class="`e${r.depth}`">
                <form v-if="r.kind === 'new-sub'" class="side-form" @submit.prevent="saveEdit">
                  <input v-model="editText" class="side-input" type="text" :aria-label="`New folder in ${r.f!.name}`" placeholder="Subfolder name" maxlength="60" @keydown.esc="editing = null" @blur="saveEdit">
                </form>
                <form v-else-if="r.f && editing?.kind === 'folder-rename' && editing.id === r.f.id && editing.at === 'empty'" class="side-form" @submit.prevent="saveEdit">
                  <input v-model="editText" class="side-input" type="text" aria-label="Folder name" maxlength="60" @keydown.esc="editing = null" @blur="saveEdit">
                </form>
                <div v-else class="side-row">
                  <button type="button" class="side-item" :class="{ on: r.on }" :aria-pressed="r.on" :data-place="`|${r.folder}`" data-test="folder-item" :data-folder="r.f?.id" @click="pickRow(r)">
                    <UiIcon name="folder" :size="16" /><span class="name" :title="r.path">{{ r.label }}</span>
                  </button>
                  <UiMenu v-if="editor && r.f" :label="`Folder actions for ${r.f.name}`" class="row-menu">
                    <template #trigger><UiIcon name="more" :size="16" /></template>
                    <template #default="{ close }">
                      <button v-if="!r.f.parent_id" type="button" class="menu-item" @click="close(); edit({ kind: 'folder-new', parent: r.f!.id, at: 'empty' })"><UiIcon name="plus" :size="16" />New subfolder</button>
                      <button type="button" class="menu-item" @click="close(); edit({ kind: 'folder-rename', id: r.f!.id, at: 'empty' }, r.f!.name)"><UiIcon name="review" :size="16" />Rename</button>
                      <button type="button" class="menu-item danger" @click="close(); deleteFolder(r.f!)"><UiIcon name="trash" :size="16" />Delete folder</button>
                    </template>
                  </UiMenu>
                </div>
              </li>
              <li v-if="editing?.kind === 'folder-new' && !editing.parent">
                <form class="side-form" @submit.prevent="saveEdit">
                  <input v-model="editText" class="side-input" type="text" aria-label="New folder name" placeholder="Folder name" maxlength="60" @keydown.esc="editing = null" @blur="saveEdit">
                </form>
              </li>
            </ul>
          </div>
          <p v-if="editor && !folders.length && editing?.kind !== 'folder-new'" class="small faint side-hint">Group documents by act, region or team. Folders sit inside each type and go two levels deep.</p>
        </section>

        <section>
          <div class="side-head">
            <h2>Tags</h2>
            <button v-if="editor" type="button" class="icon-btn sm" aria-label="New tag" title="New tag" @click="edit({ kind: 'tag-new' })"><UiIcon name="plus" :size="16" /></button>
          </div>
          <ul class="side-list" role="list">
            <li v-for="t in tags" :key="t.id">
              <form v-if="editing?.kind === 'tag-rename' && editing.id === t.id" class="side-form" @submit.prevent="saveEdit">
                <input v-model="editText" class="side-input" type="text" aria-label="Tag name" maxlength="40" @keydown.esc="editing = null" @blur="saveEdit">
              </form>
              <div v-else class="side-row">
                <button type="button" class="side-item" :class="{ on: tagSel === t.id }" :aria-pressed="tagSel === t.id" @click="pickTag(t.id)">
                  <span class="swatch" :class="t.color" aria-hidden="true" /><span class="name" :title="t.name">{{ t.name }}</span><span class="n">{{ tagCount(t.id) }}</span>
                </button>
                <UiMenu v-if="editor" :label="`Tag actions for ${t.name}`" class="row-menu">
                  <template #trigger><UiIcon name="more" :size="16" /></template>
                  <template #default="{ close }">
                    <button type="button" class="menu-item" @click="close(); edit({ kind: 'tag-rename', id: t.id }, t.name)"><UiIcon name="review" :size="16" />Rename</button>
                    <div class="menu-label">Colour</div>
                    <div class="swatches" role="radiogroup" :aria-label="`Colour for ${t.name}`">
                      <button v-for="c in TAG_TONES" :key="c.value" type="button" role="radio" class="swatch-btn" :aria-checked="t.color === c.value" :aria-label="c.label" :title="c.label" @click="recolor(t.id, c.value)"><span class="swatch" :class="c.value" /></button>
                    </div>
                    <hr class="menu-sep">
                    <button type="button" class="menu-item danger" @click="close(); deleteTag(t)"><UiIcon name="trash" :size="16" />Delete tag</button>
                  </template>
                </UiMenu>
              </div>
            </li>
            <li v-if="editing?.kind === 'tag-new'">
              <form class="side-form" @submit.prevent="saveEdit">
                <input v-model="editText" class="side-input" type="text" aria-label="New tag name" placeholder="Tag name" maxlength="40" @keydown.esc="editing = null">
                <div class="swatches" role="radiogroup" aria-label="Tag colour">
                  <button v-for="c in TAG_TONES" :key="c.value" type="button" role="radio" class="swatch-btn" :aria-checked="newTagTone === c.value" :aria-label="c.label" :title="c.label" @click="newTagTone = c.value"><span class="swatch" :class="c.value" /></button>
                </div>
                <div class="row">
                  <UiButton size="sm" variant="primary" type="submit">Add tag</UiButton>
                  <UiButton size="sm" variant="ghost" @click="editing = null">Cancel</UiButton>
                </div>
              </form>
            </li>
          </ul>
          <p v-if="!tags.length && editing?.kind !== 'tag-new'" class="small faint side-hint">{{ editor ? 'Tags cut across folders: “Act 1”, “Needs a pass”, “Voice recorded”.' : 'No tags yet.' }}</p>
        </section>
        <p v-if="libError" class="field-error" role="alert">{{ libError }}</p>
      </aside>

      <section class="panel flush main" :aria-label="viewTitle">
        <div class="toolbar">
          <label class="search">
            <span class="sr-only">Search titles</span>
            <UiIcon name="search" :size="16" />
            <input v-model="q" type="search" placeholder="Search titles and file names">
          </label>
          <!-- Phones: the search and one Filter button come first so the documents show on the first screen; the rest opens under it. -->
          <button type="button" class="filter-btn" :class="{ on: filtersOpen }" :aria-expanded="filtersOpen" aria-controls="lib-filters" data-test="filter-toggle" @click="filtersOpen = !filtersOpen"><UiIcon name="filter" :size="16" />Filter<span v-if="activeFilters" class="filter-n">{{ activeFilters }}</span></button>
          <div id="lib-filters" class="filters" :class="{ open: filtersOpen }" data-test="filters">
          <!-- Below 900px the sidebar sits under the documents: this one select offers the same places, in the same order. -->
          <select :value="placeValue" class="only-sm" aria-label="Type and folder" data-test="place-filter" @change="e => pickPlace((e.target as HTMLSelectElement).value)">
            <option value="|">All documents ({{ listed.length }})</option>
            <optgroup v-for="g in typeGroups" :key="g.type" :label="`${TYPE_LABELS[g.type]} (${g.n})`">
              <option :value="`${g.type}|`">All {{ TYPE_LABELS[g.type] }} ({{ g.n }})</option>
              <option v-for="r in g.rows.filter(x => x.kind !== 'new-sub')" :key="r.key" :value="`${r.type}|${r.folder}`">{{ r.path }} ({{ r.n }})</option>
            </optgroup>
            <optgroup v-if="emptyRows.some(r => r.kind === 'folder')" label="Empty folders">
              <option v-for="r in emptyRows.filter(x => x.kind === 'folder')" :key="r.key" :value="`|${r.folder}`">{{ r.path }}</option>
            </optgroup>
            <option v-if="!placeKnown" :value="placeValue">{{ viewTitle }}</option>
          </select>
          <select v-model="kindSel" aria-label="Kind">
            <option value="">All kinds</option>
            <option v-for="k in kindOptions" :key="k.value" :value="k.value">{{ k.label }}</option>
          </select>
          <select v-model="typeSel" aria-label="Type" data-test="type-filter">
            <option value="">All types</option>
            <option v-for="o in typeOptions" :key="o.value" :value="o.value">{{ o.label }} ({{ o.n }})</option>
          </select>
          <!-- Below 1120px the Last change / Cited / Re-check column headers are not shown, so their sorting lives here: the same
               sortBy(), the same state (?sort=&dir=), one select for the key and one button for the direction. -->
          <div class="sort-pick" role="group" aria-label="Sort documents">
            <label class="small muted" for="lib-sort">Sort</label>
            <select id="lib-sort" :value="sortKey" aria-label="Sort by" @change="e => { const k = (e.target as HTMLSelectElement).value as SortKey; if (k !== sortKey) sortBy(k) }">
              <option value="title">Title</option>
              <option value="updated">Last change</option>
              <option value="citations">Cited</option>
              <option value="stale">Re-check</option>
            </select>
            <button type="button" class="icon-btn sm" :aria-label="desc ? 'Sorted high to low. Switch to low to high' : 'Sorted low to high. Switch to high to low'" :title="desc ? 'High to low' : 'Low to high'" @click="sortBy(sortKey)"><UiIcon :name="desc ? 'down' : 'up'" :size="16" /></button>
          </div>
          <select v-if="branched" v-model="tlSel" aria-label="Timeline">
            <option value="">All timelines</option>
            <option v-for="t in timelines" :key="t.id" :value="t.id">{{ '— '.repeat(t.depth) }}{{ t.name }}</option>
          </select>
          <select v-if="tags.length" v-model="tagSel" class="only-sm" aria-label="Tag">
            <option value="">All tags</option>
            <option v-for="t in tags" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
          <label class="check"><input v-model="staleOnly" type="checkbox">To re-check only</label>
          <label v-if="archivedDocs.length || archivedOnly" class="check" title="Archived documents are hidden from the Library, reading order and book exports. Canon citing them stays canon."><input v-model="archivedOnly" type="checkbox">Archived ({{ archivedDocs.length }})</label>
          </div>
        </div>

        <div v-if="editor && selected.size" class="selbar" role="region" aria-label="Selected documents">
          <b>{{ selected.size }} selected</b>
          <UiMenu label="Move to folder" class="bar-menu">
            <template #trigger><UiIcon name="folder" :size="16" />Move to</template>
            <template #default="{ close }">
              <button type="button" class="menu-item" @click="close(); moveTo(null)"><UiIcon name="file" :size="16" />Unfiled</button>
              <template v-for="f in tops" :key="f.id">
                <button type="button" class="menu-item" :title="f.name" @click="close(); moveTo(f.id)"><UiIcon name="folder" :size="16" />{{ f.name }}</button>
                <button v-for="c in childrenOf(f.id)" :key="c.id" type="button" class="menu-item indent" :title="c.name" @click="close(); moveTo(c.id)"><UiIcon name="folder" :size="16" />{{ c.name }}</button>
              </template>
              <p v-if="!folders.length" class="menu-label">No folders yet. Create one with New folder in the sidebar.</p>
            </template>
          </UiMenu>
          <UiMenu label="Tag" class="bar-menu">
            <template #trigger><UiIcon name="tag" :size="16" />Tag</template>
            <template #default>
              <button v-for="t in tags" :key="t.id" type="button" class="menu-item" :title="t.name" role="menuitemcheckbox" :aria-checked="tagState(t.id) === 'all' ? 'true' : tagState(t.id) === 'some' ? 'mixed' : 'false'" @click="toggleTag(t.id)">
                <UiIcon :name="tagState(t.id) === 'all' ? 'checked' : 'square'" :size="16" /><span class="swatch" :class="t.color" />{{ t.name }}
                <span v-if="tagState(t.id) === 'some'" class="faint small">some</span>
              </button>
              <p v-if="!tags.length" class="menu-label">No tags yet. Create one under Tags.</p>
            </template>
          </UiMenu>
          <UiMenu label="Set kind" class="bar-menu">
            <template #trigger><UiIcon name="file" :size="16" />Kind</template>
            <template #default="{ close }">
              <button v-for="k in kindOptions" :key="k.value" type="button" class="menu-item" @click="close(); setKind(k.value)"><UiIcon :name="k.icon" :size="16" />{{ k.label }}</button>
            </template>
          </UiMenu>
          <UiMenu v-if="branched" label="Put on timeline" class="bar-menu">
            <template #trigger><UiIcon name="branch" :size="16" />Timeline</template>
            <template #default="{ close }">
              <p class="menu-label">Put on timeline</p>
              <button v-for="t in timelines" :key="t.id" type="button" class="menu-item" :class="{ indent: t.depth > 0 }" :title="t.name" @click="close(); setTimeline(t.id)"><UiIcon :name="t.id === 'main' ? 'outline' : 'branch'" :size="16" />{{ t.name }}</button>
            </template>
          </UiMenu>
          <UiMenu label="Set type" class="bar-menu" data-test="type-menu">
            <template #trigger><UiIcon name="canon" :size="16" />Type</template>
            <template #default="{ close }">
              <template v-for="t in DOCUMENT_TYPES" :key="t">
                <template v-if="t === 'works'">
                  <button v-for="st in WORK_STATES" :key="st" type="button" class="menu-item" :data-test="`bulk-works-${st}`" @click="close(); openType(selDocs, { type: 'works', state: st })"><UiIcon name="library" :size="16" />{{ documentTypeText('works', st) }}</button>
                </template>
                <button v-else type="button" class="menu-item" :data-test="`bulk-${t}`" @click="close(); openType(selDocs, { type: t })"><UiIcon name="library" :size="16" />{{ TYPE_LABELS[t] }}</button>
              </template>
              <p class="menu-label menu-help">Works and World are read by the AI. Research and Notes are searchable and never sent to Review. You confirm before anything changes.</p>
            </template>
          </UiMenu>
          <UiButton v-if="archivedOnly" size="sm" icon="archive" @click="setArchived(false)">Unarchive</UiButton>
          <UiButton v-else size="sm" icon="archive" @click="setArchived(true)">Archive</UiButton>
          <UiButton size="sm" variant="ghost" @click="selected = new Set()">Clear</UiButton>
          <span v-if="working" class="spinner" aria-label="Saving" />
        </div>
        <p v-if="status" class="small status-line" role="status"><UiIcon name="check" :size="14" />{{ status }}</p>
        <p v-if="actionError" class="field-error status-line" role="alert">{{ actionError }}</p>

        <UiEmptyState v-if="!allDocs.length" icon="upload" :title="editor ? 'Drop your lore here' : 'No sources yet'">
          <template v-if="editor">Drag Markdown, text, screenplay (.fountain), dialogue (.yarn, .ink), CSV or Word (.docx) files anywhere on this page, or pick them. A file with a name you already have becomes its next version.</template>
          <template v-else>An editor on your team adds lore and scenes. They show up here as soon as they do.</template>
          <template v-if="editor" #actions>
            <label class="keep-whole small" title="A whole book in one file is split into one document per chapter unless this is ticked."><input v-model="keepWhole" type="checkbox"> Keep a book as one document</label>
        <UiButton variant="primary" icon="upload" @click="uploader?.pick()">Upload files</UiButton>
            <UiButton icon="review" to="/write">Write a document</UiButton>
          </template>
        </UiEmptyState>
        <UiEmptyState v-else-if="!shown.length" icon="search" title="No documents match">
          {{ folderSel && !filtered ? 'This folder is empty.' : 'Nothing here fits these filters.' }}
          <template v-if="editor && currentFolder && !(tagSel || kindSel || staleOnly || q.trim())">Drop files here to add them to {{ currentFolder.label }}.</template>
          <template #actions><UiButton @click="clearFilters">Show all documents</UiButton></template>
        </UiEmptyState>
        <div v-else class="table-wrap">
          <table :class="{ editable: editor }">
            <thead>
              <tr>
                <th v-if="editor" class="sel"><label class="sel-hit"><input type="checkbox" :checked="allShown" :indeterminate="selected.size > 0 && !allShown" aria-label="Select all shown" @change="toggleAll"></label></th>
                <th :aria-sort="ariaSort('title')"><button type="button" class="sort" @click="sortBy('title')">Title<UiIcon v-if="sortKey === 'title'" :name="desc ? 'down' : 'up'" :size="14" /></button></th>
                <th class="hide-compact">Folder</th>
                <th class="hide-compact" :aria-sort="ariaSort('updated')"><button type="button" class="sort" @click="sortBy('updated')">Last change<UiIcon v-if="sortKey === 'updated'" :name="desc ? 'down' : 'up'" :size="14" /></button></th>
                <th class="num hide-compact" :aria-sort="ariaSort('citations')"><button type="button" class="sort" title="Canon facts citing this document" @click="sortBy('citations')">Cited<UiIcon v-if="sortKey === 'citations'" :name="desc ? 'down' : 'up'" :size="14" /></button></th>
                <th class="num hide-compact" :aria-sort="ariaSort('stale')"><button type="button" class="sort" title="Canon facts citing an older version, not re-checked yet" @click="sortBy('stale')">Re-check<UiIcon v-if="sortKey === 'stale'" :name="desc ? 'down' : 'up'" :size="14" /></button></th>
                <th v-if="editor" class="act"><span class="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in shown" :key="d.id" :class="{ picked: selected.has(d.id) }">
                <td v-if="editor" class="sel"><label class="sel-hit"><input type="checkbox" :checked="selected.has(d.id)" :aria-label="`Select ${d.title}`" @change="toggle(d.id)"></label></td>
                <td class="title-cell">
                  <div class="title-line">
                    <span class="kind" :title="docKind(d.kind).label"><UiIcon :name="docKind(d.kind).icon" :size="16" :label="docKind(d.kind).label" /></span>
                    <form v-if="renaming === d.id" class="rename" @submit.prevent="saveRename(d)">
                      <input v-model="renameText" class="rename-input" type="text" :aria-label="`New title for ${d.title}`" maxlength="120" @keydown.esc="renaming = ''" @blur="saveRename(d)">
                    </form>
                    <NuxtLink v-else :to="`/documents/${d.id}`" class="doc-link">{{ d.title }}</NuxtLink>
                  </div>
                  <!-- Meta runs: the "·" between pieces is drawn by CSS (.sep), so a piece that wraps never starts its line with one. -->
                  <div class="sub-line"><div class="runs">
                    <span class="mono faint sep">{{ d.name }}</span>
                    <UiBadge v-if="d.archived_at" tone="pencil">Archived</UiBadge>
                    <button v-if="editor" type="button" class="tag-btn type-btn" :title="`${documentTypeText(d.type, d.work_state)}. Change type`" :aria-label="`${documentTypeText(d.type, d.work_state)}. Change type of ${d.title}`" data-test="type-chip" @click="openType([d])"><UiBadge :tone="d.type === 'works' ? 'accent' : 'neutral'" class="tag">{{ documentTypeText(d.type, d.work_state) }}</UiBadge></button>
                    <span v-else data-test="type-chip"><UiBadge :tone="d.type === 'works' ? 'accent' : 'neutral'" class="tag">{{ documentTypeText(d.type, d.work_state) }}</UiBadge></span>
                    <button v-if="editor" type="button" class="row-entity small" data-test="row-create-entity" :aria-label="`Create entity from ${d.title}`" title="The AI lists the entities this document mentions and finds each one’s facts; they go to Review" @click="fromDoc?.open({ id: d.id, title: d.title })"><UiIcon name="entities" :size="14" />Create entity</button>
                    <TimelineChip v-if="branched && d.timeline_id !== 'main'" :id="d.timeline_id" />
                    <span v-if="d.origin === 'written'" class="small faint sep">latest saved here</span>
                    <span v-else-if="/\.docx$/i.test(d.name)" class="small faint sep">converted from Word</span>
                    <NuxtLink v-if="d.pending_facts" :to="`/review?doc=${d.id}`" class="small sep review-link" data-test="review-doc">Review {{ d.pending_facts }} from this document</NuxtLink>
                    <button v-for="t in d.tags.map(id => tagById.get(id)).filter(Boolean)" :key="t!.id" type="button" class="tag-btn" :title="`Show only “${t!.name}”`" @click="pickTag(t!.id)"><UiBadge :tone="t!.color" class="tag">{{ t!.name }}</UiBadge></button>
                  </div></div>
                  <ExtractionStatus v-if="d.role !== 'reference'" :id="d.id" class="x-line" />
                  <div class="only-compact small faint meta-sm"><div class="runs">
                    <span class="sep"><NuxtLink v-if="d.version > 1" :to="`/documents/${d.id}/history`" class="quiet-link" :title="`See the history of ${d.title}`">v{{ d.version }}</NuxtLink><template v-else>v1</template></span>
                    <span class="sep">{{ shortDate(d.imported_at) }}</span>
                    <span class="sep">{{ d.origin === 'written' ? 'Written' : d.origin === 'research' ? 'Saved from research' : 'Uploaded' }}<template v-if="d.created_by_name"> by {{ d.created_by_name }}</template></span>
                    <button v-if="d.folder_id" type="button" class="folder-link sep" @click="folderSel = d.folder_id!">{{ folderPath(d.folder_id) }}</button>
                    <span class="sep">{{ d.canon_facts }} cited</span>
                    <NuxtLink v-if="d.stale_facts" :to="`/documents/${d.id}/history`" class="warn-link sep">{{ d.stale_facts }} to re-check<template v-if="d.outdated_facts"> ({{ d.outdated_facts }} outdated)</template></NuxtLink>
                  </div></div>
                </td>
                <td class="hide-compact folder-cell">
                  <button v-if="d.folder_id" type="button" class="folder-link" @click="folderSel = d.folder_id!">{{ folderPath(d.folder_id) }}</button>
                  <span v-else class="faint">—</span>
                </td>
                <td class="hide-compact when">
                  <span><NuxtLink v-if="d.version > 1" :to="`/documents/${d.id}/history`" class="quiet-link" :title="`See the history of ${d.title}`">v{{ d.version }}</NuxtLink><template v-else>v1</template> · {{ shortDate(d.imported_at) }}</span>
                  <span class="small faint">{{ d.origin === 'written' ? 'Written' : d.origin === 'research' ? 'Saved from research' : 'Uploaded' }}<template v-if="d.created_by_name"> by {{ d.created_by_name }}</template></span>
                </td>
                <td class="num hide-compact">{{ d.canon_facts || '—' }}</td>
                <td class="num hide-compact">
                  <NuxtLink v-if="d.stale_facts" :to="`/documents/${d.id}/history`" class="stale-link" :title="`${counted(d.stale_facts, 'canon fact')} cite an older version; ${d.outdated_facts} of them lost their quote. See what changed.`"><UiBadge :tone="d.outdated_facts ? 'bad' : 'warn'">{{ d.stale_facts }}</UiBadge></NuxtLink>
                  <span v-else class="faint">—</span>
                </td>
                <td v-if="editor" class="act">
                  <UiMenu :label="`Actions for ${d.title}`" class="row-menu">
                    <template #trigger><UiIcon name="more" :size="16" /></template>
                    <template #default="{ close }">
                      <button type="button" class="menu-item" @click="close(); fromDoc?.open({ id: d.id, title: d.title })"><UiIcon name="entities" :size="16" />Create entity from this document</button>
                      <NuxtLink :to="`/documents/${d.id}`" class="menu-item"><UiIcon name="file" :size="16" />Open</NuxtLink>
                      <NuxtLink :to="`/documents/${d.id}/history`" class="menu-item"><UiIcon name="history" :size="16" />History{{ d.version > 1 ? ` (${d.version} versions)` : '' }}</NuxtLink>
                      <NuxtLink :to="`/write?doc=${d.id}`" class="menu-item"><UiIcon name="review" :size="16" />Edit text</NuxtLink>
                      <button type="button" class="menu-item" @click="close(); startRename(d)"><UiIcon name="review" :size="16" />Rename</button>
                      <button type="button" class="menu-item" @click="close(); setArchived(!d.archived_at, [d.id])"><UiIcon name="archive" :size="16" />{{ d.archived_at ? 'Unarchive' : 'Archive' }}</button>
                      <button type="button" class="menu-item" data-test="change-type" @click="close(); openType([d])"><UiIcon name="library" :size="16" />Change type…</button>
                      <template v-if="branched">
                        <p class="menu-label">Timeline</p>
                        <button v-for="t in timelines" :key="t.id" type="button" class="menu-item" :class="{ indent: t.depth > 0 }" role="menuitemradio" :aria-checked="d.timeline_id === t.id" :title="t.name" @click="close(); setTimeline(t.id, [d.id])">
                          <UiIcon :name="d.timeline_id === t.id ? 'checked' : 'square'" :size="16" />{{ t.name }}
                        </button>
                      </template>
                      <p class="menu-label">Tags</p>
                      <button v-for="t in tags" :key="t.id" type="button" class="menu-item" :title="t.name" role="menuitemcheckbox" :aria-checked="d.tags.includes(t.id)" @click="organise(d.tags.includes(t.id) ? { remove_tags: [t.id] } : { add_tags: [t.id] }, `${d.tags.includes(t.id) ? 'Removed' : 'Added'} “${t.name}” ${d.tags.includes(t.id) ? 'from' : 'to'} “${d.title}”.`, [d.id])">
                        <UiIcon :name="d.tags.includes(t.id) ? 'checked' : 'square'" :size="16" /><span class="swatch" :class="t.color" />{{ t.name }}
                      </button>
                      <p v-if="!tags.length" class="menu-label">No tags yet. Create one under Tags.</p>
                    </template>
                  </UiMenu>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="editor && docs.length" class="drop-hint small faint hide-sm"><UiIcon name="upload" :size="14" />Drop text, Word or audio files anywhere on this page{{ currentFolder ? ` to add them to ${currentFolder.label}` : '' }}.</p>
      </section>
    </div>
    <EntityFromDocument v-if="editor" ref="fromDoc" />
    <LibraryTypeDialog v-if="editor" ref="typeDlg" @changed="typeChanged" />
  </div>
</template>

<style scoped>
.main .table-wrap { position: relative; } /* contains the absolute .sr-only spans, which would otherwise widen the page */
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.up-wrap :deep(.uploads) { margin-bottom: var(--s-4); }
.lib-grid { display: grid; grid-template-columns: 216px minmax(0, 1fr); gap: var(--s-4); align-items: start; }
.side { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s-5); padding: var(--s-4) var(--s-3); position: sticky; top: var(--s-5); max-height: calc(100vh - 2 * var(--s-5)); overflow-y: auto; }
.side-head { display: flex; align-items: center; justify-content: space-between; padding: 0 6px 6px; }
.side-head h2 { margin: 0; font-family: var(--font-ui); letter-spacing: 0; font-size: var(--text-xs); font-weight: 600; color: var(--faint); }
.icon-btn.sm { width: 28px; height: 28px; color: var(--muted); }
.side-list li { min-width: 0; }
.side-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 1px; }
/* The type groups (c201): a type row, then its states, Unfiled and folders indented under it. */
.type-group { margin-top: var(--s-2); padding-top: var(--s-2); border-top: 1px solid var(--line); }
.type-item { color: var(--ink); font-weight: 600; }
.type-item svg { color: var(--muted); }
.type-hint { margin: 0 8px 4px 32px; line-height: 1.35; }
.group-label { margin: 0; padding: 4px 8px 4px; font-family: var(--font-ui); letter-spacing: 0; font-size: var(--text-xs); font-weight: 600; color: var(--faint); }
.side-list li.d1 { padding-left: 14px; }
.side-list li.d2 { padding-left: 30px; }
.side-list li.e1 { padding-left: 18px; }
.side-item.state { min-height: 30px; font-size: var(--text-sm); }
.side-row { display: flex; align-items: center; gap: 2px; }
.side-item { flex: 1; width: 100%; min-width: 0; display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 5px 8px; border: 0; border-radius: var(--r-md); background: none; color: var(--muted); font: 500 var(--text-base) var(--font-ui); text-align: left; cursor: pointer; }
.side-item svg { color: var(--faint); }
.side-item:hover { background: var(--sunken); color: var(--ink); }
.side-item.on { background: var(--accent-soft); color: var(--ink); font-weight: 600; }
.side-item.on svg { color: var(--accent); }
.side-item .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side-item .n { font-size: var(--text-xs); font-variant-numeric: tabular-nums; color: var(--faint); }
.side-form { display: grid; gap: var(--s-2); padding: 2px 0; }
.side-form input { min-height: 32px; padding: 4px 8px; }
.side-hint { margin: 6px 8px 0; }
.row-menu { flex: none; }
.menu-slot { flex: none; width: 30px; } /* rows without a folder menu keep their count in the same column */
.row-menu :deep(.menu-trigger) { width: 30px; height: 30px; padding: 0; justify-content: center; color: var(--faint); }
.side-row .row-menu { opacity: 0; }
.side-row:hover .row-menu, .side-row:focus-within .row-menu, .row-menu:has([aria-expanded=true]) { opacity: 1; }
@media (hover: none) { .side-row .row-menu { opacity: 1; } }
.lib :deep(.menu-item.danger) { color: var(--bad); }
.lib :deep(.menu-item.danger svg) { color: var(--bad); }
.lib :deep(.menu-item.indent) { padding-left: 30px; }
.swatches { display: flex; gap: 4px; padding: 2px 6px 6px; }
.swatch-btn { display: grid; place-items: center; width: 30px; height: 30px; border: 1px solid transparent; border-radius: var(--r-md); background: none; cursor: pointer; }
.swatch-btn:hover { background: var(--sunken); }
.swatch-btn[aria-checked=true] { border-color: var(--ink); }
.swatch { flex: none; width: 10px; height: 10px; border-radius: 3px; background: var(--action); }
.swatch-btn .swatch { width: 14px; height: 14px; }
.swatch.good { background: var(--good); }
.swatch.warn { background: var(--warn); }
.swatch.bad { background: var(--bad); }
.swatch.pencil { background: transparent; outline: 1.5px dashed var(--pencil); outline-offset: -1.5px; }

.main { min-width: 0; }
.toolbar { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; padding: var(--s-3) var(--s-4); border-bottom: 1px solid var(--line); }
.search { position: relative; flex: 1 1 240px; display: block; }
.search svg { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--faint); }
.search input { padding-left: 32px; }
.toolbar select { width: auto; flex: 0 1 auto; }
/* Wide screens: the wrapper adds no box, so the controls flow in the toolbar as before. */
.filters { display: contents; }
.filter-btn { display: none; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: 0 var(--s-3); border: 1px solid var(--line-strong); border-radius: var(--r-md); background: var(--raised); color: var(--ink); font: 500 var(--text-base) var(--font-ui); cursor: pointer; }
.filter-btn.on { background: var(--accent-soft); border-color: var(--action-edge); }
.filter-n { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; background: var(--action); color: var(--action-ink); font-size: var(--text-xs); font-weight: 700; }
.type-btn { border-radius: var(--r-pill); }
.row-entity { display: inline-flex; align-items: center; gap: 4px; padding: 0; border: 0; background: none; color: var(--accent); font: 500 var(--text-sm) var(--font-ui); cursor: pointer; white-space: nowrap; }
.row-entity:hover { text-decoration: underline; text-underline-offset: 3px; }
.check { display: inline-flex; flex-direction: row; align-items: center; gap: 6px; min-height: 36px; padding: 0 4px; font-weight: 500; color: var(--muted); cursor: pointer; white-space: nowrap; }
.check input { width: 16px; height: 16px; accent-color: var(--action-edge); }
.only-sm, .only-compact { display: none !important; }
.sort-pick { display: none; align-items: center; gap: var(--s-2); }
.sort-pick select { flex: 0 1 auto; }
.selbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); padding: var(--s-2) var(--s-4); border-bottom: 1px solid var(--line); background: var(--accent-soft); }
.selbar b { margin-right: var(--s-2); color: var(--accent-strong); }
.bar-menu :deep(.menu-trigger) { gap: 6px; min-height: 30px; padding: 3px 10px; border: 1px solid var(--line-strong); background: var(--raised); font-size: var(--text-sm); font-weight: 500; }
.bar-menu :deep(.menu-trigger svg) { color: var(--muted); }
.lib :deep(.menu-help) { max-width: 260px; white-space: normal; font-weight: 400; }
.status-line { display: flex; align-items: center; gap: 6px; margin: 0; padding: var(--s-2) var(--s-4); border-bottom: 1px solid var(--line); color: var(--good); }
.status-line.field-error { color: var(--bad); }

th.sel, td.sel { width: 36px; padding-right: 0; }
.sel input { width: 16px; height: 16px; margin: 2px 0 0; accent-color: var(--action-edge); cursor: pointer; }
th.act, td.act { width: 40px; padding: 6px 8px; }
.sel-hit { display: inline-grid; place-items: center; cursor: pointer; }
.keep-whole { display: inline-flex; gap: 6px; align-items: center; color: var(--muted); cursor: pointer; }
.sort { display: inline-flex; align-items: center; gap: 4px; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.sort:hover { color: var(--ink); }
th[aria-sort] { color: var(--ink); }
th { white-space: nowrap; }
tbody tr:hover { background: color-mix(in srgb, var(--sunken) 45%, transparent); }
tbody tr.picked { background: var(--accent-soft); }
.title-cell { min-width: 240px; }
.title-line { display: flex; align-items: center; gap: 8px; }
.kind { display: inline-grid; place-items: center; width: 26px; height: 26px; flex: none; border-radius: var(--r-sm); background: var(--sunken); color: var(--muted); }
.doc-link { font-weight: 600; color: var(--ink); text-decoration: none; }
.doc-link:hover { text-decoration: underline; text-decoration-color: var(--action-edge); text-decoration-thickness: 1.5px; text-underline-offset: 3px; }
.rename { flex: 1; }
.rename input { min-height: 30px; padding: 3px 8px; }
.sub-line { margin: 4px 0 0 34px; }
/* Pieces sit 13px apart; a text piece (.sep) carries a "·" centred in that gap. The run is shifted 13px left inside a clipped
   box, so whatever piece starts a line has its gap (and its dot) cut off: no orphan "·", no indent. The 4px clip margin keeps
   focus rings whole. */
.sub-line, .meta-sm { overflow: clip; overflow-clip-margin: 4px; }
.runs { display: flex; flex-wrap: wrap; align-items: center; row-gap: 4px; margin-left: -13px; }
.runs > * { position: relative; margin-left: 13px; }
.runs > .sep::before { content: "·"; position: absolute; left: -9px; width: 5px; text-align: center; color: var(--faint); pointer-events: none; }
.sub-line .mono { font-size: var(--text-xs); }
.review-link { white-space: nowrap; }
.tag { font-weight: 500; }
.tag-btn { padding: 0; border: 0; background: none; cursor: pointer; }
.tag-btn:hover .tag { text-decoration: underline; }
.meta-sm { margin: 4px 0 0 34px; }
.x-line { display: flex; margin: 4px 0 0 34px; }
.warn-link, .stale-link { color: var(--warn); text-decoration: none; }
/* Folder and "Last change" may wrap so the table fits its panel at 1280–1440 (the Title column keeps 240px, ⋯ stays on screen). */
.folder-cell { min-width: 6rem; max-width: 150px; overflow-wrap: break-word; }
.folder-link { padding: 0; border: 0; background: none; color: var(--muted); font: inherit; text-align: left; cursor: pointer; }
.folder-link:hover { color: var(--ink); text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; }
.quiet-link { color: var(--ink); }
.main td, .main th { padding-left: 10px; padding-right: 10px; }
.when span { display: block; }
.when span:first-child { white-space: nowrap; }
.drop-hint { display: flex; align-items: center; gap: 6px; margin: 0; padding: var(--s-3) var(--s-5); border-top: 1px solid var(--line); }

/* The rail and the table sit side by side only while the table's own width (700px: Title 240, Folder, Last change, Cited, Re-check
   and the row menu) fits beside the 216px rail and the gap. The content column is the viewport minus the 240px sidebar, 40px of padding and the 120px Ask gutter,
   capped at 940px, so below a 1340px window the rail stacks under the table instead of clipping its columns. */
@media (max-width: 1339px) {
  .lib-grid { grid-template-columns: minmax(0, 1fr); }
  .side { order: 2; position: static; max-height: none; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--s-4); }
}
/* Below 1120px the content column (window minus the 240px sidebar, 40px left padding and the 120px Ask gutter) is narrower than
   the 700px table, so the table becomes one compact row per document: checkbox, title with its details underneath, menu. Folder,
   Last change, Cited and Re-check move into the title cell (.only-compact). */
@media (max-width: 1119px) {
  .hide-compact { display: none; }
  .sort-pick { display: flex; }
  .only-compact { display: revert !important; }
  .title-cell { min-width: 0; }
  /* One row = checkbox · title · ⋯: the title takes every pixel between the two 44px targets. */
  .main table.editable tr { display: grid; grid-template-columns: 44px minmax(0, 1fr) 44px; }
  .main table.editable tr > * { min-width: 0; }
  .main table.editable td.sel, .main table.editable th.sel { width: auto; padding-left: 0; padding-right: 0; text-align: center; }
  .main table.editable td.act, .main table.editable th.act { width: auto; padding: 6px 0; text-align: center; }
  .sub-line, .meta-sm, .x-line { margin-left: 0; }
  th.sel, td.sel { width: 44px; }
}
@media (max-width: 900px) {
  .only-sm { display: revert !important; }
}
@media (max-width: 720px) {
  .side { grid-template-columns: minmax(0, 1fr); }
  .toolbar { padding: var(--s-3); }
  .search { flex: 1 1 0; min-width: 0; }
  .filter-btn { display: inline-flex; }
  .filters { display: none; }
  .filters.open { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); flex: 1 1 100%; }
  .type-btn { display: inline-flex; align-items: center; min-height: 44px; padding: 0 var(--s-1); }
  .row-entity { min-height: 44px; padding: 0 var(--s-1); } /* phones too (c200): the path's first step, a 44px target on the row */
  .toolbar select { flex: 1 1 40%; }
  .sort-pick { flex: 1 1 100%; }
  .sort-pick select { flex: 1 1 auto; }
  .keep-whole { min-height: 44px; }
  .selbar { padding: var(--s-2) var(--s-3); }
  .icon-btn.sm { width: 44px; height: 44px; }
  .side-item, .side-item.state, .check, .sort { min-height: 44px; }
  .sel-hit { min-width: 44px; min-height: 44px; }
  .row-menu :deep(.menu-trigger) { width: 44px; height: 44px; }
  .menu-slot { width: 44px; }
  .bar-menu :deep(.menu-trigger) { min-height: 44px; }
}
</style>
