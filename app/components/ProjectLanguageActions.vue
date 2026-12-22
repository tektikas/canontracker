<script setup lang="ts">
// The open project's text in its language: re-phrase pending candidates (the AI rewrites their wording; they stay pending),
// and translate approved canon (the AI proposes wording, the person confirms it here; nothing changes before that).
// Acts on the open project (the API reads it from the session) and names the project this page shows (expect_project), so a
// switch in another tab is refused (409 PROJECT_CHANGED), never applied to the other project. Editors and up; the server checks
// too, and refuses agents.
const props = defineProps<{ editor: boolean, projectId: string }>()
const emit = defineEmits<{ changed: [] }>()
const { data: state, refresh } = await useFetch('/api/language', { key: 'project-language' })
defineExpose({ refresh })

const busy = ref<'' | 'rephrase' | 'propose' | 'confirm'>('')
const error = ref('')
const done = ref('')
const name = computed(() => state.value?.name ?? 'English')

async function rephrase() {
  const n = state.value!.pending.to_check
  if (!(await askConfirm({ title: `Re-phrase candidates in ${name.value}?`, body: `The AI rewrites the wording of up to ${Math.min(n, state.value!.max_per_run)} candidates waiting for review. Names, quotes, times and sources stay as they are, and nothing becomes canon: you still decide each one. This is an AI run on your plan.`, confirm: 'Re-phrase' }))) return
  busy.value = 'rephrase'
  error.value = done.value = ''
  try {
    const r = await $fetch('/api/language/rephrase', { method: 'POST', body: { expect_project: props.projectId } })
    done.value = `Re-phrased ${counted(r.rephrased, 'candidate')} in ${r.language}.${r.unchanged ? ` ${counted(r.unchanged, 'candidate')} already read right.` : ''}${r.dropped ? ` ${r.dropped} left as they were (the AI changed a name).` : ''}${r.left ? ` ${r.left} more next time.` : ''}`
    await refresh()
    emit('changed')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = ''
  }
}

