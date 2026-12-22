<script setup lang="ts">
// Review Workbench: from 640px wide this route is a full-height app screen (definePageMeta({ fullHeight: true })); the browser
// page never scrolls, and the queue and source are sibling scrollers with fixed toolbar, candidate head and decide bar.
// Phones (<= 639px) get two views of one route — List and Suggestion (?c=<id> or ?fact=<id>) — one page scroll each, decide bar
// replacing the bottom nav in Suggestion view, Back returning to the same list scroll position, nothing lying over the list.
import { REJECT_REASONS, REVIEW_KEY, useReviewQueue } from '~/composables/reviewQueue'

definePageMeta({ fullHeight: true })
const q = await useReviewQueue()
provide(REVIEW_KEY, q)
const route = useRoute()
const router = useRouter()
await useTimelines()
const fill = useFillAction()

// Background extractions: new candidates join when each run finishes while the open candidate stays selected.
const { active: reading } = useExtractions(async () => {
  if (q.current.value) q.selectedId.value = q.current.value.id
  await q.refresh()
  refreshNuxtData('review-language')
})

// ---- Screen size ------------------------------------------------------------------------------------------------------------
const mounted = ref(false)
const phone = ref(false)
const narrow = ref(false) // <= 900px: source shows a clamped passage window
let mqPhone: MediaQueryList | undefined
let mqNarrow: MediaQueryList | undefined
const syncMq = () => { phone.value = !!mqPhone?.matches; narrow.value = !!mqNarrow?.matches }
onMounted(() => {
  mqPhone = matchMedia('(max-width: 639px)')
  mqNarrow = matchMedia('(max-width: 900px)')
  syncMq()
  mqPhone.addEventListener('change', syncMq)
  mqNarrow.addEventListener('change', syncMq)
  mounted.value = true
})
onBeforeUnmount(() => { mqPhone?.removeEventListener('change', syncMq); mqNarrow?.removeEventListener('change', syncMq) })
const clamp = computed(() => mounted.value && narrow.value)

// ---- Phone views: List and Suggestion (?c=<id>, or ?fact= deep link) --------------------------------------------------------
const candView = computed(() => !!(route.query.c || route.query.fact))
useHead(() => ({
  htmlAttrs: {
    class: [candView.value && 'rv-phone-cand', q.selecting.value && 'rv-phone-select'].filter(Boolean).join(' ') || undefined,
  },
}))
let queueY = 0
let pushed = false
let openedFromId: string | undefined
function openOnPhone(id: string) {
  queueY = window.scrollY
  pushed = true
  openedFromId = id
  q.selectedId.value = id
  router.push({ query: { ...route.query, c: id, fact: undefined } })
}
function backToQueue() {
  q.confirmShown.value = false
  if (pushed && window.history.state?.back) { router.back(); return }
  router.replace({ query: { ...route.query, c: undefined, fact: undefined } })
}
function stepPhone(id?: string) {
  if (id) router.replace({ query: { ...route.query, c: id, fact: undefined } })
}
// Entering Suggestion view starts at its top and focuses the candidate heading; returning to List restores the exact scroll
// position and returns focus to the row it came from (without scrolling).
watch(candView, async (on) => {
  if (!phone.value) return
  if (!on) q.confirmShown.value = false
  const returnId = !on ? (openedFromId ?? q.selectedId.value ?? q.current.value?.id ?? q.currentRejected.value?.id) : undefined
  await nextTick()
  if (on) {
    window.scrollTo({ top: 0, behavior: 'instant' })
    headPane.value?.focusHeading()
    requestAnimationFrame(() => {
      if (candView.value && !document.activeElement?.closest('[data-pane="head"]')) headPane.value?.focusHeading()
    })
  } else {
    requestAnimationFrame(() => {
      window.scrollTo({ top: queueY, behavior: 'instant' })
      queuePane.value?.focusRow(returnId)
    })
  }
  pushed = on && pushed
})

