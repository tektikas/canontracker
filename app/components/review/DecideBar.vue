<script setup lang="ts">
// The decide bar: workbench footer from 640px wide (never moves), and fixed bottom bar on phones replacing the bottom nav.
// Includes: Accept's meaning as one uncut container-queried line ("Accept = the text says this … More"), inline non-overlapping
// decision confirmation (never floats over the source text or list), Reject's 6 quick-pick reasons, Edit's Save/Cancel,
// Rejected's Reopen, Viewer read-only line, and extensible slots for future published-book controls.
import { REJECT_REASONS } from '~/composables/reviewQueue'

const q = useReview()
const emit = defineEmits<{ accept: [], edit: [], reject: [], confirmReject: [reason?: string], cancel: [], skip: [], reopen: [id: string], merge: [], mergeAccept: [] }>()
const f = computed(() => q.current.value)
const decidedNow = computed(() => !!q.currentRow.value?.decision)
const standing = computed(() => (f.value ? q.sourceType(f.value) : ''))
const reasonInput = ref<HTMLInputElement>()
const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229
function reasonKey(e: KeyboardEvent) {
  if (composing(e)) return
  if (pressed(e, 'review.cancel')) { e.preventDefault(); emit('cancel') }
}
watch(() => q.mode.value, async (m) => {
  if (m !== 'reject') return
  await nextTick()
  document.querySelector<HTMLElement>('.rv-reasons button')?.focus({ preventScroll: true })
})
const confirmText = computed(() => {
  const l = q.last.value
  if (!l) return ''
  if (l.decision === 'bulk' || l.decision === 'added' || l.decision === 'undone') return l.statement
  if (l.decision === 'merged') return l.n ? `Merged #${l.n} into #${l.mergedIntoN ?? '?'}` : `Merged: ${l.statement}`
  const what = l.decision === 'accepted' ? 'Accepted' : 'Rejected'
  return l.n ? `${what} #${l.n}` : `${what}: ${l.statement}`
})
defineExpose({ reasonInput })
</script>

