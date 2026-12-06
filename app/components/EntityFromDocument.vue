<script setup lang="ts">
// Create entity from this document (c169): the AI reads the document and proposes one page with facts; every quote was found
// word for word in the document (the server drops the rest and counts them). The person picks the page (an existing one it
// matches, or a page of its own), the type, the aliases and the facts to keep, then sends them to Review as candidates.
// Nothing becomes canon or a page here: the page gets its type and aliases when someone accepts the first candidate.
// Opened from the document page and the Library row menu: `open({ id, title })`. The web waits for the AI's answer (the
// request stays open while it reads); only MCP queues it in the background. Apply sends the match it showed (match.key): when
// the pages changed meanwhile the server refuses (PROPOSAL_STALE) and the dialog reloads the proposal for a fresh choice.
type Proposal = Awaited<ReturnType<typeof propose>>
const propose = (id: string) => $fetch(`/api/documents/${id}/entity-proposal`, { method: 'POST', body: {} })

const shown = ref(false)
const doc = ref<{ id: string, title: string }>()
const phase = ref<'reading' | 'preview' | 'sent' | 'failed'>('reading')
const proposal = ref<Proposal>()
const error = ref('')
const refused = ref(false) // the AI wallet refused: AiBlockedNotice says why and what to do
const busy = ref(false)
const form = reactive({ target: 'new' as 'new' | 'match', type: '', aliases: [] as string[], facts: [] as number[] })
const result = ref<{ created: number, merged: number, waiting: number, rejected: number, aliasesLeftOut: string[] }>()
const { data: types } = useEntityTypes()
const kindLabel = useKind()

async function open(d: { id: string, title: string }) {
  doc.value = d
  shown.value = true
  phase.value = 'reading'
  proposal.value = undefined
  result.value = undefined
  error.value = ''
  refused.value = false
  try {
    show(await propose(d.id))
  } catch (e) {
    error.value = errorMessage(e)
    const code = (e as { data?: { statusMessage?: string } }).data?.statusMessage ?? ''
    refused.value = WALLET_CODES.includes(code) && code !== 'MODEL_UNPRICED'
    phase.value = 'failed'
  }
}
function show(p: Proposal) {
  proposal.value = p
  form.target = p.match ? 'match' : 'new'
  form.type = p.type
  form.aliases = [...p.aliases]
  form.facts = p.facts.map(f => f.index)
  phase.value = 'preview'
}
defineExpose({ open })

// A separate page can't take a name another page already has: then the facts go to that page.
const separateBlocked = computed(() => proposal.value?.match?.by === 'name' || !!proposal.value?.name_held_by)
const pageName = computed(() => (form.target === 'match' ? proposal.value?.match?.name : proposal.value?.name) ?? '')
// The page's own names are never offered as its aliases (the server leaves them out too).
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const aliasChoices = computed(() => {
  const p = proposal.value
  if (!p) return []
  const own = form.target === 'match' && p.match ? [p.match.name, p.match.analysis_name] : []
  return p.aliases.filter(a => !own.some(n => same(n, a)))
})
const toggle = (list: (string | number)[], v: string | number, on: boolean) => {
  const i = list.indexOf(v)
  if (on && i < 0) list.push(v)
  if (!on && i >= 0) list.splice(i, 1)
}