// ---- Panes ------------------------------------------------------------------------------------------------------------------
const queuePane = ref<{ keepInView: (id?: string) => void, focusQueue: () => void, focusRow: (id?: string) => void }>()
const headPane = ref<{ focusHeading: () => void }>()
const sourcePane = ref<{ toQuote: () => void, page: (d: 1 | -1) => void, focus: () => void, openHref: string }>()
const pubWarn = ref<{ focusAck: () => void }>()
const toolbar = ref<{ cycleGroup: () => void, setView: (v: 'waiting' | 'rejected') => void, clearFilters: () => void }>()
const work = ref<HTMLElement>()
const filtersOpen = ref(!!(q.docFilter.value || q.folderFilter.value || q.timelineFilter.value || q.languageFilter.value))

let pickedByClick = false
watch(() => q.current.value?.id ?? q.currentRejected.value?.id, async (id) => {
  if (pickedByClick) { pickedByClick = false; return }
  await nextTick()
  queuePane.value?.keepInView(id)
}, { flush: 'post' })

function pick(id: string) {
  if (phone.value) return openOnPhone(id)
  pickedByClick = true
  q.selectedId.value = id
}
function move(step: 1 | -1) {
  const i = q.index.value
  const id = q.nextUndecided(i, step)
  if (!id) return
  if (phone.value && candView.value) stepPhone(id)
  else q.selectedId.value = id
}
function moveRejected(step: 1 | -1) {
  const list = q.rejected.value
  const i = list.findIndex(f => f.id === q.currentRejected.value?.id)
  const next = list[i + step]
  if (!next) return
  if (phone.value && candView.value) stepPhone(next.id)
  else q.selectedId.value = next.id
}
function moveGroup(step: 1 | -1) {
  const gs = q.groups.value
  const gi = gs.findIndex(g => g.rows.some(r => r.f.id === q.current.value?.id))
  for (let i = gi + step; i >= 0 && i < gs.length; i += step) {
    const r = gs[i]!.rows.find(x => !x.decision)
    if (r) { q.selectedId.value = r.f.id; return }
  }
}

// ---- Decisions --------------------------------------------------------------------------------------------------------------
async function after(id: string | null) {
  if (!id) return
  const next = q.advanceFrom(id, phone.value && candView.value)
  if (next) stepPhone(next)
  await nextTick()
  if (phone.value && candView.value) headPane.value?.focusHeading()
  else work.value?.focus({ preventScroll: true })
}
function promptPublishedAck() {
  q.pubAckNotice.value = 'Tick the confirmation above to accept this with an open conflict.'
  pubWarn.value?.focusAck()
}
async function accept() {
  if (q.needsPublishedAck.value) { promptPublishedAck(); return }
  return after(await q.decide('accept'))
}
async function saveEdit() {
  if (q.pendingMerge.value) return submitEditMerge(true)
  if (q.needsPublishedAck.value) { promptPublishedAck(); return }
  return after(await q.decide('correct_and_accept'))
}
async function submitEditMerge(accept: boolean) {
  if (accept && q.needsPublishedAck.value) { promptPublishedAck(); return }
  await q.submitEditMerge(accept)
  await nextTick()
  if (phone.value && candView.value) headPane.value?.focusHeading()
  else work.value?.focus({ preventScroll: true })
}
function editFromMerge(keepId: string, absorbId: string) {
  if (phone.value && (!candView.value || route.query.c !== keepId)) {
    router.replace({ query: { ...route.query, c: keepId, fact: undefined } })
  }
  q.startEditMerge(keepId, absorbId)
}
async function confirmReject(reason?: string) {
  if (reason) q.form.rationale = reason
  after(await q.decide('reject'))
}
function openEdit() { q.open('edit') }
function openReject() { q.open('reject') }
function cancel() {
  q.cancel()
  if (phone.value && candView.value) headPane.value?.focusHeading()
  else work.value?.focus({ preventScroll: true })
}
function skip() { move(1) }
async function reopenRejected(id: string) {
  const list = q.rejected.value
  const i = list.findIndex(f => f.id === id)
  if (await q.reopen(id)) {
    const next = list[i + 1]?.id ?? list[i - 1]?.id
    if (phone.value && candView.value) {
      if (next) stepPhone(next)
      else backToQueue()
    } else q.selectedId.value = next
  }
}

