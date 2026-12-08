<script setup lang="ts">
import type { IconName } from '~/components/ui/Icon.vue'

const route = useRoute()
const router = useRouter()
const me = useMe()
const { data: e, error: loadError, refresh } = await useFetch(() => `/api/entities/${route.params.id}`)
// The image history (uploads and generated together) for the Images tab and its count.
const { data: gallery, refresh: refreshImages } = await useFetch('/api/images', { query: computed(() => ({ target_type: 'entity', target_id: String(route.params.id) })) })
useHead(() => ({ title: `${e.value?.name ?? 'Entity'} · CanonTracker` }))
useChatContext(() => (e.value ? [{ type: 'entity' as const, id: e.value.id, label: e.value.name }] : []))
const editable = computed(() => canEdit(me.value))
const manager = computed(() => canManage(me.value))
const { data: types } = await useEntityTypes()
const kindLabel = useKind()

// Hand-typed aliases are edited here; names a merge mapped to this page are shown apart, and the name canon uses for it
// when neither the title nor an alias still says it.
const isMerged = (n: string) => !!e.value?.merged_from.some(m => normName(m) === normName(n))
const handAliases = computed(() => e.value?.aliases.filter(a => !isMerged(a)) ?? [])
const canonName = computed(() => {
  const v = e.value
  return v && ![v.name, ...v.aliases, ...v.merged_from].some(n => normName(n) === normName(v.analysis_name)) ? v.analysis_name : ''
})

// Tabs live in the URL so a writer can link straight to a character's relationships.
const TABS = ['story', 'timeline', 'relationships', 'appearances', 'images', 'notes'] as const
type Tab = typeof TABS[number]
const tab = computed<Tab>({
  get: () => (TABS.includes(route.query.tab as Tab) ? route.query.tab as Tab : 'story'),
  set: v => router.replace({ query: { ...route.query, tab: v === 'story' ? undefined : v, merged: undefined } }),
})
const facts = computed(() => e.value?.facts ?? [])
const relCount = computed(() => facts.value.filter(f => f.object).length)
const openNotes = computed(() => e.value?.text_notes.filter(n => n.status !== 'done').length ?? 0)
const passageCount = computed(() => e.value?.appearances.reduce((n, d) => n + d.passages.length, 0) ?? 0)
const tabs = computed(() => [
  { value: 'story' as Tab, label: 'Story' },
  { value: 'timeline' as Tab, label: 'Timeline', count: facts.value.length },
  { value: 'relationships' as Tab, label: 'Relationships', count: relCount.value },
  { value: 'appearances' as Tab, label: 'Appearances', count: passageCount.value },
  { value: 'images' as Tab, label: 'Images', count: gallery.value?.images.length ?? 0 },
  { value: 'notes' as Tab, label: 'Notes', count: openNotes.value || undefined },
])

// The Story tab's facts (c191, c191f), grouped by meaning (factGroupOf, shared/utils/fact-groups.ts: who they are, family and links,
// what happens, what they have said, what others say about them; places and things read "What it is" …). Accepted facts first,
// each marked Accepted, in their groups; then one block of the candidates about this entity still waiting for review, grouped
// the same way and marked, never counted as canon. A group's count is what sits under it.
const PERSON_ICONS = ['character', 'npc']
const FACT_GROUP_LABELS: Record<'person' | 'thing', Record<FactGroup, string>> = {
  person: { who: 'Who they are', links: 'Family and links', happens: 'What happens', said: 'What they have said', others: 'What others say about them' },
  thing: { who: 'What it is', links: 'Links', happens: 'What happens', said: 'What it has said', others: 'What others say about it' },
}
const groupLabels = computed(() => FACT_GROUP_LABELS[e.value && PERSON_ICONS.includes(kindLabel(e.value.kind).icon) ? 'person' : 'thing'])
type PageFact = NonNullable<typeof e.value>['facts'][number]
const pendingFacts = computed(() => e.value?.pending_facts ?? [])
const language = computed(() => me.value?.current?.project.language ?? null)
const groupOf = (f: PageFact) => factGroupOf(f, e.value?.names ?? [], language.value)
// Stored once (c206): a fact Create entity found for this page too, kept on another page; this page shows it as a link.
const linkedFrom = (f: { also_on?: { id: string }[], kept_on?: { id: string, name: string } | null }) =>
  (f.also_on?.some(x => x.id === e.value?.id) ? { id: f.kept_on?.id ?? '', name: (f.kept_on?.name ?? '').replace(/\s*\(unnamed\)\s*$/i, '') } : null)
// Reading order of a fact: its first verified citation's document (book order, as the story timeline reads it), then its line.
type Cite = PageFact['evidence'][number]
const docOf = (ev: Cite) => ({ key: ev.document_key, folder: ev.document_folder ?? null, title: ev.document_title, filename: ev.document_key })
const readOrder = computed(() => readingOrderBy(folderRanks([...facts.value, ...pendingFacts.value].flatMap(f => f.evidence.map(docOf)))))
const firstCite = (f: PageFact) => [...f.evidence].filter(ev => ev.verified).sort((a, b) => readOrder.value(docOf(a), docOf(b)) || (a.start_line ?? 0) - (b.start_line ?? 0))[0]
const byReading = (a: PageFact, b: PageFact) => {
  const ca = firstCite(a), cb = firstCite(b)
  if (!ca || !cb) return ca ? -1 : cb ? 1 : 0
  return readOrder.value(docOf(ca), docOf(cb)) || (ca.start_line ?? 0) - (cb.start_line ?? 0)
}
function byStory(a: PageFact, b: PageFact) {
  const ta = a.t_from ?? a.t_to, tb = b.t_from ?? b.t_to
  if (ta != null || tb != null) return ta == null ? 1 : tb == null ? -1 : ta - tb
  return byReading(a, b)
}
const allFacts = computed(() => [...facts.value, ...pendingFacts.value])
// Long pages stay workable: each group shows its first FIRST facts until "Show more"; pages with many facts get a filter.
const FIRST = 5
const factFilter = ref('')
const shown = ref<Record<string, number>>({}) // facts shown per group (accepted groups by key, waiting ones as w:<key>); grows by 20
const plain = useFactText()
function grouped(list: PageFact[], prefix: string) {
  const q = factFilter.value.trim().toLowerCase()
  const hit = (f: PageFact) => !q || `${plain(f)} ${f.statement}`.toLowerCase().includes(q)
  return FACT_GROUP_ORDER.map((key) => {
    const all = list.filter(f => groupOf(f) === key && hit(f))
    const ordered = key === 'happens' ? [...all].sort(byStory) : all
    const n = q ? Infinity : shown.value[prefix + key] ?? FIRST
    const visible = ordered.slice(0, n)
    return { key, id: prefix + key, label: groupLabels.value[key], total: all.length, facts: visible, rest: all.length - visible.length }
  }).filter(g => g.total)
}
const storyFacts = computed(() => grouped(facts.value, ''))
const waitingGroups = computed(() => grouped(pendingFacts.value, 'w:'))
const filtering = computed(() => !!factFilter.value.trim())

