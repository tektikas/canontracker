<script setup lang="ts">
// Review's toolbar (never scrolls): title and progress, Group (Entity default, Document, None), Filters, Bulk accept…, Select
// and the ⋯ menu (Show AI flags first, Ask for AI notes, Hide done, Rejected). On phones it is a sticky chip row at the top of
// the List view. Active ?entity= / ?entity_run= filter chips and unfolding filters sit inside this non-scrolling header strip.
import { GROUP_LABEL, type ReviewGroup } from '~/composables/reviewQueue'

const q = useReview()
const route = useRoute()
const filtersOpen = defineModel<boolean>('filters', { default: false })
const { branched } = useTimelineNames()
const { data: language } = useFetch('/api/language', { key: 'review-language', lazy: true })
const { data: libDocs } = useFetch('/api/documents', { key: 'review-docs', lazy: true, default: () => [] })
const { data: library } = useFetch('/api/library', { key: 'review-library', lazy: true })

const docOptions = computed(() => (libDocs.value ?? []).filter(d => d.pending_facts > 0 || d.id === q.docFilter.value))
const folderOptions = computed(() => (library.value?.folders ?? []).map((f) => {
  const ids = new Set([f.id, ...(library.value?.folders ?? []).filter(c => c.parent_id === f.id).map(c => c.id)])
  const parent = library.value?.folders.find(p => p.id === f.parent_id)
  return { id: f.id, path: parent ? `${parent.name} / ${f.name}` : f.name, pending: (libDocs.value ?? []).filter(d => d.folder_id && ids.has(d.folder_id)).reduce((n, d) => n + d.pending_facts, 0) }
}).filter(f => f.pending > 0 || f.id === q.folderFilter.value))

const filterCount = computed(() => [q.docFilter.value, q.folderFilter.value, q.timelineFilter.value, q.languageFilter.value, q.entityFilter.value, q.runFilter.value].filter(Boolean).length + (q.criticFilter.value === 'all' ? 0 : 1))
const setQuery = (patch: Record<string, string | undefined>) => navigateTo({ query: { ...route.query, ...patch, fact: undefined, c: undefined } }, { replace: true })
const setFilter = (k: 'doc' | 'folder' | 'timeline', v: string) => setQuery({ [k]: v || undefined })
const clearChip = (k: 'entity' | 'entity_run') => setQuery({ [k]: undefined })
function clearFilters() {
  q.criticFilter.value = 'all'
  q.filterNotice.value = ''
  if (q.filtered.value) setQuery({ doc: undefined, folder: undefined, timeline: undefined, language: undefined, entity: undefined, entity_run: undefined })
}
const setGroup = (g: ReviewGroup) => setQuery({ group: g === 'entity' ? undefined : g })
const cycleGroup = () => setGroup(q.group.value === 'entity' ? 'document' : q.group.value === 'document' ? 'none' : 'entity')
const setView = (v: 'waiting' | 'rejected') => setQuery({ view: v === 'rejected' ? 'rejected' : undefined })
const pct = computed(() => (q.total.value ? Math.round((q.reviewed.value / q.total.value) * 100) : 0))
defineExpose({ cycleGroup, setView, clearFilters })
</script>