watch(() => q.mode.value, (m) => { if (m !== 'idle') q.confirmShown.value = false })
watch(() => q.view.value, () => { q.confirmShown.value = false })

// ---- Keyboard (desktop) -----------------------------------------------------------------------------------------------------
const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229
function onKey(e: KeyboardEvent) {
  if (composing(e) || q.bulk.value || q.comparing.value || document.querySelector('dialog[open]')) return
  // Ctrl+Enter / Cmd+Enter submits Edit & accept from the form, the source and the decide bar (its published-clash tick included), never from
  // a control that has nothing to do with this candidate. The form handles its shortcuts first (EditForm).
  if (e.defaultPrevented) return
  if (q.mode.value === 'edit' && pressed(e, 'form.send')) {
    if (e.target instanceof Element && e.target.closest('.rv-toolbar, .rv-queue-pane, .rv-notices, .sidebar, .topbar, .menu-pop')) return
    e.preventDefault()
    saveEdit()
    return
  }
  if (e.ctrlKey || e.metaKey || e.altKey || phone.value) return
  const t = e.target instanceof Element ? e.target : null
  if (t instanceof HTMLInputElement && t.type === 'checkbox' && t.dataset.test === 'review-ack-published') {
    if (!e.repeat && q.mode.value === 'idle' && q.editor.value && q.view.value === 'waiting' && pressed(e, 'review.accept')) {
      e.preventDefault()
      accept()
    }
    return
  }
  if (t?.closest('input, textarea, select, [contenteditable], .sidebar, .topbar, .menu-pop')) return
  if (q.mode.value === 'reject') {
    const n = Number(e.key)
    if (!e.repeat && n >= 1 && n <= REJECT_REASONS.length) { e.preventDefault(); confirmReject(REJECT_REASONS[n - 1]) }
    else if (pressed(e, 'review.cancel')) { e.preventDefault(); cancel() }
    return
  }
  if (q.mode.value === 'edit') { if (pressed(e, 'review.cancel')) { e.preventDefault(); cancel() } return }
  const rejectedView = q.view.value === 'rejected'
  if (pressed(e, 'review.next')) rejectedView ? moveRejected(1) : move(1)
  else if (pressed(e, 'review.prev')) rejectedView ? moveRejected(-1) : move(-1)
  else if (pressed(e, 'review.nextGroup')) moveGroup(1)
  else if (pressed(e, 'review.prevGroup')) moveGroup(-1)
  else if (pressed(e, 'review.page') && !(t instanceof HTMLButtonElement) && !(t instanceof HTMLAnchorElement)) sourcePane.value?.page(e.shiftKey ? -1 : 1)
  else if (e.repeat) return
  else if (pressed(e, 'review.queue')) queuePane.value?.focusQueue()
  else if (pressed(e, 'review.source')) sourcePane.value?.focus()
  else if (pressed(e, 'review.quote')) sourcePane.value?.toQuote()
  else if (pressed(e, 'review.open') && sourcePane.value?.openHref) navigateTo(sourcePane.value.openHref)
  else if (pressed(e, 'review.filters')) filtersOpen.value = !filtersOpen.value
  else if (pressed(e, 'review.group') && !rejectedView) toolbar.value?.cycleGroup()
  else if (pressed(e, 'review.view')) toolbar.value?.setView(rejectedView ? 'waiting' : 'rejected')
  else if (pressed(e, 'review.cancel')) queuePane.value?.focusQueue()
  else if (!q.editor.value || rejectedView) return
  else if (pressed(e, 'review.accept')) accept()
  else if (pressed(e, 'review.edit')) openEdit()
  else if (pressed(e, 'review.reject')) openReject()
  else if (pressed(e, 'review.undo')) q.undo()
  else if (pressed(e, 'review.merge') && q.current.value && q.dupPartners(q.current.value).length) q.openCompare(q.current.value.id)
  else if (pressed(e, 'review.bulk')) q.bulkGroup()
  else return
  e.preventDefault()
}
onMounted(() => window.addEventListener('keydown', onKey))
onMounted(() => nextTick(() => {
  if (q.current.value) queuePane.value?.keepInView(q.current.value.id)
  if (phone.value && candView.value) headPane.value?.focusHeading()
}))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

