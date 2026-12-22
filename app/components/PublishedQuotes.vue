<script setup lang="ts">
// A published document's page: accepted facts changed before publishing, which this text has no quote for yet, so they are not
// protected (which ones: `unquoted`, server/utils/published.ts unquotedFacts). An editor pastes the sentence that states the
// fact, or says the text doesn't; viewers only read the list.
const props = defineProps<{ doc: { id: string, title: string, filename: string, unquoted: string[], facts: Record<string, any>[] }, editor: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const facts = computed(() => props.doc.unquoted.map(id => props.doc.facts.find(f => f.id === id)).filter(f => !!f))
const earlier = (f: Record<string, any>) => f.evidence.filter((ev: any) => ev.document_key === props.doc.filename && ev.support === 'prior_source')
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
</script>

<template>
  <p v-if="done" ref="status" class="notice ok pq-gap" role="status" tabindex="-1" data-test="unquoted-done"><UiIcon name="check" :size="16" /><span>{{ done }}</span></p>
  <details v-if="facts.length" class="panel pq-gap" data-test="unquoted">
    <summary class="expand">
      <span>{{ counted(facts.length, 'fact') }} changed before publishing {{ facts.length === 1 ? 'has' : 'have' }} no quote from this text yet, so {{ facts.length === 1 ? 'it is' : 'they are' }} not protected.</span>
    </summary>
    <p class="small muted">{{ editor ? 'For each fact, paste the sentence from this text that says it. The fact is then protected like the rest of your published canon.' : 'An editor can add the sentence from this text that says each fact. It is then protected like the rest of your published canon.' }}</p>
    <ul>
      <li v-for="f in facts" :key="f.id" data-test="unquoted-fact">
        <p class="statement">{{ f.statement }}</p>
        <div class="pq-earlier">
          <span class="small faint">Earlier wording</span>
          <SourceRef v-for="ev in earlier(f)" :key="ev.id" :ev="ev" clamp />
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
</template>

<style scoped>
.pq-gap { margin-bottom: var(--s-4); }
summary { display: flex; align-items: center; gap: 10px; min-height: 28px; cursor: pointer; font-weight: 600; font-size: var(--text-sm); color: var(--warn); }
summary + p { margin: var(--s-2) 0 0; }
ul { list-style: none; margin: 0; padding: 0; }
li { display: grid; gap: var(--s-3); padding: var(--s-4) 0; border-top: 1px solid var(--line); }
li:first-child { margin-top: var(--s-3); }
li:last-child { padding-bottom: 0; }
li .statement { margin: 0; }
.pq-earlier, form { display: grid; gap: 6px; min-width: 0; }
form { gap: var(--s-2); }
</style>