// The Timeline tab (c191f): one list in one page scroll, no sideways chart: canon facts with a story time in story order, then the
// rest in reading order under the document that first tells them. Each reads in plain words (factText), never a predicate.
const isTimed = (f: PageFact) => f.t_from != null || f.t_to != null
const timedFacts = computed(() => facts.value.filter(isTimed).sort(byStory))
const toldFacts = computed(() => {
  const out: { title: string, facts: PageFact[] }[] = []
  for (const f of facts.value.filter(x => !isTimed(x)).sort(byReading)) {
    const title = firstCite(f)?.document_title ?? 'No verified source'
    if (out.at(-1)?.title === title) out.at(-1)!.facts.push(f)
    else out.push({ title, facts: [f] })
  }
  return out
})
// Appearances: the first documents and the first passages of each until asked for more.
const APP_DOCS = 5
const APP_PASSAGES = 2
const docLimit = ref(APP_DOCS)
const openDocs = ref<Record<string, boolean>>({})

// Fields for this project's medium and the page's kind, plus any value kept from another medium or kind.
const fieldKeys = computed(() => {
  if (!e.value) return []
  const preset = fieldsFor(e.value.medium, e.value.kind)
  return [...preset, ...Object.keys(e.value.fields).filter(k => !preset.includes(k))]
})
const presetKeys = computed(() => (e.value ? fieldsFor(e.value.medium, e.value.kind) : []))

// One edit at a time: details (name, kind, aliases), summary, fields or notes.
type Section = '' | 'details' | 'summary' | 'fields' | 'notes'
const editing = ref<Section>('')
const draft = reactive({ name: '', kind: '', aliases: [] as string[], alias: '', summary: '', fields: {} as Record<string, string>, notes: '' })
const saving = ref(false)
const saveError = ref('')
function edit(s: Section) {
  if (!e.value) return
  Object.assign(draft, { name: e.value.name, kind: e.value.kind, aliases: [...handAliases.value], alias: '', summary: e.value.summary, fields: { ...e.value.fields }, notes: e.value.notes })
  for (const k of fieldKeys.value) draft.fields[k] ??= ''
  saveError.value = ''
  editing.value = s
  panel.value = ''
  if (s === 'notes' && tab.value !== 'notes') tab.value = 'notes'
}
function addAlias() {
  const a = draft.alias.trim().replace(/,$/, '').trim()
  if (a && !draft.aliases.some(x => x.toLowerCase() === a.toLowerCase())) draft.aliases.push(a)
  draft.alias = ''
}
async function save(body: Record<string, unknown>) {
  saving.value = true
  saveError.value = ''
  try {
    await $fetch(`/api/entities/${e.value!.id}`, { method: 'PATCH', body })
    await Promise.all([refresh(), refreshEntities()])
    editing.value = ''
  } catch (err) {
    saveError.value = errorMessage(err)
  } finally {
    saving.value = false
  }
}
function aliasKey(ev: KeyboardEvent) {
  if (ev.isComposing || ev.keyCode === 229 || ev.ctrlKey || ev.metaKey) return
  if (ev.key !== 'Enter' && ev.key !== ',') return
  ev.preventDefault()
  addAlias()
}
function saveDetails() {
  if (draft.alias.trim()) addAlias()
  save({ name: draft.name, kind: draft.kind, aliases: draft.aliases })
}

// Upload onto the portrait (button or drop): the first image becomes the portrait at once; any others join the history.
// Checked here for quick feedback, and again on the server by the file's bytes.
const fileInput = ref<HTMLInputElement>()
const uploading = ref(false)
const portraitError = ref('')
async function uploadPortrait(files: File[]) {
  portraitError.value = ''
  if (!files.length) return
  const problem = files.map(imageUploadProblem).find(Boolean)
  if (problem) {
    portraitError.value = problem
    return
  }
  uploading.value = true
  try {
    const r = await sendImages('entity', e.value!.id, files.slice(0, IMAGE_BATCH_FILES), { apply: true })
    const refused = r.results.find(x => x.status === 'refused')
    if (refused) portraitError.value = `${refused.name}: ${refused.message}`
    await portraitChanged()
  } catch (err) {
    portraitError.value = errorMessage(err)
  } finally {
    uploading.value = false
  }
}
function onPortraitPick(ev: Event) {
  const input = ev.target as HTMLInputElement
  uploadPortrait([...input.files ?? []])
  input.value = ''
}
const { over: overPortrait, on: portraitDrop } = useFileDrop(uploadPortrait, () => editable.value)
// Removing the portrait can be undone: the image stays in the history.
const undo = ref<{ id: string, message: string } | null>(null)
async function removePortrait() {
  uploading.value = true
  portraitError.value = ''
  const gen = e.value!.portrait_image
  try {
    await $fetch(`/api/entities/${e.value!.id}/portrait`, { method: 'DELETE' })
    undo.value = gen ? { id: gen.id, message: `${noun.value === 'portrait' ? 'Portrait' : 'Image'} removed. It stays in Images.` } : null
    await portraitChanged()
  } catch (err) {
    portraitError.value = errorMessage(err)
  } finally {
    uploading.value = false
  }
}