// Guided tour opens the bulk confirmation with ?bulk=1; the person still reads and confirms.
function tourBulk() {
  if (route.query.bulk !== '1' || !q.editor.value) return
  q.bulkAll()
  navigateTo({ query: { ...route.query, bulk: undefined } }, { replace: true })
}
watch(() => route.query.bulk, tourBulk)
onMounted(tourBulk)

// Phones: measure chip row height (for sticky group headers), decide bar height and Select bar height (for bottom clearance).
const root = ref<HTMLElement>()
let sizes: ResizeObserver | undefined
const measure = () => {
  const el = root.value
  if (!el) return
  const chips = el.querySelector<HTMLElement>('[data-pane="toolbar"]')
  const bar = el.querySelector<HTMLElement>('[data-pane="decide"]')
  const selBar = el.querySelector<HTMLElement>('.rv-selectbar')
  el.style.setProperty('--rv-chips-bottom', `${52 + (chips?.offsetHeight ?? 46)}px`)
  el.style.setProperty('--rv-decide-h', `${bar?.offsetHeight ?? 84}px`)
  el.style.setProperty('--rv-select-h', `${selBar?.offsetHeight ?? 0}px`)
}
onMounted(() => {
  sizes = new ResizeObserver(measure)
  watchEffect(() => {
    void q.current.value?.id; void q.currentRejected.value?.id; void q.mode.value; void candView.value; void q.confirmShown.value; void q.selecting.value; void q.pubHits.value.length; void q.pubAckNotice.value
    nextTick(() => {
      sizes?.disconnect()
      for (const sel of ['[data-pane="toolbar"]', '[data-pane="decide"]', '.rv-selectbar']) {
        const el = root.value?.querySelector(sel)
        if (el) sizes?.observe(el)
      }
      measure()
    })
  })
})
onBeforeUnmount(() => sizes?.disconnect())

// ---- Screen states ----------------------------------------------------------------------------------------------------------
const allDone = computed(() => q.view.value === 'waiting' && q.flat.value.length > 0 && !q.waiting.value.length)
const empty = computed(() => q.view.value === 'waiting' && !q.flat.value.length && !(q.filtered.value && q.elsewhere.value > 0) && q.criticFilter.value === 'all')
const stripPos = computed(() => {
  if (q.view.value === 'rejected') {
    const i = q.rejected.value.findIndex(f => f.id === q.currentRejected.value?.id)
    return i >= 0 ? `${i + 1} of ${q.rejected.value.length}` : '–'
  }
  return `${q.currentRow.value?.n ?? '–'} of ${q.flat.value.length}`
})
const canPrev = computed(() => (q.view.value === 'rejected'
  ? q.rejected.value.findIndex(f => f.id === q.currentRejected.value?.id) > 0
  : q.nextUndecided(q.index.value, -1) !== undefined))
const canNext = computed(() => (q.view.value === 'rejected'
  ? q.rejected.value.findIndex(f => f.id === q.currentRejected.value?.id) < q.rejected.value.length - 1
  : q.nextUndecided(q.index.value, 1) !== undefined))
