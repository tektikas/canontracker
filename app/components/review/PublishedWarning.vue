<script setup lang="ts">
// Warning shown in the decide bar when a waiting candidate (or an edited form after 409) contradicts locked published canon.
// Shows at most the first clash in full plus an "and N more" disclosure so the warning, tick and Accept button fit in view
// without scrolling the source or adding a scroll box. Viewers see the warning without the tick.
// When there is no published clash, a softer quiet line notes any contradiction against a finished Work (never blocking).
const q = useReview()
const expanded = ref(false)
const expandedFin = ref(false)
const ackInput = ref<HTMLInputElement>()

const active = computed(() =>
  !q.currentRejected.value
  && !!q.current.value
  && !q.currentRow.value?.decision
  && q.mode.value !== 'reject',
)
const show = computed(() => active.value && q.pubHits.value.length > 0)
const showFinished = computed(() => active.value && q.pubHits.value.length === 0 && q.finHits.value.length > 0)
watch(() => [q.current.value?.id, q.mode.value, q.pubHits.value] as const, () => { expanded.value = false; expandedFin.value = false })
const shownHits = computed(() => (expanded.value ? q.pubHits.value : q.pubHits.value.slice(0, 1)))
const extraCount = computed(() => Math.max(0, q.pubHits.value.length - 1))
const endPeriod = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)

function focusAck() {
  ackInput.value?.focus({ preventScroll: true })
}
defineExpose({ focusAck })
</script>

<template>
  <div v-if="show" class="notice warn rv-pub" role="alert" data-test="review-published-warning">
    <UiIcon name="lock" :size="16" class="rv-pub-ico" />
    <div class="rv-pub-body">
      <p class="rv-pub-lead">
        <b>Contradicts published canon.</b> Accepting this opens {{ counted(q.pubHits.value.length, 'conflict') }} right away.
      </p>
      <div class="rv-pub-hits" :tabindex="expanded ? 0 : undefined">
        <div v-for="h in shownHits" :key="`${h.published_fact_id}-${h.rule}`" class="rv-pub-hit small" data-test="review-pub-hit">
          <div><b>Published ({{ h.published_source_title }}):</b> {{ h.published_statement }}</div>
          <div v-if="h.published_quote" class="faint">“{{ h.published_quote }}”</div>
          <div class="muted">{{ h.rationale }}</div>
        </div>
      </div>
      <button
        v-if="extraCount" type="button" class="linklike small rv-pub-more"
        :aria-expanded="expanded" data-test="review-pub-more"
        @click="expanded = !expanded"
      >
        {{ expanded ? 'Show fewer' : `and ${extraCount} more` }}
      </button>
      <label v-if="q.editor.value" class="rv-pub-ack small">
        <input ref="ackInput" v-model="q.ackPublished.value" type="checkbox" data-test="review-ack-published">
        <span>I’ve seen this clash with published canon. Accept with an open conflict.</span>
      </label>
      <p v-if="q.pubAckNotice.value && q.editor.value" class="rv-pub-hint small" data-test="review-pub-ack-hint" role="status">{{ q.pubAckNotice.value }}</p>
    </div>
  </div>
  <div v-else-if="showFinished" class="rv-fin small muted" role="status" data-test="review-finished-notice">
    <p class="rv-fin-line">
      <span>Doesn’t match “{{ q.finHits.value[0]!.source_title }}” (finished): {{ endPeriod(q.finHits.value[0]!.statement) }}</span>
      <button
        v-if="q.finHits.value.length > 1"
        type="button"
        class="linklike small rv-fin-toggle"
        :aria-expanded="expandedFin"
        @click="expandedFin = !expandedFin"
      >
        {{ expandedFin ? 'Show fewer' : `and ${q.finHits.value.length - 1} more` }}
      </button>
    </p>
    <p v-for="h in expandedFin ? q.finHits.value.slice(1) : []" :key="`${h.fact_id}-${h.rule}`" class="rv-fin-line">
      Doesn’t match “{{ h.source_title }}” (finished): {{ endPeriod(h.statement) }}
    </p>
  </div>
</template>

<style scoped>
.rv-pub { padding: 8px 12px; gap: 8px; }
.rv-pub-ico { flex: none; margin-top: 2px; color: var(--warn); }
.rv-pub-body { display: grid; gap: 4px; min-width: 0; flex: 1 1 auto; color: var(--ink); }
.rv-pub-lead { margin: 0; font-size: var(--text-sm); line-height: 1.35; }
.rv-pub-lead b { color: var(--warn); }
/* Published quotes can be whole paragraphs: this part scrolls when it is too long, so the tick, the buttons, the fact and the text keep their room. */
.rv-pub-hits { display: grid; gap: 4px; max-height: 22dvh; overflow-y: auto; overscroll-behavior: contain; }
.rv-pub-hits:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.rv-pub-hit { display: grid; gap: 1px; padding-left: 8px; border-left: 2px solid var(--warn); line-height: 1.35; overflow-wrap: anywhere; }
.rv-pub-more { justify-self: start; font-weight: 600; }
.rv-pub-ack { display: flex; align-items: flex-start; gap: 8px; margin-top: 2px; cursor: pointer; font-weight: 500; line-height: 1.35; }
.rv-pub-ack input { width: auto; min-width: 16px; min-height: 16px; margin: 2px 0 0; flex: none; accent-color: var(--action); }
.rv-pub-ack input:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.rv-pub-hint { margin: 0; color: var(--warn); font-weight: 600; line-height: 1.35; }
.rv-fin { display: grid; gap: 2px; padding: 6px 10px; border-left: 2px solid var(--line-strong); background: var(--surface); border-radius: var(--r-sm); }
.rv-fin-line { margin: 0; line-height: 1.35; overflow-wrap: anywhere; }
.rv-fin-toggle { margin-left: 6px; font-weight: 600; }
.linklike { background: none; border: 0; padding: 0; color: var(--ink); cursor: pointer; font: inherit; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
@media (max-width: 639px) {
  .rv-pub { padding: 6px 10px; gap: 6px; }
  .rv-pub-lead { font-size: var(--text-xs); }
  .rv-pub-hit, .rv-pub-ack, .rv-pub-more, .rv-pub-hint, .rv-fin { font-size: var(--text-xs); }
}
</style>