<template>
  <div class="rv-decide decide-bar" data-pane="decide">
    <!-- Opaque docked confirmation on phones (and inline inside the action row on >= 640px): never floats over source or list. -->
    <div v-if="q.confirmShown.value && confirmText" class="rv-confirm-phone" data-test="review-confirm-phone" role="status" aria-live="polite">
      <span class="rv-confirm-text">{{ confirmText }}</span>
      <NuxtLink v-if="q.last.value?.decision === 'accepted' && q.last.value.id" :to="`/canon#fact-${q.last.value.id}`" class="rv-confirm-act">In canon</NuxtLink>
      <button v-else-if="q.last.value?.undo" type="button" class="rv-confirm-act" :disabled="!!q.reopening.value" @click="q.undo()">Undo</button>
    </div>

    <!-- Extensible area above the decision buttons (e.g. published-book lock notice). -->
    <slot name="before-actions" />

    <template v-if="q.currentRejected.value">
      <div class="rv-decide-row">
        <UiButton v-if="q.editor.value" icon="refresh" :loading="q.reopening.value === q.currentRejected.value.id" @click="emit('reopen', q.currentRejected.value.id)">Reopen</UiButton>
        <p v-else class="rv-viewonly small muted"><UiIcon name="lock" :size="14" /> View only.</p>
        <span v-if="q.reopenError.value" class="small bad" role="alert">{{ q.reopenError.value }}</span>
      </div>
    </template>

    <p v-else-if="!q.editor.value" class="rv-viewonly small muted"><UiIcon name="lock" :size="14" /> View only. An editor, admin or owner decides on candidates.</p>

    <template v-else-if="f && q.mode.value === 'edit'">
      <div v-if="q.pendingMerge.value" class="rv-decide-row" data-tour="decide">
        <UiButton type="button" :loading="q.busy.value" :disabled="q.busy.value" data-test="edit-merge-submit" @click="emit('merge')">Merge</UiButton>
        <UiButton type="submit" form="rv-edit" variant="primary" icon="check" :loading="q.busy.value" :disabled="q.busy.value || q.needsPublishedAck.value" class="rv-main" data-test="edit-merge-accept">Merge and accept <kbd>{{ keyLabel('review.submit') }}</kbd></UiButton>
        <UiButton @click="emit('cancel')">Cancel <kbd>{{ keyLabel('review.cancel') }}</kbd></UiButton>
      </div>
      <div v-else class="rv-decide-row" data-tour="decide">
        <UiButton type="submit" form="rv-edit" variant="primary" icon="check" :loading="q.busy.value" :disabled="q.busy.value || q.needsPublishedAck.value" class="rv-main">Save &amp; accept <kbd>{{ keyLabel('review.submit') }}</kbd></UiButton>
        <UiButton @click="emit('cancel')">Cancel <kbd>{{ keyLabel('review.cancel') }}</kbd></UiButton>
      </div>
    </template>

    <template v-else-if="f && q.mode.value === 'reject'">
      <form class="rv-reject" data-tour="decide" @submit.prevent="emit('confirmReject')" @keydown="reasonKey">
        <p class="rv-reject-title">Why reject it? <span class="faint">Saved to the audit log; the candidate is kept but never becomes canon.</span></p>
        <div class="rv-reasons" role="group" aria-label="Reasons">
          <button v-for="(r, i) in REJECT_REASONS" :key="r" type="button" class="rv-reason" @click="emit('confirmReject', r)"><kbd>{{ i + 1 }}</kbd>{{ r }}</button>
        </div>
        <div class="rv-decide-row">
          <input ref="reasonInput" v-model="q.form.rationale" type="text" list="reject-reasons" class="rv-reason-input" aria-label="Another reason" placeholder="Or type another reason">
          <datalist id="reject-reasons">
            <option v-for="r in REJECT_REASONS" :key="r" :value="r" />
          </datalist>
          <UiButton type="submit" variant="danger" :loading="q.busy.value" :disabled="!q.form.rationale.trim()">Confirm reject <kbd>{{ keyLabel('review.submit') }}</kbd></UiButton>
          <UiButton @click="emit('cancel')">Cancel <kbd>{{ keyLabel('review.cancel') }}</kbd></UiButton>
        </div>
      </form>
    </template>

    <div v-else-if="f && decidedNow" class="rv-decide-row">
      <UiButton variant="primary" :disabled="!q.waiting.value.length" @click="emit('skip')">Next candidate <kbd>{{ keyLabel('review.next') }}</kbd></UiButton>
      <span v-if="q.confirmShown.value && confirmText" class="rv-confirm-desk" data-test="review-confirm" role="status" aria-live="polite">
        <span class="rv-confirm-text">{{ confirmText }}</span>
        <NuxtLink v-if="q.last.value?.decision === 'accepted' && q.last.value.id" :to="`/canon#fact-${q.last.value.id}`" class="rv-confirm-act">In canon</NuxtLink>
        <button v-else-if="q.last.value?.undo" type="button" class="rv-confirm-act" :disabled="!!q.reopening.value" @click="q.undo()">Undo</button>
      </span>
    </div>

    <div v-else-if="f" class="rv-idle-wrap" data-tour="decide">
      <p class="small muted accept-means" data-test="accept-means">Accept = the text says this<span class="am-full">. How binding it is comes from its source<template v-if="standing">: <b>{{ standing }}</b></template>.{{ ' ' }}</span><span v-if="standing" class="am-mid"> · Source: <b>{{ standing }}</b></span><span class="am-dot"> · </span><NuxtLink to="/help/review">More</NuxtLink></p>
      <div class="rv-decide-row rv-idle">
        <UiButton variant="primary" icon="check" class="rv-accept" :disabled="!q.verified(f) || q.busy.value || q.needsPublishedAck.value" :loading="q.busy.value" @click="emit('accept')">Accept <kbd>{{ keyLabel('review.accept') }}</kbd></UiButton>
        <UiButton class="rv-editbtn" :disabled="q.busy.value || !q.verified(f)" @click="emit('edit')"><span class="long">Edit &amp; accept</span><span class="short">Edit</span> <kbd>{{ keyLabel('review.edit') }}</kbd></UiButton>
        <UiButton variant="danger" class="rv-rejectbtn" :disabled="q.busy.value" @click="emit('reject')">Reject… <kbd>{{ keyLabel('review.reject') }}</kbd></UiButton>
        <slot name="extra-actions" />
        <button type="button" class="rv-skip" @click="emit('skip')">Skip</button>
        <span v-if="q.confirmShown.value && confirmText" class="rv-confirm-desk" data-test="review-confirm" role="status" aria-live="polite">
          <span class="rv-confirm-text">{{ confirmText }}</span>
          <NuxtLink v-if="q.last.value?.decision === 'accepted' && q.last.value.id" :to="`/canon#fact-${q.last.value.id}`" class="rv-confirm-act">In canon</NuxtLink>
          <button v-else-if="q.last.value?.undo" type="button" class="rv-confirm-act" :disabled="!!q.reopening.value" @click="q.undo()">Undo</button>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rv-decide {
  flex: none; display: grid; gap: 6px; padding: var(--s-2) var(--s-5) var(--s-3);
  border-top: 1px solid var(--line); background: var(--raised);
  container-type: inline-size;
}
.rv-idle-wrap { display: grid; gap: 6px; min-width: 0; }
/* Accept's meaning: one uncut line whose wording adapts to the decide bar's own width (c192f). */
.accept-means { margin: 0; font-size: var(--text-xs); line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.accept-means b { color: var(--ink); font-weight: 600; }
.accept-means a { color: var(--ink); text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 2px; }
.am-full, .am-mid { display: none; }
@container (min-width: 420px) { .am-mid { display: inline; } }
@container (min-width: 720px) { .am-full { display: inline; } .am-mid, .am-dot { display: none; } }

.rv-decide-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); min-width: 0; }
.rv-decide-row p { margin: 0; }
.rv-viewonly { display: flex; align-items: center; gap: 6px; margin: 0; min-height: 40px; }
.rv-skip { display: none; }
.short { display: none; }