</script>

<template>
  <div ref="root" class="rv" :class="{ 'rv-cand': candView, 'rv-empty-screen': empty, 'rv-selecting': q.selecting.value }">
    <div class="rv-notices">
      <AiBlockedNotice feature="AI extraction and AI notes" class="rv-notice" />
      <LanguageNotice v-if="!q.docFilter.value && !q.folderFilter.value && !q.timelineFilter.value" class="rv-notice" @changed="q.refresh()" />
      <p v-if="reading.length" class="notice info rv-notice" role="status"><span class="spinner" aria-hidden="true" />{{ counted(reading.length, 'document') }} still being read; new candidates appear here.</p>
    </div>

    <ReviewToolbar ref="toolbar" v-model:filters="filtersOpen" />

    <UiPanel v-if="empty" class="rv-empty">
      <UiEmptyState :title="q.reviewed.value ? 'Queue done' : 'Nothing waiting for review'" :icon="q.reviewed.value ? 'check' : 'review'">
        <template v-if="q.tally.value.all">You decided {{ q.tally.value.all }}: {{ q.tally.value.accepted }} accepted, {{ q.tally.value.rejected }} rejected.</template>
        <template v-else-if="q.reviewed.value">All {{ q.reviewed.value }} candidates have a decision.</template>
        <template v-else-if="stillReading(q.stats.value)">Candidates appear here as soon as the AI finishes reading.</template>
        <template v-else-if="q.stats.value?.documents">No candidates were proposed from this project’s sources. Select words in a source to add a fact, or send one here for someone to review.</template>
        <template v-else>Add sources on Home and the AI’s candidates show up here. You can also select text in a source and send a fact here for someone to review.</template>
        <template v-if="q.reviewed.value || q.tally.value.all || q.stats.value?.canon" #actions>
          <UiButton variant="primary" to="/canon" icon="canon">Browse canon</UiButton>
          <UiButton to="/conflicts" icon="conflicts">Check conflicts</UiButton>
          <UiButton v-if="q.rejected.value.length" @click="toolbar?.setView('rejected')">Rejected ({{ q.rejected.value.length }})</UiButton>
        </template>
        <template v-else #actions>
          <UiButton variant="primary" :icon="fill.icon" :to="fill.to">{{ fill.label }}</UiButton>
        </template>
      </UiEmptyState>
    </UiPanel>

    <div v-else class="rv-body">
      <ReviewQueue ref="queuePane" class="rv-queue-pane" @pick="pick" />
      <section
        ref="work" class="rv-work panel candidate" tabindex="-1" data-tour="candidate"
        :data-fact="q.current.value?.id ?? q.currentRejected.value?.id"
        :aria-label="q.current.value ? `Candidate ${q.currentRow.value?.n ?? ''} of ${q.flat.value.length}` : 'Candidate'"
      >
        <div class="rv-strip" data-pane="strip">
          <button type="button" class="rv-strip-back" @click="backToQueue"><UiIcon name="arrow" :size="16" class="flip" />List</button>
          <span class="rv-strip-pos">{{ stripPos }}</span>
          <button type="button" class="rv-strip-step" aria-label="Previous candidate" :disabled="!canPrev" @click="q.view.value === 'rejected' ? moveRejected(-1) : move(-1)"><UiIcon name="up" :size="18" class="left" /></button>
          <button type="button" class="rv-strip-step" aria-label="Next candidate" :disabled="!canNext" @click="q.view.value === 'rejected' ? moveRejected(1) : move(1)"><UiIcon name="up" :size="18" class="right" /></button>
        </div>

        <div v-if="allDone" class="rv-work-empty">
          <UiEmptyState title="Queue done" icon="check">You decided {{ q.tally.value.all }}: {{ q.tally.value.accepted }} accepted, {{ q.tally.value.rejected }} rejected.<template v-if="q.elsewhere.value"> {{ counted(q.elsewhere.value, 'candidate') }} {{ q.elsewhere.value === 1 ? 'is' : 'are' }} waiting outside these filters.</template>
            <template #actions>
              <UiButton variant="primary" to="/canon" icon="canon">Browse canon</UiButton>
              <UiButton to="/conflicts" icon="conflicts">Check conflicts</UiButton>
            </template>
          </UiEmptyState>
        </div>

        <template v-else-if="q.current.value || q.currentRejected.value">
          <ReviewCandidateHead ref="headPane" @submit="saveEdit" @cancel="cancel" />
          <ReviewSource ref="sourcePane" :clamp="clamp" :phone="phone" />
          <ReviewDecideBar @accept="accept" @edit="openEdit" @reject="openReject" @confirm-reject="confirmReject" @cancel="cancel" @skip="skip" @reopen="reopenRejected" @merge="submitEditMerge(false)" @merge-accept="submitEditMerge(true)">
            <template #before-actions>
              <ReviewPublishedWarning ref="pubWarn" />
            </template>
          </ReviewDecideBar>
        </template>

        <div v-else class="rv-work-empty">
          <UiEmptyState v-if="q.view.value === 'rejected'" title="Nothing rejected" icon="review">Rejected candidates are kept here, with the reason, for the audit trail.</UiEmptyState>
          <UiEmptyState v-else title="No candidates match." icon="review">{{ counted(q.elsewhere.value, 'candidate') }} {{ q.elsewhere.value === 1 ? 'is' : 'are' }} waiting outside these filters.
            <template #actions><UiButton variant="primary" @click="toolbar?.clearFilters()">Clear filters</UiButton></template>
          </UiEmptyState>
        </div>
      </section>
    </div>

    <div v-if="q.selecting.value" class="rv-selectbar">
      <span class="small">{{ counted(q.ticked.size, 'selected') }}</span>
      <UiButton variant="primary" icon="check" :disabled="!q.ticked.size" @click="q.bulkTicked()">Accept {{ q.ticked.size }}…</UiButton>
      <UiButton @click="q.selecting.value = false; q.ticked.clear()">Cancel</UiButton>
    </div>

    <ReviewBulkConfirm />
    <ReviewMergeCompare @edit-wording="editFromMerge" />
  </div>