// Generated portraits come from the dialog; it keeps every image with its prompt so an older one can be picked again.
const generator = ref<{ open: () => void }>()
const noun = computed(() => imageNoun('entity', e.value?.kind))
async function undoRemove() {
  const id = undo.value!.id
  undo.value = null
  try {
    await $fetch(`/api/images/${id}/apply`, { method: 'POST', body: { undo: true } })
    await portraitChanged()
  } catch (err) {
    portraitError.value = errorMessage(err)
  }
}
const portraitChanged = () => Promise.all([refresh(), refreshEntities(), refreshImages()])

// Merge and delete open a panel under the header.
const panel = ref<'' | 'merge' | 'delete'>('')
const inUse = computed(() => facts.value.length + (e.value?.pending ?? 0))
const deleting = ref(false)
const deleteError = ref('')
async function remove() {
  deleting.value = true
  deleteError.value = ''
  try {
    await $fetch(`/api/entities/${e.value!.id}`, { method: 'DELETE' })
    await refreshEntities()
    await navigateTo('/entities')
  } catch (err) {
    deleteError.value = errorMessage(err)
    deleting.value = false
  }
}
watch(() => route.params.id, () => {
  editing.value = ''
  panel.value = ''
})

// Appearances: this entity's own names marked inside each passage.
const ownPattern = computed(() => (e.value ? mentionPattern(e.value.names) : null))
function marked(text: string) {
  const re = ownPattern.value
  if (!re) return [{ text, hit: false }]
  const out: { text: string, hit: boolean }[] = []
  let last = 0
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), hit: false })
    out.push({ text: m[0], hit: true })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false })
  return out
}

const ago = (iso: string) => {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 6e4)
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  return mins < 60 ? rtf.format(-mins, 'minute') : mins < 1440 ? rtf.format(-Math.round(mins / 60), 'hour') : rtf.format(-Math.round(mins / 1440), 'day')
}
const calendar = useStoryCalendar() // the timeline's axis note and its times
const { docKind } = useDocKinds() // "Chapter" in a prose project, as the Library says
// The details card: with nothing filled in, one line instead of a column of dashes (c191f).
const fieldsEmpty = computed(() => !!e.value && fieldKeys.value.every(k => !e.value!.fields[k]?.trim()))
</script>