type Proposal = { id: string, subject: string, from: string, to: string, at: number, token: string }
const proposals = ref<Proposal[] | null>(null)
const picked = ref(new Set<string>())
const proposalNote = ref('')
async function propose() {
  busy.value = 'propose'
  error.value = done.value = proposalNote.value = ''
  try {
    const r = await $fetch('/api/language/canon', { method: 'POST', body: { expect_project: props.projectId } })
    proposals.value = r.proposals
    picked.value = new Set(r.proposals.map(p => p.id))
    proposalNote.value = [r.unchanged ? `${counted(r.unchanged, 'fact')} already read right.` : '', r.dropped ? `${r.dropped} not proposed (the AI changed a name).` : '', r.left ? `${r.left} more next time.` : ''].filter(Boolean).join(' ')
    if (!r.proposals.length) done.value = `No new wording to confirm. ${proposalNote.value}`.trim()
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = ''
  }
}
function toggle(id: string) {
  const next = new Set(picked.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  picked.value = next
}
async function confirmAll() {
  const items = (proposals.value ?? []).filter(p => picked.value.has(p.id))
  if (!items.length) return
  busy.value = 'confirm'
  error.value = ''
  try {
    const r = await $fetch<{ applied: { id: string, new_fact_id: string | null, translated?: boolean }[], skipped: { id: string, why: string }[] }>('/api/language/canon/confirm', { method: 'POST', body: { items, expect_project: props.projectId } })
    const keptPub = r.applied.filter(a => a.translated).length
    const updated = r.applied.length - keptPub
    done.value = [
      updated ? `Updated the wording of ${counted(updated, 'canon fact')}.` : '',
      keptPub ? `Stored ${counted(keptPub, 'translation')} beside published canon (original kept).` : '',
      r.skipped.length ? `${r.skipped.length} skipped: changed since, or the proposal expired.` : '',
    ].filter(Boolean).join(' ')
    proposals.value = null
    await refresh()
    emit('changed')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div v-if="state" class="lang-actions">
    <p v-if="!state.live" class="small faint">Re-phrasing and translating run on the live AI model, which this workspace doesn’t use.</p>
    <div class="action">
      <div>
        <b>Candidates waiting for review</b>
        <span class="small faint">
          <template v-if="!state.detectable && state.pending.total">{{ counted(state.pending.total, 'candidate') }}. CanonTracker can’t tell {{ name }} apart itself; the AI checks each and leaves the right ones as they are.</template>
          <template v-else-if="state.pending.other">{{ state.pending.other }} of {{ counted(state.pending.total, 'candidate') }} {{ state.pending.other === 1 ? 'isn’t' : 'aren’t' }} in {{ name }}.</template>
          <template v-else-if="state.pending.total">All {{ state.pending.total }} read as {{ name }}<template v-if="state.pending.unsure">, or are too short to tell</template>.</template>
          <template v-else>None waiting.</template>
        </span>
        <span v-if="props.editor" class="small faint">Only the candidate wording changes; names and quotes stay.</span>
      </div>
      <UiButton v-if="props.editor" size="sm" :disabled="!state.live || !state.pending.to_check" :loading="busy === 'rephrase'" data-test="rephrase" @click="rephrase">Re-phrase in {{ name }}</UiButton>
    </div>
    <div class="action">
      <div>
        <b>Approved canon</b>
        <span class="small faint">
          <template v-if="!state.detectable && state.canon.total">{{ counted(state.canon.total, 'fact') }}. CanonTracker can’t tell {{ name }} apart itself; the AI proposes wording for each, and you confirm it before it changes.</template>
          <template v-else-if="state.canon.other">{{ state.canon.other }} of {{ counted(state.canon.total, 'fact') }} {{ state.canon.other === 1 ? 'isn’t' : 'aren’t' }} in {{ name }}. You confirm new wording before it changes.</template>
          <template v-else-if="state.canon.total">All {{ state.canon.total }} read as {{ name }}<template v-if="state.canon.unsure">, or are too short to tell</template>.</template>
          <template v-else>No canon yet.</template>
        </span>
      </div>
      <UiButton v-if="props.editor && !proposals" size="sm" :disabled="!state.live || !state.canon.to_check" :loading="busy === 'propose'" data-test="propose-canon" @click="propose">Translate canon…</UiButton>
    </div>

    <section v-if="proposals?.length" class="proposals" aria-label="Proposed canon wording">
      <p class="small">The AI proposes this wording in {{ name }}. Only the wording changes: names, quotes, times and sources stay as they are. Untick any you want to keep as it is.</p>
      <ul>
        <li v-for="p in proposals" :key="p.id">
          <label>
            <input type="checkbox" :checked="picked.has(p.id)" :aria-label="`Use new wording for: ${p.from}`" @change="toggle(p.id)">
            <span class="pair" aria-hidden="true">
              <span class="line"><span class="tag">Now:</span><span>{{ p.from }}</span></span>
              <span class="line"><span class="tag">New:</span><span>{{ p.to }}</span></span>
            </span>
          </label>
        </li>
      </ul>
      <p v-if="proposalNote" class="small faint">{{ proposalNote }}</p>
      <div class="row">
        <UiButton variant="primary" :disabled="!picked.size" :loading="busy === 'confirm'" data-test="confirm-canon" @click="confirmAll">Use the new wording for {{ counted(picked.size, 'fact') }}</UiButton>
        <UiButton :disabled="busy === 'confirm'" @click="proposals = null">Cancel</UiButton>
      </div>
    </section>

    <p v-if="done" class="small good-text" role="status"><UiIcon name="check" :size="14" /> {{ done }}</p>
    <p v-if="error" class="field-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.lang-actions { display: grid; gap: var(--s-3); }
.lang-actions p { margin: 0; }
.action { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: center; justify-content: space-between; }
.action > div { display: grid; gap: 2px; min-width: 0; font-size: var(--text-sm); }
.proposals { display: grid; gap: var(--s-3); padding: var(--s-3); border: 1px solid var(--line); border-radius: var(--radius, 8px); }
.proposals ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-2, 8px); max-height: 420px; overflow: auto; }
.proposals label { display: flex; gap: var(--s-2, 8px); align-items: flex-start; font-size: var(--text-sm); cursor: pointer; }
.proposals input { margin-top: 3px; flex: none; }
.pair { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
/* Now / New: the same ink for both (no strikethrough, no faded text); the label column keeps wrapped wording aligned. */
.line { display: grid; grid-template-columns: 3.2em 1fr; gap: var(--s-1, 4px); color: var(--ink); }
.tag { font-weight: 600; color: var(--ink); }
.good-text { display: inline-flex; align-items: center; gap: 4px; color: var(--good); font-weight: 500; }
</style>