</template>

<style scoped>
/* ---- Desktop & tablet (>= 640px): full-height workbench inside the full-height shell (.app-full). ---- */
.rv { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; position: relative; }
.rv-notices { flex: none; display: grid; gap: 4px; padding: 0 var(--s-4); }
.rv-notices:has(> *) { padding-top: var(--s-2); }
.rv-notices > :deep(.notice) { margin: 0; padding: 6px 12px; align-items: center; }
.rv-notices > :deep(.notice:not(:first-child)) { display: none; }
.rv-body { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: var(--rv-q, 360px) minmax(0, 1fr); }
.rv-queue-pane { min-height: 0; }
.rv-work { display: flex; flex-direction: column; min-height: 0; min-width: 0; margin: 0; padding: 0; border: 0; border-radius: 0; box-shadow: none; background: var(--canvas); outline: none; }
.rv-work > :deep(.rv-head) { flex: none; max-height: 40%; overflow-y: auto; overscroll-behavior: contain; }
.rv-work > :deep(.rv-head.editing) { max-height: 65%; }
.rv-work > :deep(.rv-source) { flex: 1 1 0; }
.rv-work-empty { flex: 1; display: grid; place-items: center; padding: var(--s-5); }
.rv-strip { display: none; }
.rv-empty { margin: var(--s-4); }
.rv-selectbar { display: none; }
@media (min-width: 1440px) { .rv-body { --rv-q: 380px; } }
@media (max-width: 1279px) { .rv-body { --rv-q: 296px; } }
@media (max-width: 1099px) { .rv-body { --rv-q: 272px; } }
@media (max-width: 900px) { .rv-body { --rv-q: 264px; } }
@media (min-width: 640px) {
  .rv-selectbar {
    position: absolute; display: flex; left: 50%; transform: translateX(-50%);
    bottom: calc(var(--bottom-nav-h, 0px) + 84px); z-index: 30; align-items: center; gap: var(--s-2);
    padding: var(--s-2) var(--s-3); border: 1px solid var(--line-strong); border-radius: var(--r-lg);
    background: var(--raised); box-shadow: var(--elev-overlay);
  }
}

