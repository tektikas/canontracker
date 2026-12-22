<script setup lang="ts">
// Bulk accept never acts in one click: names the scope ("from <group>", "this filter", selected rows), lists every eligible
// candidate (verified quote AND not currently AI-flagged, c221), says what is left out (blocked, AI-flagged) and starts with
// focus on Cancel. Fingerprints are sent; anything changed since returns 409 naming those rows and accepts nothing.
const q = useReview()
const open = computed({ get: () => !!q.bulk.value, set: (v) => { if (!v) q.bulk.value = undefined } })
const b = computed(() => q.bulk.value)
const off = reactive(new Set<string>())
const sel = computed(() => (b.value?.rows ?? []).filter(f => !off.has(f.id)))
const busy = ref(false)
const error = ref('')
const changed = ref<string[]>([])
const acceptedSoFar = ref(0)
watch(b, () => { off.clear(); error.value = ''; acceptedSoFar.value = 0; if (b.value) changed.value = [] })
const mapped = computed(() => new Set(sel.value.flatMap(f => f.identity.map(i => `${i.from}\u0000${i.to}`))).size)
const lineOf = (f: { evidence: any[] }) => {
  const e = q.citeEv(f)
  return e ? `${e.document_title}${e.start_ms != null ? `, at ${clockMs(e.start_ms)}` : e.start_line ? `, line ${e.start_line}` : ''}` : ''
}
const leftOut = computed(() => {
  if (!b.value) return ''
  const parts: string[] = []
  if (b.value.aiFlagged) {
    const detail = [b.value.aiReject && `${b.value.aiReject} marked Reject`, b.value.aiEdit && `${b.value.aiEdit} marked Edit`].filter(Boolean).join(', ')
    parts.push(`${counted(b.value.aiFlagged, 'candidate')} flagged by the AI${detail ? ` (${detail})` : ''}; review one by one`)
  }
  if (b.value.published) {
    parts.push(`${counted(b.value.published, 'candidate')} that ${b.value.published === 1 ? 'contradicts' : 'contradict'} published canon; decide one by one`)
  }
  if (b.value.duplicates) {
    parts.push(`${counted(b.value.duplicates, 'possible duplicate')} (compare or mark Not the same first)`)
  }
  if (b.value.blocked) parts.push(`${b.value.blocked} blocked (can’t be accepted)`)
  return parts.join(' · ')
})
const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229
function bulkKey(e: KeyboardEvent) {
  if (!pressed(e, 'form.send') || composing(e)) return
  e.preventDefault()
  accept()
}
async function accept() {
  if (busy.value || !sel.value.length) return
  busy.value = true
  error.value = ''
  changed.value = []
  try {
    const r = await q.acceptBulk(sel.value)
    if (r.accepted.length) acceptedSoFar.value += r.accepted.length
    if (r.changed.length || r.error) {
      const doneIds = new Set([...r.accepted, ...r.skipped.map(s => s.id), ...r.changed])
      if (r.changed.length) {
        changed.value = (b.value?.rows ?? []).filter(f => r.changed.includes(f.id)).map(f => q.plainText(f as FactTextInput))
      }
      if (r.error) error.value = r.error
      await q.refresh()
      if (b.value) {
        const waitingNow = new Set(q.waiting.value.map(f => f.id))
        b.value.rows = b.value.rows.filter(f => !doneIds.has(f.id) && waitingNow.has(f.id))
      }
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiDialog v-model:open="open" wide class="rv-bulk" :title="b ? `Accept ${counted(sel.length, 'verified candidate')} from ${b.scope}?` : 'Accept'" @submit="accept">
    <template v-if="b">
      <p class="rv-bulk-lead">
        <template v-if="!b.rows.length">None of these candidates can be accepted in bulk.</template>
        <template v-else>{{ sel.length === 1 ? 'This candidate becomes' : `These ${sel.length} candidates become` }} canon, recorded under your name. Each quote was found word for word in its source.</template>
      </p>
      <p v-if="leftOut" class="small muted">Left out: {{ leftOut }}.</p>
      <div v-if="changed.length" class="notice warn" role="alert">
        <UiIcon name="conflicts" :size="16" />
        <span v-if="acceptedSoFar"><b>{{ counted(acceptedSoFar, 'candidate') }} accepted into canon.</b> The rest stopped because {{ counted(changed.length, 'candidate') }} changed since you opened the list, so {{ changed.length === 1 ? 'it was' : 'they were' }} taken out:<template v-for="(s, i) in changed" :key="i">{{ i ? '; ' : ' ' }}“{{ s }}”</template>. Check the remaining list and confirm again.</span>
        <span v-else><b>Nothing was accepted.</b> {{ counted(changed.length, 'candidate') }} changed since you opened the list, so {{ changed.length === 1 ? 'it was' : 'they were' }} taken out:<template v-for="(s, i) in changed" :key="i">{{ i ? '; ' : ' ' }}“{{ s }}”</template>. Check the list and confirm again.</span>
      </div>
      <p v-if="mapped" class="notice info"><UiIcon name="merge" :size="16" /><span>{{ mapped === 1 ? '1 name will be linked to an existing page' : `${mapped} names will be linked to existing pages` }} (merged earlier). The statement and quote stay as written.</span></p>
      <p v-if="b.rows.length" class="small muted">Untick a candidate to leave it waiting.</p>
      <ol v-if="b.rows.length" class="rv-bulk-list" @keydown="bulkKey">
        <li v-for="f in b.rows" :key="f.id">
          <label class="rv-bulk-row">
            <input type="checkbox" :checked="!off.has(f.id)" @change="off.has(f.id) ? off.delete(f.id) : off.add(f.id)">
            <span class="rv-bulk-body">
              <span class="rv-bulk-statement" data-test="bulk-statement"><span class="rv-bulk-n">#{{ q.numberOf(f.id) }}</span> {{ q.plainText(f as FactTextInput) }}</span>
              <span class="small muted rv-bulk-meta">
                <UiBadge tone="good" dot>Quote verified</UiBadge>
                {{ lineOf(f) }}
                <UiBadge v-if="q.citeEv(f) && q.citeEv(f).latest_version > q.citeEv(f).document_version" tone="warn">Stale: source now v{{ q.citeEv(f).latest_version }}</UiBadge>
              </span>
              <span v-for="i in f.identity" :key="i.role" class="small"><UiIcon name="merge" :size="14" /> Saved with {{ i.role }} <b>{{ i.from }}</b> → <b>{{ i.to }}</b></span>
            </span>
          </label>
        </li>
      </ol>
      <p v-if="error" class="notice bad" role="alert"><template v-if="acceptedSoFar">{{ counted(acceptedSoFar, 'candidate') }} accepted into canon. Stopping here: </template>{{ error }}</p>
    </template>
    <template #actions>
      <UiButton class="rv-bulk-cancel" autofocus @click="open = false">Cancel</UiButton>
      <UiButton variant="primary" type="submit" icon="check" :loading="busy" :disabled="!sel.length">Accept {{ sel.length }} into canon<UiSendKey /></UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.rv-bulk-lead { color: var(--ink); font-weight: 600; }
.rv-bulk-list { list-style: none; margin: 0; padding: 0; display: grid; border: 1px solid var(--line); border-radius: var(--r-md); color: var(--ink); }
.rv-bulk-list li + li { border-top: 1px solid var(--line); }
.rv-bulk-row { display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: var(--s-3); align-items: start; min-height: 44px; padding: var(--s-2) var(--s-3); font-weight: 400; cursor: pointer; }
.rv-bulk-row input { width: 18px; height: 18px; margin: 3px 0 0; accent-color: var(--action); }
.rv-bulk-body { display: grid; gap: 4px; min-width: 0; }
.rv-bulk-statement { font-family: var(--font-story); }
.rv-bulk-n { font-family: var(--font-code); font-size: var(--text-xs); color: var(--faint); margin-right: 4px; }
.rv-bulk-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.rv-bulk :deep(.ui-dialog-actions .btn) { min-height: 44px; }
.rv-bulk :deep(.ui-dialog-body) { overscroll-behavior: contain; }
</style>
