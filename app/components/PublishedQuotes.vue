<script setup lang="ts">
// A published document's page: accepted facts changed before publishing (or active "from here on" facts starting with this
// document) which this text has no quote for yet, so they are not protected (server/utils/published.ts unquotedFacts /
// absentUnquotedFacts). An editor pastes the sentence that states the fact, says the text doesn't, or takes that back with
// "Ask again"; viewers read both lists without write controls.
const props = defineProps<{
  doc: {
    id: string
    title: string
    filename: string
    unquoted: string[]
    unquoted_absent?: string[]
    facts: Record<string, any>[]
    unquoted_extra?: Record<string, any>[]
  }
  editor: boolean
}>()
const emit = defineEmits<{ changed: [] }>()
const allFacts = computed(() => [...props.doc.facts, ...(props.doc.unquoted_extra ?? [])])
const facts = computed(() => props.doc.unquoted.map(id => allFacts.value.find(f => f.id === id)).filter(f => !!f))
const absentFacts = computed(() => (props.doc.unquoted_absent ?? []).map(id => allFacts.value.find(f => f.id === id)).filter(f => !!f))
const earlier = (f: Record<string, any>) => f.evidence.filter((ev: any) => ev.document_key === props.doc.filename && ev.support === 'prior_source')
const summaryLead = computed(() => {
  const n = facts.value.length
  const withEarlier = facts.value.filter(f => earlier(f).length > 0).length
  if (withEarlier === n) return `${counted(n, 'fact')} changed before publishing ${n === 1 ? 'has' : 'have'}`
  if (withEarlier === 0) return `${counted(n, 'fact')} starting from this document ${n === 1 ? 'has' : 'have'}`
  return `${counted(n, 'fact')} ${n === 1 ? 'has' : 'have'}`
})
const quotes = ref<Record<string, string>>({})
const errors = ref<Record<string, string>>({})
const busy = ref('')
const done = ref('')
const status = ref<HTMLElement>()

async function answer(f: Record<string, any>, absent: boolean) {
  if (busy.value) return
  busy.value = f.id
  errors.value = {}
  done.value = ''
  try {
    await $fetch(`/api/documents/${props.doc.id}/published-quote`, { method: 'POST', body: absent ? { fact_id: f.id, absent } : { fact_id: f.id, quote: quotes.value[f.id] ?? '' } })
    done.value = absent ? `Left as it is: “${f.statement}” You’ll be asked again when this document has a new version.` : `Quote saved. This fact is protected now: “${f.statement}”`
    emit('changed')
    await nextTick()
    status.value?.focus({ preventScroll: true }) // the answered fact and its buttons leave the list
  } catch (e) {
    errors.value = { [f.id]: errorMessage(e) }
  } finally {
    busy.value = ''
  }
}

