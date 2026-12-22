<script setup lang="ts">
// The source pane. From 640px wide it is a scroller of its own, a sibling of the queue (never nested): from 901px it shows the
// whole cited document; between 640 and 900 it shows the clamped window; on phones it is part of the Suggestion view and the
// page scrolls it (with leadSentence so the quote sits above the decide bar). On every candidate change, the first highlighted
// <mark> is placed at 30% of the pane height without touching the queue or window scroll.
const q = useReview()
const props = defineProps<{ clamp: boolean, phone?: boolean }>()
const root = ref<HTMLElement>()
const evIndex = ref(0)
const steps = ref(0)
const f = computed(() => q.current.value ?? q.currentRejected.value)
watch(() => f.value?.id, () => { evIndex.value = 0; steps.value = 0 })
const source = computed(() => f.value?.evidence[evIndex.value] ?? f.value?.evidence[0])
const docId = computed(() => source.value?.document_id as string | undefined)

// useRequestFetch forwards the session cookie during SSR; a bare $fetch there is signed out and the pane would hydrate empty.
const reqFetch = useRequestFetch()
const { data: doc } = await useAsyncData('review-source', () => (docId.value ? reqFetch(`/api/documents/${docId.value}`) : Promise.resolve(null)), { watch: [docId] })
const docReady = computed(() => (doc.value && doc.value.id === docId.value ? doc.value : null))
const blocked = computed(() => !!f.value && !q.verified(f.value))

const isScroller = () => !!root.value && getComputedStyle(root.value).overflowY !== 'visible'
const activeEl = () => (source.value?.passage_id ? root.value?.querySelector<HTMLElement>(`[id="${CSS.escape(source.value.passage_id)}"]`) : null)
const quoteEl = () => activeEl()?.querySelector<HTMLElement>('mark:not(.soft)') ?? activeEl()

const away = ref(false)
let userScrolled = false

function updateAway() {
  const el = quoteEl()
  const box = root.value
  if (!el || !box || !isScroller()) { away.value = false; return }
  const r = el.getBoundingClientRect()
  const b = box.getBoundingClientRect()
  away.value = r.bottom < b.top + 24 || r.top > b.bottom - 20
}

// Put the highlighted quote's first line at ~30% from the top of the source pane (clamped to valid scroll bounds).
function toQuote() {
  const box = root.value
  if (!box || !isScroller()) return
  const el = quoteEl()
  if (!el) { box.scrollTop = 0; away.value = false; return }
  const b = box.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  const targetOffset = Math.max(box.clientHeight * 0.3, 64)
  const nextTop = box.scrollTop + (r.top - b.top) - targetOffset
  const maxTop = Math.max(0, box.scrollHeight - box.clientHeight)
  box.scrollTop = Math.max(0, Math.min(maxTop, Math.round(nextTop)))
  updateAway()
}

function scheduleToQuote() {
  userScrolled = false
  nextTick(() => {
    toQuote()
    requestAnimationFrame(() => {
      if (!userScrolled) toQuote()
    })
  })
}

watch(() => [docReady.value?.id, source.value?.passage_id, source.value?.quote, f.value?.id, props.clamp] as const, scheduleToQuote, { flush: 'post' })

let ro: ResizeObserver | undefined
onMounted(() => {
  scheduleToQuote()
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    document.fonts.ready.then(() => { if (!userScrolled) toQuote() })
  }
  ro = new ResizeObserver(() => {
    if (!userScrolled) toQuote()
    else updateAway()
  })
  if (root.value) ro.observe(root.value)
})
onBeforeUnmount(() => ro?.disconnect())

function onUserInteract() { userScrolled = true }
function onScroll() { updateAway() }
function jumpToQuote() { userScrolled = false; toQuote() }
function page(dir: 1 | -1) {
  const box = root.value
  if (!box || !isScroller()) return
  userScrolled = true
  box.scrollBy({ top: dir * box.clientHeight * 0.85, behavior: 'instant' })
  updateAway()
}
function focus() { root.value?.focus({ preventScroll: true }) }
const openHref = computed(() => (source.value
  ? `/documents/${source.value.document_id}${source.value.passage_id ? `${source.value.id ? `?ev=${source.value.id}` : ''}#${source.value.passage_id}` : ''}`
  : ''))
defineExpose({ toQuote: jumpToQuote, page, focus, openHref, root })
</script>