/* Inline confirmation on >= 640px: sits in the decide bar's empty right space, never over the source text or queue. */
.rv-confirm-desk { display: inline-flex; align-items: center; gap: var(--s-2); margin-left: auto; max-width: 260px; font-size: var(--text-xs); color: var(--muted); }
.rv-confirm-phone { display: none; }
.rv-confirm-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.rv-confirm-act { flex: none; padding: 0; border: 0; background: none; color: var(--ink); font: 600 var(--text-xs) var(--font-ui); cursor: pointer; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; }
.rv-confirm-act:disabled { color: var(--faint); cursor: default; }

.rv-reject { display: grid; gap: var(--s-2); }
.rv-reject-title { margin: 0; font-weight: 600; font-size: var(--text-sm); }
.rv-reject-title .faint { font-weight: 400; }
.rv-reasons { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px; }
.rv-reason { display: flex; align-items: center; gap: var(--s-2); min-height: 36px; padding: 4px var(--s-3); border: 1px solid var(--line-strong); border-radius: var(--r-md); background: var(--raised); color: var(--ink); font: 500 var(--text-sm) var(--font-ui); text-align: left; cursor: pointer; }
.rv-reason:hover, .rv-reason:focus-visible { border-color: var(--bad); background: var(--bad-soft); }
.rv-reason-input { flex: 1 1 200px; min-width: 0; }
@media (hover: none), (max-width: 900px) { .rv-decide :deep(kbd), .rv-reason kbd { display: none; } }

/* Phones: fixed to the bottom of Suggestion view in place of the bottom nav. Reject left, Accept right. */
@media (max-width: 639px) {
  .rv-decide {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 26;
    padding: 6px var(--s-3) calc(var(--s-2) + env(safe-area-inset-bottom, 0px));
    border-top: 1px solid var(--line-strong);
    box-shadow: 0 -8px 18px -8px var(--shadow-pinned);
  }
  .rv-confirm-desk { display: none; }
  .rv-confirm-phone {
    display: flex; align-items: center; justify-content: space-between; gap: var(--s-2);
    margin: -6px calc(-1 * var(--s-3)) 2px; padding: 6px var(--s-3);
    border-bottom: 1px solid var(--line); background: var(--surface); font-size: var(--text-xs); color: var(--ink);
  }
  .rv-idle { flex-wrap: nowrap; gap: 6px; }
  .rv-idle :deep(.btn) { min-height: 46px; justify-content: center; padding-inline: 10px; white-space: nowrap; }
  .rv-rejectbtn { order: 1; }
  .rv-editbtn { order: 2; }
  .rv-skip { display: block; order: 3; min-height: 46px; padding: 0 6px; border: 0; background: none; color: var(--muted); font: 600 var(--text-sm) var(--font-ui); cursor: pointer; }
  .rv-accept { order: 4; flex: 1 1 auto; }
  .long { display: none; }
  .short { display: inline; }
  .rv-reasons { grid-template-columns: 1fr; gap: 4px; }
  .rv-reason { min-height: 44px; }
  .rv-decide-row :deep(.btn) { min-height: 44px; }
}
</style>