async function send() {
  if (!proposal.value || !form.facts.length) return
  busy.value = true
  error.value = ''
  try {
    const r = await $fetch(`/api/entity-proposals/${proposal.value.id}/apply`, { method: 'POST', body: { target: form.target, match_key: proposal.value.match?.key ?? null, type: form.type, aliases: form.aliases, facts: form.facts } })
    proposal.value = r.proposal
    result.value = { created: r.created, merged: r.merged, waiting: r.skipped_by_status.pending ?? 0, rejected: r.skipped_by_status.rejected ?? 0, aliasesLeftOut: r.aliases_left_out }
    phase.value = 'sent'
    refreshNuxtData('stats')
  } catch (e) {
    const message = errorMessage(e)
    // The pages changed since the preview: show the proposal as it reads now, with the reason, for a fresh choice.
    if ((e as { data?: { statusMessage?: string } }).data?.statusMessage === 'PROPOSAL_STALE') {
      try { show(await $fetch<Proposal>(`/api/entity-proposals/${proposal.value.id}`)) } catch { /* keep the old preview; the message says why */ }
    }
    error.value = message
  } finally {
    busy.value = false
  }
}
async function dismiss() {
  if (proposal.value && phase.value === 'preview') {
    try { await $fetch(`/api/entity-proposals/${proposal.value.id}/dismiss`, { method: 'POST', body: {} }) } catch { /* nothing was sent; closing is enough */ }
  }
  shown.value = false
}
// What the server checked, in one line: quotes found word for word, and what it left out and why.
const countsText = computed(() => {
  const c = proposal.value?.counts
  if (!c) return ''
  return ['Each quote was found word for word in the document.',
    c.dropped && `${counted(c.dropped, 'fact')} left out: quote not found in the document.`,
    c.off_topic && `${counted(c.off_topic, 'fact')} left out: not about ${proposal.value!.name}.`].filter(Boolean).join(' ')
})
// The "Sent to Review" notice: its sentences as a list joined with a space (a space leading a template's text is dropped).
const sentText = computed(() => {
  const r = result.value
  if (!r) return ''
  const name = proposal.value?.target_name
  return [r.created ? `${counted(r.created, 'candidate')} about ${name} ${r.created === 1 ? 'is' : 'are'} waiting in Review.` : 'Nothing new was sent: the project already has these facts.',
    r.merged && `${counted(r.merged, 'fact')} already in canon (merged).`,
    r.waiting && `${counted(r.waiting, 'fact')} already waiting in Review.`,
    r.rejected && `${counted(r.rejected, 'fact')} rejected earlier, left out.`,
    r.aliasesLeftOut.length && `${name} has no room for ${r.aliasesLeftOut.length === 1 ? 'the alias' : 'the aliases'} ${r.aliasesLeftOut.join(', ')} (a page keeps 20).`].filter(Boolean).join(' ')
})
const title = computed(() => (phase.value === 'sent' ? 'Sent to Review' : 'Create entity from this document'))
</script>