<template>
  <UiPanel v-if="loadError || !e">
    <UiEmptyState title="Page not found" icon="entities">
      It may have been merged into another page or deleted.
      <template #actions><UiButton to="/entities">All entities</UiButton></template>
    </UiEmptyState>
  </UiPanel>

  <template v-else>
    <nav class="crumbs small" aria-label="Breadcrumb">
      <NuxtLink to="/entities">Entities</NuxtLink><span aria-hidden="true">/</span><span>{{ kindLabel(e.kind).many }}</span>
    </nav>

    <header class="hero">
      <div class="portrait" :class="{ empty: !e.portrait }">
        <div class="slot" :class="{ over: overPortrait }" v-on="portraitDrop">
          <EntityAvatar :entity="e" :size="104" />
          <span v-if="overPortrait" class="slot-drop" aria-hidden="true"><UiIcon name="upload" :size="20" />Set as {{ noun }}</span>
        </div>
        <input v-if="editable" ref="fileInput" type="file" :accept="IMAGE_UPLOAD_TYPES.join(',')" hidden @change="onPortraitPick">
        <!-- With no portrait yet, Upload and Generate sit in a card after the facts, so a phone opens on the facts (c191f). -->
        <div v-if="editable && e.portrait" class="portrait-actions">
          <UiButton size="sm" icon="upload" :loading="uploading" @click="fileInput?.click()">Replace</UiButton>
          <UiButton size="sm" icon="image" :disabled="uploading" @click="generator?.open()">Generate</UiButton>
          <UiButton size="sm" variant="ghost" icon="trash" :disabled="uploading" :aria-label="`Remove ${noun}`" :title="`Remove ${noun}`" @click="removePortrait" />
        </div>
        <p v-if="portraitError && e.portrait" class="portrait-error" role="alert">{{ portraitError }}</p>
        <ImageGenerator v-if="editable" :id="e.id" ref="generator" type="entity" @changed="portraitChanged" />
        <UndoToast v-if="undo" :message="undo.message" @undo="undoRemove" @close="undo = null" />
      </div>
      <div class="ident">
        <div class="row">
          <UiBadge :class="`kt-${kindLabel(e.kind).color}`" class="type-badge"><UiIcon :name="kindLabel(e.kind).icon as IconName" :size="13" />{{ kindLabel(e.kind).one }}</UiBadge>
          <UiBadge v-if="e.origin === 'canon'" title="CanonTracker made this page because accepted canon names it. The type is a guess; change it if it's wrong.">From canon</UiBadge>
        </div>
        <h1>{{ e.name }}</h1>
        <p v-if="handAliases.length" class="aliases">Also known as {{ handAliases.join(', ') }}</p>
        <p v-if="e.merged_from.length" class="merged small" title="A merge decided these are the same. Canon and mentions under these names link here.">
          <UiIcon name="merge" :size="14" />Merged from {{ e.merged_from.join(', ') }}
        </p>
        <EntityMergeHistory v-if="e.merge_history.length" :key="e.id" :entity-id="e.id" :history="e.merge_history" :editable="editable" @changed="portraitChanged" />
        <p v-if="canonName" class="merged small" title="The name accepted canon uses for this page. Mentions of it link here.">Canon calls it {{ canonName }}</p>
        <p class="meta small faint">
          {{ counted(facts.length, 'canon fact') }}<template v-if="e.pending"> · <NuxtLink :to="{ query: { ...route.query, tab: undefined }, hash: '#waiting' }" class="waiting-link">{{ e.pending }} waiting for review</NuxtLink></template> · {{ e.appearances.length ? `appears in ${counted(e.appearances.length, 'document')}` : 'not mentioned in any source' }}
          <template v-if="e.updated_by"> · edited by {{ e.updated_by }} {{ ago(e.updated_at) }}</template>
        </p>
        <details v-if="e.portrait_image?.source === 'generated'" class="gen-note small">
          <summary class="expand"><UiBadge tone="pencil">Generated by AI</UiBadge> {{ noun === 'portrait' ? 'Portrait' : 'Image' }} by {{ e.portrait_image.created_by_name ?? 'unknown' }}, {{ shortDate(e.portrait_image.created_at) }}</summary>
          <p>{{ e.portrait_image.prompt }}</p>
        </details>
        <p v-else-if="e.portrait_image" class="gen-note small up-note">
          <UiBadge><UiIcon name="upload" :size="12" />Uploaded</UiBadge> {{ noun === 'portrait' ? 'Portrait' : 'Image' }} uploaded by {{ e.portrait_image.created_by_name ?? 'unknown' }}, {{ shortDate(e.portrait_image.created_at) }}<template v-if="e.portrait_image.caption"> · {{ e.portrait_image.caption }}</template>
        </p>
      </div>
      <div v-if="editable" class="actions">
        <UiButton icon="review" @click="edit('details')">Edit</UiButton>
        <UiButton icon="merge" :aria-pressed="panel === 'merge'" @click="panel = panel === 'merge' ? '' : 'merge'; editing = ''">Merge…</UiButton>
        <UiButton variant="ghost" icon="trash" :aria-pressed="panel === 'delete'" @click="panel = panel === 'delete' ? '' : 'delete'; editing = ''">Delete</UiButton>
      </div>
    </header>

    <p v-if="route.query.merged" class="notice info gap" role="status"><UiIcon name="check" :size="16" />Merged “{{ route.query.merged }}” into {{ e.name }}. The audit log has the details.</p>

    <UiPanel v-if="editing === 'details'" title="Edit details" class="gap">
      <form class="stack" novalidate @submit.prevent="saveDetails">
        <div class="details-row">
          <UiField label="Name" hint="If canon uses the old name, it stays as an alias so facts keep linking here.">
            <input v-model="draft.name" type="text" maxlength="80" required spellcheck="false" @keydown.esc="editing = ''">
          </UiField>
          <UiField label="Type">
            <select v-model="draft.kind">
              <option v-for="t in types" :key="t.key" :value="t.key">{{ t.one }}</option>
              <option v-if="!types.some(t => t.key === draft.kind)" :value="draft.kind" disabled>{{ kindLabel(draft.kind).one }} (removed)</option>
            </select>
          </UiField>
        </div>
        <div class="aliases-edit">
          <span class="label">Aliases</span>
          <ul v-if="draft.aliases.length" class="chips">
            <li v-for="(a, i) in draft.aliases" :key="a" class="chip-edit">
              {{ a }}
              <button type="button" :aria-label="`Remove alias ${a}`" @click="draft.aliases.splice(i, 1)"><UiIcon name="close" :size="14" /></button>
            </li>
          </ul>
          <div class="row">
            <input v-model="draft.alias" type="text" maxlength="80" spellcheck="false" placeholder="Add a nickname, title or full name" aria-label="New alias" class="alias-input" @keydown="aliasKey">
            <UiButton size="sm" :disabled="!draft.alias.trim()" @click="addAlias">Add</UiButton>
          </div>
          <span class="field-hint">Other names canon or your scripts use. Mentions of them link here.</span>
          <p v-if="e.merged_from.length" class="small muted merged-note">
            <UiIcon name="merge" :size="14" /><span>Merged from <b>{{ e.merged_from.join(', ') }}</b>. A merge keeps these, so canon and mentions under them keep linking here.</span>
          </p>
        </div>
        <p v-if="saveError" class="notice bad" role="alert">{{ saveError }}</p>
        <div class="row">
          <UiButton type="submit" variant="primary" :loading="saving">Save</UiButton>
          <UiButton variant="ghost" @click="editing = ''">Cancel</UiButton>
        </div>
      </form>
    </UiPanel>

    <EntityMerge v-if="panel === 'merge'" :entity="e" class="gap" @close="panel = ''" />

    <UiPanel v-if="panel === 'delete'" class="gap danger-panel">
      <div v-if="inUse" class="stack">
        <h2 class="panel-title">{{ e.name }} can’t be deleted</h2>
        <p class="muted">
          {{ counted(inUse, 'canon fact or candidate', 'canon facts or candidates') }} still name {{ e.name }}, so the page would come straight back.
          If it’s a duplicate, merge it into the page you keep.
        </p>
        <div class="row">
          <UiButton variant="primary" icon="merge" @click="panel = 'merge'">Merge instead…</UiButton>
          <UiButton variant="ghost" @click="panel = ''">Cancel</UiButton>
        </div>
      </div>
      <div v-else class="stack">
        <h2 class="panel-title">Delete {{ e.name }}’s page?</h2>
        <p class="muted">Its summary, fields, notes and portrait go away. Canon isn’t affected. The audit log keeps a copy of the text.</p>
        <p v-if="deleteError" class="notice bad" role="alert">{{ deleteError }}</p>
        <div class="row">
          <UiButton variant="danger" icon="trash" :loading="deleting" @click="remove">Delete page</UiButton>
          <UiButton variant="ghost" @click="panel = ''">Cancel</UiButton>
        </div>
      </div>
    </UiPanel>

    <UiTabs v-model="tab" :items="tabs" class="entity-tabs" />

    <!-- Story -->
    <div v-if="tab === 'story'" class="story-grid">
      <div class="stack main-col">
        <!-- An empty summary is one line, so the facts start on a phone's first screen (c191f). -->
        <p v-if="!e.summary && editing !== 'summary'" class="summary-empty small muted">
          No summary yet.<button v-if="editable" type="button" class="linkish" @click="edit('summary')">Write a summary</button>
        </p>
        <UiPanel v-else title="Summary">
          <template v-if="editable && editing !== 'summary'" #actions>
            <UiButton size="sm" variant="ghost" icon="review" @click="edit('summary')">Edit</UiButton>
          </template>
          <form v-if="editing === 'summary'" class="stack" novalidate @submit.prevent="save({ summary: draft.summary })">
            <UiField label="Summary" hint="Who or what this is, in a line or two. Your team’s words, not canon.">
              <textarea v-model="draft.summary" rows="4" maxlength="2000" autofocus @keydown.esc="editing = ''" />
            </UiField>
            <p v-if="saveError" class="notice bad" role="alert">{{ saveError }}</p>
            <div class="row">
              <UiButton type="submit" size="sm" variant="primary" :loading="saving">Save</UiButton>
              <UiButton size="sm" variant="ghost" @click="editing = ''">Cancel</UiButton>
            </div>
          </form>
          <p v-else class="summary">{{ e.summary }}</p>
        </UiPanel>

        <UiPanel data-tour="wiki-facts" title="Facts" :description="allFacts.length ? `What your sources say about ${e.name}, each with its source and the source’s type.` : undefined">
          <p v-if="!allFacts.length" class="muted none">
            Nothing in canon names {{ e.name }} yet. Accept candidates that mention it, or add an alias if canon uses another name.
          </p>
          <div v-else class="fact-groups">
            <label v-if="allFacts.length > 30" class="fact-filter">
              <UiIcon name="search" :size="16" />
              <input v-model="factFilter" type="search" :placeholder="`Filter ${allFacts.length} facts…`" aria-label="Filter facts">
            </label>
            <p v-if="!facts.length && !filtering" class="muted none">Nothing about {{ e.name }} is accepted yet. What the AI or your team proposed waits below.</p>
            <p v-if="filtering && !storyFacts.length && !waitingGroups.length" class="muted none">No fact about {{ e.name }} matches “{{ factFilter }}”.</p>
            <section v-for="g in storyFacts" :key="g.key" :data-group="g.key">
              <h3>{{ g.label }} <span class="faint count">{{ g.total }}</span></h3>
              <div class="stack">
                <div v-for="f in g.facts" :key="f.id" class="fact-item" :data-status="f.status">
                  <p v-if="f.origin !== 'sample'" class="state-tag"><UiBadge tone="good" dot class="accepted" title="Accepted into canon by someone on your team: the text says this.">Accepted</UiBadge></p>
                  <FactSummary :fact="f" sources hide-kind dedupe-quote />
                  <p v-if="linkedFrom(f)" class="small faint linked-from" data-test="linked-from">Linked from <NuxtLink v-if="linkedFrom(f)!.id" :to="`/entities/${linkedFrom(f)!.id}`">{{ linkedFrom(f)!.name }}</NuxtLink><template v-else>another page</template></p>
                </div>
              </div>
              <ShowMore :rest="g.rest" :step="20" @more="shown[g.id] = (shown[g.id] ?? FIRST) + 20" />
            </section>

            <!-- Candidates about this entity nobody has decided yet: one block after the accepted facts, never counted as canon. -->
            <section v-if="e.pending" id="waiting" class="waiting-block" data-group="waiting">
              <header class="waiting-head">
                <h3>Waiting for your review ({{ e.pending }})</h3>
                <NuxtLink :to="`/review?entity=${e.id}`" class="review-link"><template v-if="e.pending === 1">Review this</template><template v-else>Review these {{ e.pending }}</template></NuxtLink>
              </header>
              <p class="small muted waiting-note">Proposed by the AI or a teammate. Not canon until someone on your team accepts them in Review.</p>
              <section v-for="g in waitingGroups" :key="g.id" :data-wgroup="g.key">
                <h4>{{ g.label }} <span class="faint count">{{ g.total }}</span></h4>
                <div class="stack">
                  <div v-for="f in g.facts" :key="f.id" class="fact-item waiting" :data-status="f.status">
                    <p class="state-tag"><UiBadge tone="pencil" dot title="A candidate the AI or a teammate proposed. Not canon until someone on your team accepts it in Review.">Waiting for review</UiBadge></p>
                    <FactSummary :fact="f" sources hide-kind dedupe-quote />
                    <p v-if="linkedFrom(f)" class="small faint linked-from" data-test="linked-from">Linked from <NuxtLink v-if="linkedFrom(f)!.id" :to="`/entities/${linkedFrom(f)!.id}`">{{ linkedFrom(f)!.name }}</NuxtLink><template v-else>another page</template></p>
                  </div>
                </div>
                <ShowMore :rest="g.rest" :step="20" @more="shown[g.id] = (shown[g.id] ?? FIRST) + 20" />
              </section>
            </section>
          </div>
        </UiPanel>
      </div>

      <div class="stack side-col">
        <UiPanel v-if="editable && !e.portrait" :title="noun === 'portrait' ? 'Portrait' : 'Image'" class="portrait-card">
          <p class="small muted side-note">No {{ noun }} yet. Drop an image on the picture at the top, or:</p>
          <div class="row">
            <UiButton size="sm" icon="upload" :loading="uploading" @click="fileInput?.click()">Upload</UiButton>
            <UiButton size="sm" icon="image" :disabled="uploading" @click="generator?.open()">Generate</UiButton>
          </div>
          <p v-if="portraitError" class="portrait-error left" role="alert">{{ portraitError }}</p>
        </UiPanel>
      <UiPanel as="aside" :title="`${MEDIA[e.medium].label} details`">
        <template v-if="editable && editing !== 'fields' && fieldKeys.length" #actions>
          <UiButton size="sm" variant="ghost" icon="review" @click="edit('fields')">Edit</UiButton>
        </template>
        <p class="small faint side-note">Notes for your team. Not canon; never used for conflicts or impact.</p>
        <p v-if="!fieldKeys.length" class="small muted none">No fields for {{ typeWord(kindLabel(e.kind).one) }} pages. Use the summary and notes.</p>
        <form v-else-if="editing === 'fields'" class="stack" novalidate @submit.prevent="save({ fields: draft.fields })">
          <UiField v-for="k in fieldKeys" :key="k" :label="FIELD_LABEL[k]?.label ?? k" :hint="presetKeys.includes(k) ? FIELD_LABEL[k]?.hint : 'Kept from another medium or kind. Clear it to remove.'">
            <textarea v-model="draft.fields[k]" rows="2" maxlength="500" @keydown.esc="editing = ''" />
          </UiField>
          <p v-if="saveError" class="notice bad" role="alert">{{ saveError }}</p>
          <div class="row">
            <UiButton type="submit" size="sm" variant="primary" :loading="saving">Save</UiButton>
            <UiButton size="sm" variant="ghost" @click="editing = ''">Cancel</UiButton>
          </div>
        </form>
        <p v-else-if="fieldsEmpty" class="small muted none">Nothing filled in yet.</p>
        <dl v-else class="fields">
          <div v-for="k in fieldKeys" :key="k">
            <dt>{{ FIELD_LABEL[k]?.label ?? k }}</dt>
            <dd v-if="e.fields[k]">{{ e.fields[k] }}</dd>
            <dd v-else class="faint">—</dd>
          </div>
        </dl>
        <div class="medium">
          <span class="small faint">Fields for a {{ MEDIA[e.medium].label.toLowerCase() }} project.</span>
          <UiButton v-if="manager" size="sm" icon="settings" :to="`/settings/projects/${me?.current?.project.id}`">Change medium</UiButton>
        </div>
      </UiPanel>
      </div>
    </div>

    <!-- Timeline -->
    <UiPanel v-else-if="tab === 'timeline'" data-tour="timeline" :title="`${e.name} on the story timeline`" :description="`Canon facts that name ${e.name}: those with a story time in story order (${calendar.axisNote()}), then the rest in reading order.`">
      <div v-if="facts.length" class="tl-list">
        <section v-if="timedFacts.length" data-tl="time">
          <h3>By story time</h3>
          <ol class="tl-rows">
            <li v-for="f in timedFacts" :key="f.id" class="tl-row">
              <span class="tl-when">{{ calendar.factLabel(f) }}<template v-if="f.precision === 'approximate'"> (about)</template></span>
              <FactSummary :fact="f" sources hide-kind hide-time dedupe-quote />
            </li>
          </ol>
        </section>
        <section v-if="toldFacts.length" data-tl="read">
          <h3>{{ timedFacts.length ? 'No story time: in reading order' : 'In reading order' }}</h3>
          <p class="small muted tl-note">Where each fact is told, not when it happens in the story.</p>
          <div v-for="d in toldFacts" :key="d.title" class="tl-doc">
            <h4><UiIcon name="file" :size="14" />{{ d.title }}</h4>
            <ol class="tl-rows">
              <li v-for="f in d.facts" :key="f.id" class="tl-row"><FactSummary :fact="f" sources hide-kind dedupe-quote /></li>
            </ol>
          </div>
        </section>
      </div>
      <UiEmptyState v-else title="No canon facts yet" icon="event">
        No accepted fact names {{ e.name }} yet.
      </UiEmptyState>
    </UiPanel>

    <!-- Relationships -->
    <EntityRelations v-else-if="tab === 'relationships'" :entity="e" :editable="editable" />

    <!-- Appearances -->
    <template v-else-if="tab === 'appearances'">
      <UiEmptyState v-if="!e.appearances.length" title="Not mentioned in any source" icon="file">
        No passage in the latest version of your sources mentions {{ e.name }}{{ e.names.length > 1 ? ' or its other names' : '' }}.
      </UiEmptyState>
      <div v-else class="stack apps">
        <p class="small muted intro">Passages in your sources that mention {{ e.name }}{{ e.names.length > 1 ? ' or its other names' : '' }}, found by name when you open this page. Open one to read it in place.</p>
        <UiPanel v-for="d in e.appearances.slice(0, docLimit)" :key="d.id" flush>
          <header class="app-head">
            <UiIcon name="file" :size="16" />
            <NuxtLink :to="`/documents/${d.id}`" class="app-title">{{ d.title }}</NuxtLink>
            <UiBadge>{{ docKind(d.kind).label }}</UiBadge>
            <UiBadge class="standing" :title="`${d.title}: ${sourceStandingText(d.type, d.work_state)} in the Library.`">{{ sourceStandingText(d.type, d.work_state) }}</UiBadge>
            <span class="small faint">{{ counted(d.passages.length, 'passage') }}</span>
          </header>
          <ol class="passages">
            <li v-for="p in (openDocs[d.id] ? d.passages : d.passages.slice(0, APP_PASSAGES))" :key="p.id">
              <NuxtLink :to="`/documents/${d.id}#${p.id}`" class="p-link">
                <span class="ln mono">{{ p.start_line }}<template v-if="p.end_line !== p.start_line">–{{ p.end_line }}</template></span>
                <span class="p-text"><template v-for="(s, i) in marked(p.text)" :key="i"><mark v-if="s.hit">{{ s.text }}</mark><template v-else>{{ s.text }}</template></template></span>
                <UiBadge v-if="p.cited" tone="accent" class="cited" title="A canon fact about this entity cites this passage">Cited in canon</UiBadge>
              </NuxtLink>
            </li>
          </ol>
          <button v-if="d.passages.length > APP_PASSAGES" type="button" class="linkish more in-panel" @click="openDocs[d.id] = !openDocs[d.id]">
            {{ openDocs[d.id] ? 'Show fewer passages' : `Show ${d.passages.length - APP_PASSAGES} more passages` }}
          </button>
        </UiPanel>
        <ShowMore :rest="e.appearances.length - docLimit" :step="APP_DOCS" noun="documents" @more="docLimit += APP_DOCS" />
      </div>
    </template>

    <UiPanel v-else-if="tab === 'images'" :title="`Images of ${e.name}`" :description="`Concept art, references and generated images. Editorial only, never canon. Pick any of them as the ${noun}.`">
      <template v-if="editable" #actions><UiButton size="sm" icon="image" @click="generator?.open()">Generate</UiButton></template>
      <ImageHistory v-if="gallery" v-model:images="gallery.images" type="entity" :id="e.id" :name="e.name" :noun="noun" :editable="editable" @changed="portraitChanged" />
      <p v-else class="muted none">Images couldn’t be loaded. Reload the page to try again.</p>
    </UiPanel>

    <!-- Notes -->
    <div v-else class="stack notes-tab">
    <UiPanel title="Notes on the text" :description="`Notes pinned to passages that mention ${e.name}. Not canon.`">
      <ul v-if="e.text_notes.length" class="text-notes">
        <li v-for="n in e.text_notes" :key="n.id"><NoteCard :note="n" source @changed="refresh(); refreshNuxtData('stats')" /></li>
      </ul>
      <p v-else class="muted none">No notes on passages that mention {{ e.name }}.<template v-if="editable"> Select words in a source and choose Add note.</template></p>
    </UiPanel>
    <UiPanel title="Page notes" description="Working notes for the team: open questions, references, voice lines. Not canon.">
      <template v-if="editable && editing !== 'notes'" #actions>
        <UiButton size="sm" variant="ghost" icon="review" @click="edit('notes')">{{ e.notes ? 'Edit' : 'Write' }}</UiButton>
      </template>
      <form v-if="editing === 'notes'" class="stack" novalidate @submit.prevent="save({ notes: draft.notes })">
        <UiField label="Notes" hint="**bold**, *italic*, “- ” for lists and “# ” for a heading. Leave a blank line between paragraphs.">
          <textarea v-model="draft.notes" rows="12" maxlength="20000" autofocus class="notes-input" @keydown.esc="editing = ''" />
        </UiField>
        <p v-if="saveError" class="notice bad" role="alert">{{ saveError }}</p>
        <div class="row">
          <UiButton type="submit" size="sm" variant="primary" :loading="saving">Save notes</UiButton>
          <UiButton size="sm" variant="ghost" @click="editing = ''">Cancel</UiButton>
        </div>
      </form>
      <!-- eslint-disable-next-line vue/no-v-html -- notesHtml escapes the text before adding its few tags -->
      <div v-else-if="e.notes" class="notes" v-html="notesHtml(e.notes)" />
      <UiEmptyState v-else title="No notes yet" icon="review">
        Keep what doesn’t belong in canon here: open questions, references, voice lines.
        <template v-if="editable" #actions><UiButton @click="edit('notes')">Write notes</UiButton></template>
      </UiEmptyState>
    </UiPanel>
    </div>
  </template>