<template>
  <div
    ref="root" class="rv-source" data-pane="source" tabindex="-1"
    @scroll.passive="onScroll" @wheel.passive="onUserInteract" @touchstart.passive="onUserInteract" @pointerdown.passive="onUserInteract"
  >
    <header v-if="source" class="rv-src-head">
      <span class="rv-src-title" :title="source.document_title"><UiIcon name="file" :size="15" /><b>{{ source.document_title }}</b></span>
      <span class="rv-src-where">{{ !source.verified ? 'no matching line' : source.start_ms != null ? `at ${clockMs(source.start_ms)}` : `cited at line ${source.start_line}` }}</span>
      <ClipButton v-if="source.verified && source.start_ms != null" :doc-id="source.document_id" :start="source.start_ms" :end="source.end_ms" label="Play" />
      <span class="rv-src-actions">
        <template v-if="f && f.evidence.length > 1">
          <button v-for="(e, i) in f.evidence" :key="e.id" type="button" class="rv-src-btn" :aria-pressed="i === evIndex" @click="evIndex = i">Source {{ i + 1 }}</button>
        </template>
        <NuxtLink :to="openHref" class="rv-src-btn">Open document</NuxtLink>
      </span>
    </header>
    <div class="rv-src-body" :class="{ blocked }">
      <PassageReader
        v-if="docReady" v-model:steps="steps"
        :doc="docReady" :active="source?.passage_id" :quote="source?.verified ? source.quote : undefined"
        :clamp="clamp" :lead-sentence="phone" no-keys
        :annotate="q.editor.value && docReady.latest.id === docReady.id"
        @saved="q.sourceSaved"
      />
      <p v-else-if="source" class="faint small">Loading source…</p>
    </div>
    <button v-if="away && !clamp" type="button" class="rv-back" @click="jumpToQuote">Back to quote <kbd>{{ keyLabel('review.quote') }}</kbd></button>
  </div>
</template>

<style scoped>
.rv-source { position: relative; min-width: 0; background: var(--canvas); outline: none; }
@media (min-width: 640px) {
  .rv-source { overflow-y: auto; overscroll-behavior: contain; min-height: 0; }
}
.rv-src-head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--s-2); padding: var(--s-2) var(--s-5); border-bottom: 1px solid var(--line); background: var(--surface); font-size: var(--text-sm); }
.rv-src-title { display: inline-flex; align-items: center; gap: 6px; min-width: 0; flex: 0 1 auto; }
.rv-src-title b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-src-title svg { flex: none; color: var(--faint); }
.rv-src-where { color: var(--faint); font-size: var(--text-xs); white-space: nowrap; }
.rv-src-actions { display: flex; gap: 6px; margin-left: auto; }
.rv-src-btn { display: inline-flex; align-items: center; min-height: 28px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--raised); color: var(--ink); font: 600 var(--text-xs) var(--font-ui); text-decoration: none; cursor: pointer; white-space: nowrap; }
.rv-src-btn[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--action-edge); }
.rv-src-body { padding: var(--s-3) var(--s-5) var(--s-6); }
.rv-src-body :deep(.reader) { max-width: 72ch; }
/* The cited passage gets a crisp 3px left rule without a wash, so the marigold <mark> stands out cleanly in both light and dark themes. */
.rv-src-body :deep(.passage.active) { box-shadow: inset 3px 0 0 var(--action-edge); background: none; }
.rv-src-body.blocked :deep(.passage.active) { box-shadow: inset 3px 0 0 var(--bad); background: none; }
.rv-src-body.blocked :deep(.passage.active .text) { text-decoration: underline wavy color-mix(in srgb, var(--bad) 70%, transparent); text-underline-offset: 4px; }
.rv-back { position: sticky; bottom: var(--s-3); left: 100%; float: right; margin: 0 var(--s-4) var(--s-3) 0; display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0 var(--s-3); border: 1px solid var(--action-edge); border-radius: var(--r-pill); background: var(--raised); color: var(--ink); font: 600 var(--text-sm) var(--font-ui); box-shadow: var(--elev-overlay); cursor: pointer; }
@media (max-width: 639px) {
  .rv-src-head { padding: var(--s-2) var(--s-4); }
  .rv-src-body { padding: var(--s-2) var(--s-4) var(--s-4); }
}
</style>