<template>
  <div class="rv-toolbar" data-pane="toolbar">
    <div class="rv-bar">
      <h1 class="rv-title">Review</h1>
      <div v-if="q.view.value === 'waiting' && (q.total.value || q.waitingTotal.value)" class="rv-progress" role="status">
        <template v-if="q.anyFilter.value">
          <span class="rv-count"><b>{{ q.shownWaiting.value.length }} left</b> here · {{ q.waitingTotal.value }} in all</span>
          <span class="rv-count-short"><b>{{ q.shownWaiting.value.length }} left</b> here · {{ q.waitingTotal.value }} in all</span>
        </template>
        <template v-else>
          <span class="rv-count"><b>{{ q.reviewed.value }} of {{ q.total.value }}</b> reviewed · {{ q.waitingTotal.value }} left</span>
          <span class="rv-count-short"><b>{{ q.reviewed.value }}/{{ q.total.value }}</b> · {{ q.waitingTotal.value }} left</span>
          <span class="rv-meter" aria-hidden="true"><span :style="{ width: `${pct}%` }" /></span>
        </template>
      </div>
      <p v-else-if="q.view.value === 'rejected'" class="rv-count small muted">{{ counted(q.rejected.value.length, 'rejected candidate') }} · kept for the audit trail, never canon</p>
      <span class="rv-grow" />
      <div class="rv-actions">
        <template v-if="q.view.value === 'waiting'">
          <UiMenu label="Group" class="rv-menu">
            <template #trigger><span>Group<span class="long">: {{ GROUP_LABEL[q.group.value] }}</span></span></template>
            <template #default="{ close }">
              <div class="menu-label">Group the queue by</div>
              <button v-for="g in (['entity', 'document', 'none'] as const)" :key="g" type="button" class="menu-item" :aria-current="q.group.value === g || undefined" @click="setGroup(g); close()">
                {{ GROUP_LABEL[g] }}<UiIcon v-if="q.group.value === g" name="check" :size="16" class="menu-end" />
              </button>
            </template>
          </UiMenu>
          <button type="button" class="rv-chip" :aria-expanded="filtersOpen" aria-controls="rv-filters" @click="filtersOpen = !filtersOpen">Filters<template v-if="filterCount"> ({{ filterCount }})</template></button>
          <button v-if="q.editor.value" type="button" class="rv-chip" data-tour="bulk" :disabled="!q.bulkReadyCount.value" @click="q.bulkAll()"><span class="long">Bulk accept…</span><span class="short">Bulk</span></button>
          <button v-if="q.editor.value" type="button" class="rv-chip rv-select" :aria-pressed="q.selecting.value" @click="q.selecting.value = !q.selecting.value; q.ticked.clear()">{{ q.selecting.value ? 'Done selecting' : 'Select' }}</button>
        </template>
        <button v-else type="button" class="rv-chip" @click="setView('waiting')">Back to waiting</button>
        <UiMenu label="More review actions" class="rv-menu rv-more">
          <template #trigger><UiIcon name="more" :size="18" /></template>
          <template #default="{ close }">
            <button v-if="q.editor.value && q.view.value === 'waiting'" type="button" class="menu-item rv-select-item" @click="q.selecting.value = !q.selecting.value; q.ticked.clear(); close()">{{ q.selecting.value ? 'Done selecting' : 'Select' }}</button>
            <label v-if="q.view.value === 'waiting'" class="menu-item"><input v-model="q.criticFirst.value" type="checkbox"> Show AI flags first</label>
            <button v-if="q.editor.value && q.unread.value.length && q.view.value === 'waiting'" type="button" class="menu-item" :disabled="q.criticBusy.value" @click="q.askCritic(q.unread.value.map(f => f.id)); close()">Ask for AI notes ({{ q.unread.value.length }})</button>
            <button v-if="q.doneCount.value && q.view.value === 'waiting'" type="button" class="menu-item" @click="q.flat.value.filter(r => r.decision).forEach(r => q.hidden.add(r.f.id)); close()">Hide done ({{ q.doneCount.value }})</button>
            <button type="button" class="menu-item" @click="setView(q.view.value === 'rejected' ? 'waiting' : 'rejected'); close()">{{ q.view.value === 'rejected' ? 'Waiting' : `Rejected (${q.rejected.value.length})` }}</button>
            <a href="/help/review" target="_blank" rel="noopener" class="menu-item">Help for Review</a>
          </template>
        </UiMenu>
        <HelpButton class="rv-help" />
      </div>
    </div>

    <div v-if="q.entityFilter.value || q.runFilter.value" class="filter-chips" data-test="filter-chips">
      <span v-if="q.runFilter.value" class="filter-chip"><span>Only the candidates from {{ q.runFilterText.value }}</span><button type="button" class="chip-x" aria-label="Clear this filter" @click="clearChip('entity_run')"><UiIcon name="close" :size="14" /></button></span>
      <span v-if="q.entityFilter.value" class="filter-chip"><span>Only {{ q.entityFilterName.value }}’s candidates</span><button type="button" class="chip-x" aria-label="Clear this filter" @click="clearChip('entity')"><UiIcon name="close" :size="14" /></button></span>
    </div>

    <p v-if="q.last.value && !q.confirmShown.value && q.last.value.undo" class="rv-last small muted">
      Last: {{ q.last.value.decision === 'merged' ? `Merged #${q.last.value.n} into #${q.last.value.mergedIntoN ?? '?'}` : `Rejected #${q.last.value.n}` }} · <button type="button" class="linklike" :disabled="!!q.reopening.value" @click="q.undo()">Undo</button>
    </p>
    <p v-if="q.filterNotice.value" class="rv-last small muted" data-test="filter-status" role="status">{{ q.filterNotice.value }}</p>
    <p v-if="q.criticNote.value" class="rv-last small muted" role="status">{{ q.criticNote.value }}</p>

    <div v-show="filtersOpen" id="rv-filters" class="rv-filters" role="group" aria-label="Filters">
      <label class="rv-field"><span>Document</span>
        <select :value="q.docFilter.value ?? ''" aria-label="Filter by document" @change="setFilter('doc', ($event.target as HTMLSelectElement).value)">
          <option value="">All documents</option>
          <option v-for="d in docOptions" :key="d.id" :value="d.id">{{ d.title }} ({{ d.pending_facts }})</option>
        </select>
      </label>
      <label v-if="folderOptions.length || q.folderFilter.value" class="rv-field"><span>Folder</span>
        <select :value="q.folderFilter.value ?? ''" aria-label="Filter by folder" @change="setFilter('folder', ($event.target as HTMLSelectElement).value)">
          <option value="">All folders</option>
          <option v-for="f in folderOptions" :key="f.id" :value="f.id">{{ f.path }} ({{ f.pending }})</option>
        </select>
      </label>
      <label v-if="branched" class="rv-field"><span>Timeline</span>
        <TimelineFilter :model-value="q.timelineFilter.value ?? ''" @update:model-value="v => setFilter('timeline', v)" />
      </label>
      <label class="rv-field"><span>AI note</span>
        <select v-model="q.criticFilter.value" aria-label="Filter by AI note">
          <option value="all">All</option>
          <option value="reject" :disabled="!q.criticCount('reject')">Says reject ({{ q.criticCount('reject') }})</option>
          <option value="needs_edit" :disabled="!q.criticCount('needs_edit')">Says needs edit ({{ q.criticCount('needs_edit') }})</option>
          <option value="keep" :disabled="!q.criticCount('keep')">No issue found ({{ q.criticCount('keep') }})</option>
          <option value="none" :disabled="!q.criticCount('none')">No note yet ({{ q.criticCount('none') }})</option>
        </select>
      </label>
      <p v-if="q.languageFilter.value" class="rv-lang small muted">Only candidates that aren’t in {{ language?.name ?? 'the project’s language' }}.</p>
      <button v-if="filterCount" type="button" class="linklike small" @click="clearFilters">Clear filters</button>
    </div>
  </div>