</template>

<style scoped>
.fact-filter { display: flex; align-items: center; gap: var(--s-2); padding: 6px 10px; border: 1px solid var(--line); border-radius: var(--r-md); background: var(--raised); color: var(--faint); margin-bottom: var(--s-4); }
.fact-filter input { flex: 1; min-width: 0; border: 0; background: none; font: inherit; color: var(--ink); outline: none; }
.count { font-weight: 400; font-size: var(--text-sm); margin-left: 4px; }
.more { margin-top: var(--s-3); font-size: var(--text-sm); }
.more.in-panel { margin: 0 var(--s-4) var(--s-4); }
.more-docs { justify-self: start; }
.crumbs { display: flex; gap: var(--s-2); align-items: center; color: var(--muted); margin-bottom: var(--s-3); }
.crumbs a { color: var(--muted); }
.hero { display: flex; gap: var(--s-5); align-items: flex-start; flex-wrap: wrap; margin-bottom: var(--s-5); }
.portrait { display: grid; gap: var(--s-2); justify-items: center; width: 256px; }  /* fixed so the header does not shift when Remove appears */
.portrait.empty { width: auto; } /* no buttons under an empty one: no reserved column */
.portrait-actions { display: flex; gap: 4px; flex-wrap: wrap; justify-content: center; }
.slot { position: relative; display: grid; border-radius: var(--r-lg); }
.slot.over { outline: 2px dashed var(--accent); outline-offset: 3px; }
.slot-drop { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 2px; border-radius: var(--r-lg); background: color-mix(in srgb, var(--raised) 85%, transparent); color: var(--accent); font-size: var(--text-xs); font-weight: 600; pointer-events: none; }
.up-note { display: flex; flex-wrap: wrap; gap: 4px var(--s-2); align-items: center; margin: 0; color: var(--muted); }
.up-note .chip { gap: 4px; }
.ident { flex: 1 1 320px; min-width: 0; display: grid; gap: var(--s-1); align-content: start; }
.ident h1 { margin: var(--s-1) 0 0; font-size: var(--text-2xl); line-height: 1.2; overflow-wrap: anywhere; }
.ident .chip { gap: 5px; }
.ident .type-badge { background: var(--tone-soft); color: var(--tone); }
.aliases { margin: 0; color: var(--muted); }
.merged { margin: 0; display: flex; align-items: center; gap: 6px; color: var(--muted); }
.merged svg { flex: none; color: var(--faint); }
.merged-note { margin: 0; display: flex; gap: 6px; align-items: flex-start; }
.merged-note svg { flex: none; margin-top: 3px; color: var(--faint); }
.portrait-error { margin: 0; max-width: 200px; font-size: var(--text-sm); font-weight: 500; color: var(--bad); text-align: center; }
.meta { margin: 0; }
.gen-note { margin-top: var(--s-1); max-width: 70ch; }
.gen-note summary { display: flex; flex-wrap: wrap; gap: 4px var(--s-2); align-items: center; cursor: pointer; color: var(--muted); }
.gen-note p { margin: var(--s-2) 0 0; padding: var(--s-2) var(--s-3); border-left: 2px solid var(--line-strong); white-space: pre-line; color: var(--muted); overflow-wrap: anywhere; }
.actions { display: flex; gap: var(--s-2); flex-wrap: wrap; }
.gap { margin-bottom: var(--s-5); }
.details-row { display: grid; grid-template-columns: 1fr 180px; gap: var(--s-3); max-width: 640px; align-items: start; }
.aliases-edit { display: grid; gap: var(--s-2); max-width: 640px; }
.aliases-edit .label { font-weight: 500; font-size: var(--text-sm); }
.alias-input { flex: 1 1 220px; }
.chips { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.chip-edit { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 10px; border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--surface); font-size: var(--text-sm); }
.chip-edit button { display: grid; place-items: center; width: 26px; height: 26px; border: 0; border-radius: var(--r-sm); background: none; color: var(--muted); cursor: pointer; }
.chip-edit button:hover { background: var(--sunken); color: var(--bad); }
.danger-panel { border-color: color-mix(in srgb, var(--bad) 35%, var(--line)); }
.panel-title { margin: 0; font-size: var(--text-md); }
.danger-panel p { margin: 0; max-width: 64ch; }
.entity-tabs { margin-bottom: var(--s-5); }
.story-grid { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: var(--s-4); align-items: start; }
.main-col { gap: var(--s-4); }
.summary { margin: 0; font-size: var(--text-md); line-height: 1.6; max-width: 68ch; white-space: pre-line; }
.none { margin: 0; }
/* An empty summary: one line above the facts. */
.summary-empty { margin: 0; display: flex; flex-wrap: wrap; gap: 4px var(--s-2); align-items: baseline; }
.side-col { gap: var(--s-4); }
.portrait-error.left { text-align: left; max-width: none; margin-top: var(--s-2); }
/* Settled vs waiting (c191f): accepted facts carry Accepted; the candidates waiting sit in one block after them. */
.state-tag { margin: 0 0 6px; }
.linked-from { margin: 4px 0 0; }
.waiting-block { display: grid; gap: var(--s-4); padding-top: var(--s-4); border-top: 2px dashed color-mix(in srgb, var(--pencil) 45%, var(--line)); scroll-margin-top: var(--s-6); }
.waiting-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--s-2) var(--s-4); }
.waiting-head h3 { margin: 0; font-size: var(--text-md); font-weight: 600; color: var(--ink); }
.waiting-note { margin: calc(-1 * var(--s-3)) 0 0; }
.review-link { font-weight: 600; white-space: nowrap; }
.fact-groups h4 { margin: 0 0 var(--s-2); font-family: var(--font-heading); font-size: var(--text-sm); font-weight: 600; color: var(--muted); }
.waiting-link { color: inherit; }
/* The Timeline tab: one list, one page scroll (no sideways chart). */
.tl-list { display: grid; gap: var(--s-5); }
.tl-list h3 { margin: 0 0 var(--s-2); font-size: var(--text-sm); font-weight: 600; color: var(--muted); }
.tl-list h4 { display: flex; align-items: center; gap: 6px; margin: var(--s-3) 0 var(--s-2); font-size: var(--text-sm); font-weight: 600; }
.tl-list h4 svg { flex: none; color: var(--faint); }
.tl-note { margin: 0 0 var(--s-2); }
.tl-rows { list-style: none; margin: 0; padding: 0 0 0 var(--s-4); border-left: 2px solid var(--line-strong); display: grid; gap: var(--s-3); }
.tl-row { position: relative; display: grid; gap: 4px; min-width: 0; }
.tl-row::before { content: ""; position: absolute; left: calc(-1 * var(--s-4) - 6px); top: 7px; width: 10px; height: 10px; border-radius: 50%; background: var(--action); box-shadow: 0 0 0 1px var(--accent); }
.tl-when { font-size: var(--text-sm); font-weight: 600; color: var(--muted); overflow-wrap: anywhere; }
.fact-groups { display: grid; gap: var(--s-5); }
.fact-groups h3 { margin: 0 0 var(--s-2); font-size: var(--text-sm); font-weight: 600; color: var(--muted); }
.fact-item { padding: var(--s-3) var(--s-4); border: 1px solid var(--line); border-radius: var(--r-md); background: var(--surface); min-width: 0; }
/* A candidate waiting for review: dashed pencil edge, never the accepted fact's solid card. */
.fact-item.waiting { border-style: dashed; border-color: color-mix(in srgb, var(--pencil) 55%, var(--line)); background: var(--raised); }
.waiting-tag { margin: 0 0 6px; }
.linkish { background: none; border: 0; padding: 0; font: inherit; font-weight: 600; color: var(--ink); cursor: pointer; text-decoration: underline; text-decoration-color: var(--action-edge); text-decoration-thickness: 1.5px; text-underline-offset: 3px; }
.linkish:hover { text-decoration-color: currentColor; }
.side-note { margin: calc(-1 * var(--s-3)) 0 var(--s-3); }
.fields { margin: 0; display: grid; gap: var(--s-3); }
.fields dt { font-size: var(--text-xs); font-weight: 600; color: var(--faint); }
.fields dd { margin: 2px 0 0; white-space: pre-line; overflow-wrap: anywhere; }
.medium { display: grid; justify-items: start; gap: var(--s-2); margin: var(--s-4) 0 0; padding-top: var(--s-3); border-top: 1px solid var(--line); }
.medium .btn { white-space: nowrap; }
.intro { margin: 0; max-width: 72ch; }
.app-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); padding: var(--s-3) var(--s-4); border-bottom: 1px solid var(--line); background: var(--surface); }
.app-head svg { color: var(--muted); }
.app-title { font: 600 var(--text-md) var(--font-heading); color: var(--ink); }
.passages { list-style: none; margin: 0; padding: 0; }
.passages li + li { border-top: 1px solid var(--line); }
.p-link { display: grid; grid-template-columns: 10ch minmax(0, 1fr) auto; gap: var(--s-3); padding: var(--s-3) var(--s-4); color: var(--ink); text-decoration: none; }
.p-link:hover { background: var(--surface); color: var(--ink); }
.p-link:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.cited { align-self: start; margin-top: 3px; }
.ln { color: var(--faint); font-size: var(--text-xs); text-align: right; padding-top: 4px; }
.p-text { font-family: var(--font-story); font-size: var(--text-md); line-height: 1.6; max-width: 70ch; }
.p-text mark { background: var(--highlight); color: var(--ink); border-radius: 2px; padding: 0 1px; }
.notes-tab { gap: var(--s-4); }
.text-notes { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-3); max-width: 760px; }
.notes { max-width: 70ch; line-height: 1.65; }
.notes :deep(p), .notes :deep(ul) { margin: 0 0 var(--s-3); }
.notes :deep(h3) { margin: var(--s-4) 0 var(--s-2); font-size: var(--text-md); }
.notes :deep(:first-child) { margin-top: 0; }
.notes :deep(code) { font-family: var(--font-code); font-size: 0.9em; background: var(--sunken); padding: 1px 4px; border-radius: var(--r-sm); }
.notes-input { font-family: var(--font-code); font-size: var(--text-sm); line-height: 1.6; }
@media (max-width: 900px) {
  .story-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 720px) {
  /* Phones: the six tabs wrap onto a second row instead of scrolling sideways (c191). */
  .entity-tabs :deep(.tabs) { flex-wrap: wrap; overflow-x: visible; mask-image: none; }
  .entity-tabs :deep(.tabs button) { padding: 10px 8px; }
  .fact-item { padding: var(--s-3); }
  .hero { gap: var(--s-3) var(--s-4); }
  .portrait { justify-items: start; width: auto; }
  .ident { flex-basis: 200px; }
  .portrait-error { text-align: left; }
  .ident h1 { font-size: var(--text-xl); }
  .details-row { grid-template-columns: 1fr; }
  .p-link { grid-template-columns: 30px 1fr; gap: var(--s-2); padding: var(--s-3); }
  .cited { grid-column: 2; justify-self: start; margin-top: 0; }
}
</style>
