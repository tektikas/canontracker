<script setup lang="ts">
// Edit & accept: the candidate's statement, triple and story time, typed in the story calendar of its timeline. Save & accept
// and Cancel sit in the decide bar (form="rv-edit"); Enter in the statement saves, Esc cancels. On narrow screens Time and note
// fold behind a toggle so the form stays compact.
const q = useReview()
const emit = defineEmits<{ submit: [], cancel: [] }>()
const first = ref<HTMLTextAreaElement>()
const moreFields = ref(false)
const optionalOpen = computed(() => moreFields.value || !!q.timeError(q.form.time_from) || !!q.timeError(q.form.time_to))
const timeSummary = computed(() => [q.form.time_from.trim(), q.form.time_to.trim() && `until ${q.form.time_to.trim()}`, q.form.approximate && 'roughly', q.form.rationale.trim() && 'note'].filter(Boolean).join(' · '))
const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229
function formKey(e: KeyboardEvent) {
  if (composing(e)) return
  if (pressed(e, 'review.cancel')) emit('cancel')
  else if (pressed(e, 'form.send') || (pressed(e, 'review.submit') && e.target instanceof HTMLTextAreaElement)) emit('submit')
  else return
  e.preventDefault()
}
// The statement box grows with its text, so it never scrolls inside the head.
const fit = (el?: Element | null) => {
  if (!(el instanceof HTMLTextAreaElement)) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
}
onMounted(() => { fit(first.value); first.value?.focus({ preventScroll: true }) })
</script>

<template>
  <form id="rv-edit" class="rv-edit" @submit.prevent="emit('submit')" @keydown="formKey">
    <UiField label="Statement">
      <textarea ref="first" v-model="q.form.statement" rows="2" required @input="fit($event.target as HTMLElement)" />
    </UiField>
    <div class="rv-triple">
      <UiField label="Subject"><input v-model="q.form.subject" type="text" required></UiField>
      <UiField label="Predicate"><input v-model="q.form.predicate" type="text" required></UiField>
      <UiField :label="isDetailPredicate(q.form.predicate) ? 'Answer' : 'Object'"><input v-model="q.form.object" type="text"></UiField>
    </div>
    <div class="rv-optional" :class="{ open: optionalOpen }">
      <button type="button" class="rv-more-toggle" :aria-expanded="optionalOpen" @click="moreFields = !optionalOpen">
        <UiIcon name="down" :size="15" class="chev" /> Time and note<span v-if="timeSummary" class="faint"> · {{ timeSummary }}</span>
      </button>
      <div class="rv-optional-body">
        <div class="rv-triple rv-time">
          <UiField label="From" :error="q.timeError(q.form.time_from)"><input v-model="q.form.time_from" type="text" :placeholder="`e.g. ${q.calendar.example()}`" autocomplete="off"></UiField>
          <UiField label="Until" :error="q.timeError(q.form.time_to)"><input v-model="q.form.time_to" type="text" placeholder="Optional" autocomplete="off"></UiField>
          <label class="rv-check"><input v-model="q.form.approximate" type="checkbox"> Roughly</label>
        </div>
        <UiField label="Note" hint="Optional. Saved to the audit log.">
          <input v-model="q.form.rationale" type="text" placeholder="e.g. Fixed the time to match the scene">
        </UiField>
      </div>
    </div>
  </form>
</template>

<style scoped>
.rv-edit { display: grid; gap: var(--s-2); }
.rv-edit textarea { overflow: hidden; resize: none; font-family: var(--font-story); font-size: 1.0625rem; line-height: 1.45; }
.rv-triple { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s-2); }
.rv-check { display: flex; align-items: center; gap: 6px; align-self: end; min-height: 36px; font-weight: 400; }
.rv-check input { width: auto; accent-color: var(--action); }
.rv-optional { display: contents; }
.rv-optional-body { display: grid; gap: var(--s-2); }
.rv-more-toggle { display: none; }
@media (max-width: 720px) {
  .rv-triple { grid-template-columns: 1fr; }
  .rv-time { grid-template-columns: 1fr 1fr; }
  .rv-time .rv-check { grid-column: 1 / -1; min-height: 28px; }
  .rv-optional { display: grid; gap: var(--s-2); }
  .rv-more-toggle { display: inline-flex; align-items: center; gap: 4px; justify-self: start; padding: 4px 0; border: 0; background: none; color: var(--ink); font: 600 var(--text-sm) var(--font-ui); cursor: pointer; }
  .rv-more-toggle .chev { transition: transform var(--dur-1) var(--ease); }
  .rv-optional.open .rv-more-toggle .chev { transform: rotate(180deg); }
  .rv-optional:not(.open) .rv-optional-body { display: none; }
}
</style>
