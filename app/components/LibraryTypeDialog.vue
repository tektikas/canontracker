<script setup lang="ts">
// Change type (card c190): the one place a person changes a document's library type and, for Works, its state
// (POST /api/library/type, human-only, editor+). Opened from the Library (row menu, bulk bar) and the document page header:
// `open(docs)`. The picker starts on the documents' shared type and state, and every pick asks the route for a
// PREVIEW (`preview: true`: changing, unchanged, resuming, closing, keeping, canon_citing, reading, not_read) which the dialog words as
// plain sentences before anything changes. Confirm sends the same body and hands the route's answer to the parent (`changed`),
// which owns the toasts, the extraction tracking and the refresh.
interface Doc { id: string, title: string, kind: string, origin: string, type: LibraryType, work_state: WorkState | null }
const emit = defineEmits<{ changed: [r: TypeChange] }>()

const shown = ref(false)
const docs = ref<Doc[]>([])
const type = ref<LibraryType>('works')
const state = ref<WorkState>('draft')
const kind = ref<WorldKindChoice>(null)
const { label } = useDocumentTypes()
const worldLabel = (d: Doc) => (d.type === 'world' && isWorldKind(d.kind) ? d.kind : null)
const mixedLabels = computed(() => new Set(docs.value.map(worldLabel)).size > 1)
const recording = computed(() => docs.value.every(d => d.kind === 'recording' || d.origin === 'recording'))
const preview = ref<TypePreview | null>(null)
const unpublishReason = ref('')
const error = ref('')
const loading = ref(false)
const saving = ref(false)
let seq = 0

const unpublishing = computed(() => (preview.value?.unpublishing ?? 0) > 0)
const body = () => ({ document_ids: docs.value.map(d => d.id), ...typeFields({ type: type.value, state: state.value, kind: kind.value }) })

async function ask() {
  const mine = ++seq
  loading.value = true
  error.value = ''
  try {
    const p = await $fetch<TypePreview>('/api/library/type', { method: 'POST', body: { ...body(), preview: true } })
    if (mine === seq) preview.value = p
  } catch (e) {
    if (mine === seq) { preview.value = null; error.value = errorMessage(e) }
  } finally {
    if (mine === seq) loading.value = false
  }
}

function open(list: Doc[]) {
  docs.value = list
  const first = list[0]
  const same = !!first && list.every(d => d.type === first.type && d.work_state === first.work_state)
  type.value = same ? first!.type : 'works'
  state.value = same && first!.work_state ? first!.work_state : 'draft'
  const labels = new Set(list.map(worldLabel))
  kind.value = labels.size > 1 ? 'keep' : ([...labels][0] ?? null)
  preview.value = null
  unpublishReason.value = ''
  shown.value = true
  void ask()
}
defineExpose({ open })
watch([type, state, kind], () => { if (shown.value) void ask() })
watch(shown, (v) => { if (!v) seq++ })

const one = computed(() => docs.value.length === 1)
const target = computed(() => {
  const labels = new Set(docs.value.map((d) => {
    const rec = d.kind === 'recording' || d.origin === 'recording'
    const nextKind = type.value === 'works' ? (rec ? 'recording' : 'scene')
      : type.value === 'world' ? (kind.value === 'keep' ? d.kind : kind.value ?? (rec ? 'recording' : 'scene'))
        : d.kind
    return label({ type: type.value, work_state: state.value, kind: nextKind })
  }))
  return labels.size === 1 ? [...labels][0] : type.value === 'world' ? 'World' : [...labels].join(' and ')
})
const title = computed(() => (one.value ? `Change type of ${docs.value[0]?.title}` : `Change type of ${counted(docs.value.length, 'document')}`))
const toRef = computed(() => type.value === 'research' || type.value === 'notes')
const them = computed(() => ((preview.value?.changing ?? 0) === 1 ? 'it' : 'them'))