/* ---- Phones (<= 639px): two views of one route; the page is the only scroller. ---- */
@media (max-width: 639px) {
  .rv { display: block; margin: calc(-1 * var(--s-5)) calc(-1 * var(--fab-gutter)) 0 calc(-1 * var(--s-4)); }
  .rv-notices { padding: var(--s-2) var(--s-4) 0; }
  .rv-body { display: block; }
  .rv-empty { margin: var(--s-4); }
  .rv:not(.rv-cand) .rv-work { display: none; }
  .rv.rv-cand :deep(.rv-toolbar), .rv.rv-cand .rv-queue-pane, .rv.rv-cand .rv-notices { display: none; }
  .rv-work { display: block; padding-bottom: var(--rv-decide-h, 88px); }
  .rv.rv-selecting .rv-queue-pane { padding-bottom: calc(max(var(--rv-select-h, 0px), 64px + env(safe-area-inset-bottom, 0px)) + var(--s-3)); }
  .rv-work > :deep(.rv-head) { max-height: none; overflow: visible; }
  .rv-strip { position: sticky; top: 52px; z-index: 15; display: flex; align-items: center; gap: var(--s-2); height: 44px; padding: 0 var(--s-3); border-bottom: 1px solid var(--line); background: var(--canvas); }
  .rv-strip-back { display: inline-flex; align-items: center; gap: 4px; min-height: 36px; padding: 0 var(--s-3); border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--raised); color: var(--ink); font: 600 var(--text-sm) var(--font-ui); cursor: pointer; }
  .rv-strip-pos { flex: 1; text-align: center; font-size: var(--text-sm); color: var(--muted); font-variant-numeric: tabular-nums; }
  .rv-strip-step { display: grid; place-items: center; width: 36px; height: 36px; border: 1px solid var(--line-strong); border-radius: 50%; background: var(--raised); color: var(--ink); cursor: pointer; }
  .rv-strip-step:disabled { color: var(--faint); cursor: default; }
  .flip { transform: rotate(180deg); }
  .left { transform: rotate(-90deg); }
  .right { transform: rotate(90deg); }
  .rv-selectbar {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 26; display: flex; align-items: center; gap: var(--s-2);
    padding: var(--s-2) var(--s-3) calc(var(--s-2) + env(safe-area-inset-bottom, 0px));
    border-top: 1px solid var(--line); background: var(--raised);
  }
  .rv-selectbar .small { flex: 1; }
}
</style>

<style>
/* The wide workbench has no page scrollbar, so a dialog must not reserve room for one (main.css does for pages that scroll): the page moved 15px. */
@media (min-width: 640px) { html:has(.rv):has(dialog:modal) { scrollbar-gutter: auto; } }
/* Phones: Suggestion view and Select mode take the bottom nav's place (their own bar sits there). */
@media (max-width: 639px) {
  html.rv-phone-cand, html.rv-phone-select { --bottom-nav-h: 0px; }
  html.rv-phone-select { scroll-padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px)); }
  html.rv-phone-cand .bottom-nav, html.rv-phone-select .bottom-nav { display: none; }
  html.rv-phone-cand .shell { padding-bottom: 0; }
  html.rv-phone-cand .shell > :is(.viewer-note, .email-banner, .billing-banner) { display: none; }
}
</style>