</template>

<style scoped>
.rv-toolbar { flex: none; display: grid; gap: 4px; padding: var(--s-2) var(--s-4); border-bottom: 1px solid var(--line); background: var(--canvas); }
.rv-bar { display: flex; align-items: center; gap: var(--s-3); min-width: 0; }
.rv-title { margin: 0; font-family: var(--font-heading); font-size: 1.25rem; line-height: 1.2; flex: none; }
.rv-progress { display: grid; gap: 4px; min-width: 0; }
.rv-count { font-size: var(--text-sm); color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin: 0; }
.rv-count b { color: var(--ink); font-weight: 600; }
.rv-count-short { display: none; font-size: var(--text-sm); color: var(--muted); white-space: nowrap; }
.rv-count-short b { color: var(--ink); }
.rv-meter { display: block; width: 160px; height: 4px; border-radius: 2px; background: var(--sunken); overflow: hidden; }
.rv-meter span { display: block; height: 100%; background: var(--action); transition: width var(--dur-2) var(--ease); }
.rv-grow { flex: 1; }
.rv-actions { display: flex; align-items: center; gap: var(--s-2); flex: none; }
.rv-chip { display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 0 var(--s-3); border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--raised); color: var(--ink); font: 600 var(--text-sm) var(--font-ui); white-space: nowrap; cursor: pointer; }
.rv-chip:hover:not(:disabled) { border-color: var(--ink); }
.rv-chip:disabled { color: var(--faint); cursor: default; }
.rv-chip[aria-expanded="true"], .rv-chip[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--action-edge); }
.rv-menu :deep(.menu-trigger) { min-height: 34px; padding: 0 var(--s-3); border-radius: var(--r-pill); border: 1px solid var(--line-strong); background: var(--raised); font: 600 var(--text-sm) var(--font-ui); white-space: nowrap; }
.rv-more :deep(.menu-trigger) { padding: 0; width: 34px; justify-content: center; }
.menu-end { margin-left: auto; color: var(--accent); }
label.menu-item { cursor: pointer; font-weight: 400; }
label.menu-item input { width: auto; accent-color: var(--action); }
.rv-help { flex: none; }
.rv-select-item { display: none !important; }
.rv-last { margin: 0; }
.filter-chips { display: flex; flex-wrap: wrap; gap: var(--s-2); padding-top: 2px; min-width: 0; }
.filter-chip { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-width: 0; padding: 3px 6px 3px 10px; border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--raised); font-size: var(--text-xs); color: var(--ink); }
.filter-chip span { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chip-x { display: grid; place-items: center; flex: none; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--muted); cursor: pointer; }
.chip-x:hover { background: var(--sunken); color: var(--ink); }
.linklike { background: none; border: 0; padding: 0; color: var(--ink); cursor: pointer; font: inherit; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
.linklike:disabled { color: var(--faint); cursor: default; }
.rv-filters { display: flex; flex-wrap: wrap; align-items: end; gap: var(--s-2) var(--s-3); padding: var(--s-2) 0 2px; }
.rv-field { display: grid; gap: 2px; min-width: 0; flex: 0 1 220px; font-size: var(--text-xs); font-weight: 600; color: var(--faint); }
.rv-field select { width: 100%; min-width: 0; min-height: 32px; padding-block: 4px; text-overflow: ellipsis; font-weight: 400; }
.rv-lang { margin: 0; flex-basis: 100%; }
.short { display: none; }
@media (max-width: 900px) { .rv-help { display: none; } }
@media (max-width: 1100px) { .rv-meter { width: 100px; } }
@media (max-width: 1000px) { .rv-count { display: none; } .rv-count-short { display: inline; } }
@media (max-width: 639px) {
  .rv-toolbar { position: sticky; top: 52px; z-index: 15; padding: 6px var(--s-4); }
  .rv-title { display: none; }
  .rv-meter { display: none; }
  .rv-bar { gap: var(--s-2); flex-wrap: wrap; }
  .rv-grow { display: none; }
  .rv-actions { flex: 1 1 auto; justify-content: flex-end; flex-wrap: wrap; gap: 6px; }
  .rv-chip, .rv-menu :deep(.menu-trigger) { min-height: 36px; padding: 0 10px; }
  .rv-more :deep(.menu-trigger) { width: 36px; padding: 0; }
  .rv-field { flex-basis: 100%; }
  .long, .rv-select { display: none; }
  .short { display: inline; }
  .rv-select-item { display: flex !important; }
  .rv-progress { flex: 0 1 auto; }
  .rv-field select { min-height: 44px; }
}
@media (max-width: 379px) { .rv-actions { justify-content: flex-start; } }
</style>