// What happens, in the route's own counts. Moving between Works and World (or changing only a state) leaves the AI's reading
// alone; moving to Research or Notes closes waiting candidates (reopenable); moving back reads the document again, unless the
// project doesn't read new sources by itself (auto_extract off, c203: `not_read`), and then the dialog promises no read.
const lines = computed(() => {
  const p = preview.value
  if (!p) return []
  if (!p.changing) return [one.value ? `Already ${target.value}. Nothing changes.` : `All ${docs.value.length} are already ${target.value}. Nothing changes.`]
  const out = [`${counted(p.changing, 'document')} will be ${target.value}.${p.unchanged ? ` ${p.unchanged} already ${p.unchanged === 1 ? 'is' : 'are'}.` : ''}`]
  if (p.role_changing && toRef.value) {
    out.push(`The AI stops reading ${them.value}. ${type.value === 'notes' ? 'Notes stay searchable and Research can read them.' : 'Research documents stay searchable; Research doesn’t read them.'}`)
    out.push(p.closing
      ? `${counted(p.closing, 'waiting candidate')} from ${them.value} ${p.closing === 1 ? 'is' : 'are'} closed. They stay in history; Reopen in Review brings one back.`
      : 'No waiting candidates are closed.')
    if (p.keeping) out.push(`${counted(p.keeping, 'waiting candidate')} ${p.keeping === 1 ? 'stays' : 'stay'} in Review: another source backs ${p.keeping === 1 ? 'it' : 'them'}.`)
    if (p.canon_citing) out.push(`${counted(p.canon_citing, 'canon fact')} citing ${them.value} ${p.canon_citing === 1 ? 'stays' : 'stay'} canon.`)
  } else if (p.reading) {
    out.push(`The AI reads ${p.reading === 1 ? 'it' : `${p.reading} of them`} again and sends what it finds to Review. This uses AI on your plan. Facts already in canon aren’t proposed again, and candidates someone rejected stay rejected.`)
    if (p.resuming) out.push(`${counted(p.resuming, 'document')} ${p.resuming === 1 ? 'was' : 'were'} never read after an earlier change; that is picked up too.`)
  } else if (p.not_read) {
    out.push(`AI won’t read ${p.not_read === 1 ? 'it' : 'them'} now. Use Create entity or Re-extract when you’re ready.`)
  } else {
    out.push(`Waiting candidates ${one.value ? 'from it ' : ''}stay in Review and canon doesn’t change.`)
  }
  if (p.unquoted_facts) {
    const n = p.unquoted_facts
    out.push(`${counted(n, 'fact')} changed before publishing ${n === 1 ? 'has' : 'have'} no quote from ${p.changing === 1 ? 'this text' : 'these texts'} yet, so ${n === 1 ? 'it is' : 'they are'} not protected. You can add ${n === 1 ? 'the quote' : 'the quotes'} on ${p.changing === 1 ? 'the document’s page' : 'each document’s page'} after publishing.`)
  }
  if ((p.unpublishing ?? 0) > 0) {
    const n = p.unprotecting_facts ?? 0
    out.push(n > 0
      ? `Unpublishing removes published protection from ${counted(n, 'canon fact')}.`
      : 'No canon facts currently rely on this published protection.')
  }
  return out
})

async function confirm() {
  if (!preview.value?.changing || saving.value) return
  if (unpublishing.value && !unpublishReason.value.trim()) {
    error.value = 'Say why you are unpublishing before confirming.'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const payload = unpublishing.value ? { ...body(), unpublish: true, reason: unpublishReason.value.trim() } : body()
    const r = await $fetch<TypeChange>('/api/library/type', { method: 'POST', body: payload })
    shown.value = false
    emit('changed', r)
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiDialog v-model:open="shown" class="type-dialog" :title="title" @submit="confirm">
    <LibraryTypePick v-model:kind="kind" :recording="recording" :keep-labels="mixedLabels" v-model:type="type" v-model:state="state" name="change" legend="Type" />
    <div class="what" role="status" aria-live="polite" data-test="type-preview">
      <p v-if="loading && !preview" class="small faint">Checking what this changes…</p>
      <p v-for="(l, i) in lines" :key="i" class="small" :class="i === 0 ? 'lead' : 'muted'">{{ l }}</p>
    </div>
    <UiField v-if="unpublishing" label="Why are you unpublishing this? (required)" hint="Recorded in the audit trail. Published canon from these documents will no longer be locked.">
      <input v-model="unpublishReason" type="text" maxlength="500" placeholder="e.g. Pulled back for second-edition copyedit" data-test="unpublish-reason">
    </UiField>
    <p v-if="error" class="field-error" role="alert">{{ error }}</p>
    <template #actions>
      <UiButton variant="ghost" @click="shown = false">Cancel</UiButton>
      <UiButton type="submit" variant="primary" :disabled="!preview?.changing || loading || (unpublishing && !unpublishReason.trim())" :loading="saving" autofocus data-test="type-confirm">{{ preview && !preview.changing ? 'Nothing to change' : unpublishing ? `Unpublish and change to ${target}` : `Change to ${target}` }}<UiSendKey /></UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.what { display: grid; gap: 4px; padding: var(--s-2) var(--s-3); border-radius: var(--r-md); background: var(--sunken); min-height: 2.5rem; }
.lead { color: var(--ink); font-weight: 500; }
</style>