<template>
  <UiDialog v-model:open="shown" wide class="from-doc" :title="title" @submit="phase === 'preview' ? send() : (shown = false)">
    <template v-if="phase === 'reading'">
      <p class="row reading" role="status"><span class="spinner" aria-hidden="true" />AI is reading “{{ doc?.title }}”…</p>
      <p class="small faint">It proposes one page and the facts this document states about it. Nothing is saved until you send it to Review.</p>
    </template>

    <template v-else-if="phase === 'failed'">
      <AiBlockedNotice v-if="refused" feature="Create entity" />
      <p v-else-if="error" class="notice bad" role="alert"><UiIcon name="conflicts" :size="16" /><span>{{ error }}</span></p>
      <p v-if="refused" class="small faint">{{ error }}</p>
    </template>

    <template v-else-if="phase === 'preview' && proposal">
      <p class="small">From <b>{{ proposal.document.title }}</b>. Facts go to Review as candidates; nothing becomes canon until someone accepts it.</p>
      <div class="grid">
        <UiField label="Name"><input :value="proposal.name" readonly></UiField>
        <UiField label="Type">
          <select v-model="form.type" :disabled="form.target === 'match'">
            <option v-for="t in types" :key="t.key" :value="t.key">{{ t.one }}</option>
          </select>
        </UiField>
      </div>
      <p v-if="proposal.summary" class="story small summary">{{ proposal.summary }}</p>

      <fieldset v-if="proposal.match" class="choice">
        <legend class="small">Page</legend>
        <label class="opt"><input v-model="form.target" type="radio" value="match"> <span><b>Add to {{ proposal.match.name }}</b> <span class="faint">({{ typeWord(kindLabel(proposal.match.type).one) }}<template v-if="proposal.match.by === 'alias' && !same(proposal.match.on, proposal.match.name)">, known as {{ proposal.match.on }}</template>)</span></span></label>
        <label class="opt" :class="{ off: separateBlocked }"><input v-model="form.target" type="radio" value="new" :disabled="separateBlocked"> <span><b>Create a separate page</b><span v-if="separateBlocked" class="faint"> · a page already has this name</span></span></label>
      </fieldset>
      <p v-else-if="proposal.name_held_by" class="notice warn"><UiIcon name="conflicts" :size="16" /><span>“{{ proposal.name }}” is already a name or alias of {{ proposal.name_held_by }}, so it can’t have a page of its own. Rename it there, or add these facts by selecting words in the text.</span></p>

      <fieldset v-if="aliasChoices.length" class="aliases">
        <legend class="small">Aliases <span class="faint">(added to {{ pageName }} when the first fact is accepted)</span></legend>
        <label v-for="a in aliasChoices" :key="a" class="chip"><input type="checkbox" :checked="form.aliases.includes(a)" @change="toggle(form.aliases, a, ($event.target as HTMLInputElement).checked)"> {{ a }}</label>
      </fieldset>

      <fieldset class="facts">
        <legend class="small">Facts <span class="faint">({{ form.facts.length }} of {{ proposal.facts.length }} kept)</span></legend>
        <p class="small faint counts">{{ countsText }}</p>
        <p v-if="!proposal.facts.length" class="notice warn"><UiIcon name="conflicts" :size="16" /><span>No fact with a quote from the document is left to send. Close this and add facts by selecting words in the text.</span></p>
        <label v-for="f in proposal.facts" :key="f.index" class="fact">
          <input type="checkbox" :checked="form.facts.includes(f.index)" @change="toggle(form.facts, f.index, ($event.target as HTMLInputElement).checked)">
          <span class="fact-body">
            <span class="story">{{ f.statement }}</span>
            <span v-if="f.time_text" class="small faint"> · {{ f.time_text }}</span>
            <q class="small quote">{{ f.quote }}</q>
          </span>
        </label>
      </fieldset>
      <p v-if="error" class="notice bad" role="alert"><UiIcon name="conflicts" :size="16" /><span>{{ error }}</span></p>
    </template>

    <template v-else-if="phase === 'sent' && result">
      <p class="notice info" role="status"><UiIcon name="review" :size="16" /><span>{{ sentText }}</span></p>
      <p class="small faint">The page gets its type and aliases when someone accepts the first one.</p>
    </template>

    <template #actions>
      <template v-if="phase === 'preview'">
        <UiButton variant="ghost" @click="dismiss">Dismiss</UiButton>
        <UiButton type="submit" variant="primary" icon="review" :loading="busy" :disabled="!form.facts.length || (form.target === 'new' && separateBlocked)">Send to Review</UiButton>
      </template>
      <template v-else-if="phase === 'sent'">
        <UiButton variant="ghost" @click="shown = false">Close</UiButton>
        <UiButton v-if="result?.created" variant="primary" icon="review" :to="`/review?doc=${proposal?.document.id}`" @click="shown = false">Open review</UiButton>
      </template>
      <UiButton v-else variant="ghost" @click="shown = false">Close</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.reading { gap: var(--s-2); color: var(--ink); }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); }
.grid input[readonly] { background: var(--surface); }
.summary { color: var(--ink); }
fieldset { margin: 0; padding: 0; border: 0; display: grid; gap: var(--s-2); min-width: 0; }
legend { padding: 0; margin-bottom: var(--s-1); font-weight: 600; color: var(--ink); }
.opt { display: flex; gap: var(--s-2); align-items: baseline; min-height: 32px; color: var(--ink); cursor: pointer; }
.opt.off { color: var(--muted); cursor: default; }
.aliases { display: flex; flex-wrap: wrap; gap: var(--s-2); }
.aliases legend { width: 100%; }
.chip { display: inline-flex; gap: 6px; align-items: center; min-height: 36px; padding: 2px 12px; border: 1px solid var(--line); border-radius: var(--r-pill); color: var(--ink); cursor: pointer; }
.counts { margin: 0; }
.fact { display: flex; gap: var(--s-2); align-items: flex-start; padding: var(--s-2) 0; border-top: 1px solid var(--line); color: var(--ink); cursor: pointer; }
.fact input { margin-top: 4px; flex: none; }
.fact-body { display: grid; gap: 2px; min-width: 0; }
.story { font-family: var(--font-story); }
.quote { color: var(--muted); font-style: italic; overflow-wrap: anywhere; }
@media (max-width: 720px) {
  .grid { grid-template-columns: 1fr; }
}
</style>