async function askAgain(f: Record<string, any>) {
  if (busy.value) return
  busy.value = f.id
  errors.value = {}
  done.value = ''
  try {
    await $fetch(`/api/documents/${props.doc.id}/published-quote`, { method: 'POST', body: { fact_id: f.id, ask_again: true } })
    done.value = `Back on the list: “${f.statement}”`
    emit('changed')
    await nextTick()
    status.value?.focus({ preventScroll: true })
  } catch (e) {
    errors.value = { [f.id]: errorMessage(e) }
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <p v-if="done" ref="status" class="notice ok pq-gap" role="status" tabindex="-1" data-test="unquoted-done"><UiIcon name="check" :size="16" /><span>{{ done }}</span></p>
  <details v-if="facts.length" class="panel pq-gap" data-test="unquoted">
    <summary class="expand">
      <span>{{ summaryLead }} no quote from this text yet, so {{ facts.length === 1 ? 'it is' : 'they are' }} not protected.</span>
    </summary>
    <p class="small muted">{{ editor ? 'For each fact, paste the sentence from this text that says it. The fact is then protected like the rest of your published canon.' : 'An editor can add the sentence from this text that says each fact. It is then protected like the rest of your published canon.' }}</p>
    <ul>
      <li v-for="f in facts" :key="f.id" data-test="unquoted-fact">
        <p class="statement">{{ f.statement }}</p>
        <div v-if="earlier(f).length" class="pq-earlier">
          <span class="small faint">Earlier wording</span>
          <SourceRef v-for="ev in earlier(f)" :key="ev.id" :ev="ev" clamp />
        </div>
        <div v-else-if="f.override_of" class="pq-earlier">
          <span class="small faint">Starts from this document</span>
          <p class="small muted pq-override">Published earlier: {{ f.override_of.published_statement }}</p>
        </div>
        <form v-if="editor" @submit.prevent="answer(f, false)">
          <UiField label="Sentence from the published text" hint="Copy it word for word from one paragraph." :error="errors[f.id]">
            <textarea v-model="quotes[f.id]" rows="2" data-test="unquoted-quote" />
          </UiField>
          <div class="row">
            <UiButton type="submit" size="sm" variant="primary" :loading="busy === f.id" :disabled="!!busy || !quotes[f.id]?.trim()" :aria-label="`Save quote for: ${f.statement}`" data-test="unquoted-save">Save quote</UiButton>
            <UiButton size="sm" variant="ghost" :disabled="!!busy" :aria-label="`The text doesn’t say this: ${f.statement}`" data-test="unquoted-absent" @click="answer(f, true)">The text doesn’t say this</UiButton>
          </div>
        </form>
      </li>
    </ul>
  </details>
  <details v-if="absentFacts.length" class="pq-absent pq-gap" data-test="unquoted-absent-list">
    <summary class="small muted expand">{{ counted(absentFacts.length, 'fact') }} marked “The text doesn’t say this”</summary>
    <ul>
      <li v-for="f in absentFacts" :key="f.id" class="pq-absent-row" data-test="absent-fact">
        <span class="statement">{{ f.statement }}</span>
        <UiButton v-if="editor" size="sm" variant="ghost" :loading="busy === f.id" :disabled="!!busy" :aria-label="`Ask again about: ${f.statement}`" data-test="unquoted-ask-again" @click="askAgain(f)">Ask again</UiButton>
        <p v-if="errors[f.id]" class="field-error" role="alert">{{ errors[f.id] }}</p>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.pq-gap { margin-bottom: var(--s-4); }
.panel > summary { display: flex; align-items: center; gap: 10px; min-height: 28px; cursor: pointer; font-weight: 600; font-size: var(--text-sm); color: var(--warn); }
.panel > summary + p { margin: var(--s-2) 0 0; }
ul { list-style: none; margin: 0; padding: 0; }
.panel li { display: grid; gap: var(--s-3); padding: var(--s-4) 0; border-top: 1px solid var(--line); }
.panel li:first-child { margin-top: var(--s-3); }
.panel li:last-child { padding-bottom: 0; }
li .statement { margin: 0; overflow-wrap: anywhere; }
.pq-earlier, form { display: grid; gap: 6px; min-width: 0; }
.pq-override { margin: 0; overflow-wrap: anywhere; }
form { gap: var(--s-2); }
.pq-absent > summary { display: flex; align-items: center; gap: 8px; min-height: 28px; cursor: pointer; }
.pq-absent ul { margin-top: var(--s-2); padding-left: var(--s-4); border-left: 2px solid var(--line); display: grid; gap: var(--s-2); }
.pq-absent-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-2) var(--s-3); }
.pq-absent-row .statement { flex: 1 1 220px; font-size: var(--text-sm); color: var(--muted); }
.pq-absent-row .field-error { flex-basis: 100%; margin: 0; }
@media (max-width: 720px) {
  .panel > summary, .pq-absent > summary { min-height: 44px; }
  .panel :deep(.btn), .pq-absent :deep(.btn) { min-height: 44px; }
}
</style>
