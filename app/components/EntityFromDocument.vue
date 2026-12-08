<script setup lang="ts">
// Create entity from this document (c182, entity generation; dialog c192). Two steps on the latest version:
// 1. POST /api/documents/<id>/entities { instruction? }: with the box empty the AI lists the entities the story carries (a
//    tick-list, each with its page if one matches and, for an ambiguous name, one same-person question); with an instruction it
//    keeps only what it asks and, when nothing needs an answer, extracts at once (the answer is then the finished run).
// 2. POST /api/documents/<id>/entities/extract { run, names, answers }: per ticked entity its facts as pending candidates, each
//    quote checked word for word; a new page is written with its facts (or as a name-only page, since a person ticked it here).
// Nothing becomes canon here. The web waits for the AI's answer; MCP runs the same routes in the background. Opened from the
// document page and the Library row menu: `open({ id, title })`.
// c192: the result says what actually happened, from the run's own data only (never a guess): a name the instruction asks for
// that the text doesn't hold (`missing`), words the instruction says that the text never does (`unsupported_words`, c192f: the box
// never adds facts), what was already in Review or canon, and every other suggestion left out, per entity. Nothing is ticked by
// default (each tick is a live AI call).
// c192f: no scroll box for what fits. The result is one row per entity (Review shows the facts next); the names step is one line
// per name with its quote on tap, people first. Beyond about eight names the list scrolls as the dialog's only scroll region.
interface Option { value: string, label: string, kind: 'entity' | 'name' | 'new' }
interface Name {
  name: string, title: string, type: string, unnamed: boolean, aliases: string[], quote: string, line: number | null
  match: { id: string, name: string, by: 'identity' | 'alias' } | null, question: { text: string, options: Option[] } | null
}
interface ResultFact { id: string, class: 'new' | 'changed' | 'conflicting' }
interface Result {
  name: string, names?: string[], entity: { id: string, name: string, created: boolean } | null, status: 'waiting' | 'done' | 'failed'
  // An array of the candidates made; older readers of the run may see a count.
  facts: ResultFact[] | number, created_ids: string[], same: number, merged: number, skipped?: Record<string, number>
  // c206: what this entity's reading found that another page keeps (stored once); its page shows them as links.
  linked?: { id: string, from: { id: string, name: string } | null }[]
  dropped: Record<string, number>, error: string | null, error_code: string | null
}
interface Run {
  id: string, status: 'reading' | 'offered' | 'extracting' | 'done' | 'failed', mode: 'names' | 'scoped' | 'update', instruction: string | null
  document: { id: string, title: string | null, version: number }, names: Name[], dropped_names: { name: string, reason: string }[]
  scope_question: { text: string, names: string[] } | null, missing?: string[], unsupported_words?: string[], results: Result[], error: string | null, error_code: string | null
}

const shown = ref(false)
const doc = ref<{ id: string, title: string }>()
const phase = ref<'ask' | 'reading' | 'names' | 'extracting' | 'done' | 'failed'>('ask')
const instruction = ref('')
const run = ref<Run>()
const ticked = ref<string[]>([])
const answers = reactive<Record<string, string>>({})
const quoteOpen = ref(new Set<string>()) // names whose quote is shown
const error = ref('')
const refused = ref(false) // the AI wallet refused: AiBlockedNotice says why and what to do
const kindLabel = useKind()

function open(d: { id: string, title: string }) {
  doc.value = d
  shown.value = true
  phase.value = 'ask'
  instruction.value = ''
  run.value = undefined
  error.value = ''
  refused.value = false
}
defineExpose({ open })

function failed(e: unknown) {
  error.value = errorMessage(e)
  const code = (e as { data?: { statusMessage?: string } }).data?.statusMessage ?? ''
  refused.value = WALLET_CODES.includes(code) && code !== 'MODEL_UNPRICED'
  phase.value = 'failed'
}
// The Entities list (shared, see useEntityList): read again when a run is done, so a new page is in it and the result can say how
// many facts about an entity already wait in Review (c200), with the count the list and the page show.
const { data: entityList } = useNuxtData<EntityListItem[]>('entities')
async function show(r: Run) {
  if (r.status === 'done') {
    refreshNuxtData('stats')
    try { await refreshEntities() } catch { /* the result reads without the waiting count */ }
    run.value = r
    phase.value = 'done'
    return
  }
  run.value = r
  if (r.status === 'failed') { error.value = r.error ?? 'The AI could not finish this run.'; phase.value = 'failed'; return }
  // Nothing starts ticked: each ticked name is one AI read, so the person picks what to read.
  ticked.value = []
  quoteOpen.value = new Set()
  for (const k of Object.keys(answers)) delete answers[k]
  for (const n of r.names) if (n.question) answers[n.name] = ''
  phase.value = 'names'
}
async function find() {
  if (!doc.value) return
  phase.value = 'reading'
  error.value = ''
  try {
    await show(await $fetch<Run>(`/api/documents/${doc.value.id}/entities`, { method: 'POST', body: { instruction: instruction.value.trim() || null } }))
  } catch (e) { failed(e) }
}
const unanswered = computed(() => (run.value?.names ?? []).filter(n => ticked.value.includes(n.name) && n.question && !answers[n.name]))
async function extract() {
  if (!doc.value || !run.value || !ticked.value.length || unanswered.value.length) return
  phase.value = 'extracting'
  error.value = ''
  try {
    const given = Object.fromEntries(Object.entries(answers).filter(([k, v]) => v && ticked.value.includes(k)))
    await show(await $fetch<Run>(`/api/documents/${doc.value.id}/entities/extract`, { method: 'POST', body: { run: run.value.id, names: ticked.value, answers: given } }))
  } catch (e) { failed(e) }
}
const toggle = (name: string, on: boolean) => {
  const i = ticked.value.indexOf(name)
  if (on && i < 0) ticked.value.push(name)
  if (!on && i >= 0) ticked.value.splice(i, 1)
}
const allTicked = computed(() => !!run.value?.names.length && ticked.value.length === run.value.names.length)
const tickAll = () => { ticked.value = allTicked.value ? [] : (run.value?.names ?? []).map(n => n.name) }
// "Same as <another name here>": that name is read with this one, so it is ticked too (the server asks for both).
function answer(n: Name, value: string) {
  answers[n.name] = value
  if (value.startsWith('name:')) toggle(value.slice(5), true)
}
const showQuote = (n: Name) => { const s = new Set(quoteOpen.value); if (s.has(n.name)) s.delete(n.name); else s.add(n.name); quoteOpen.value = s }

// People first, then places, then everything else; the AI's order within each.
const RANK: Record<string, number> = { character: 0, npc: 0, location: 1 }
const names = computed(() => (run.value?.names ?? []).map((n, i) => ({ n, i })).sort((a, b) => (RANK[a.n.type] ?? 2) - (RANK[b.n.type] ?? 2) || a.i - b.i).map(x => x.n))
// The stored title of an unnamed entity ends "(unnamed)"; the list reads "no name given" beside it instead.
const shownTitle = (n: Name) => (n.unnamed ? n.title.replace(/\s*\(unnamed\)\s*$/i, '') : n.title)
const metaLine = (n: Name) => [typeWord(kindLabel(n.type).one), n.unnamed ? 'no name given' : '', n.match ? `page: ${n.match.name}` : 'no page yet', aliasesOf(n).length ? `also ${aliasesOf(n).join(', ')}` : ''].filter(Boolean).join(' · ')
const aliasesOf = (n: Name) => n.aliases.filter(a => normName(a) !== normName(n.title))
// The same-person question in plain answers, never two alike (app/utils/entity-choices.ts).
const choicesOf = (n: Name) => (n.question ? sameEntityChoices(n, n.question.options) : [])
const quoteNames = (list: string[], and = 'and') => { const q = list.map(x => `“${x}”`); return q.length < 2 ? q.join('') : `${q.slice(0, -1).join(', ')} ${and} ${q.at(-1)}` }
const findLabel = computed(() => (ticked.value.length ? `Find facts for ${counted(ticked.value.length, 'name')}` : 'Find facts'))
const whyDisabled = computed(() => (!ticked.value.length ? 'Tick at least one name.' : unanswered.value.length ? `Answer ${counted(unanswered.value.length, 'question')} first.` : ''))
// "Answer 1 question first." takes the person to that question.
const body = ref<HTMLElement>()
function toQuestion() {
  const first = unanswered.value[0]
  if (!first) return
  const row = body.value?.querySelector<HTMLElement>(`[data-name="${CSS.escape(first.name)}"]`)
  row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  row?.querySelector<HTMLInputElement>('.choices input')?.focus({ preventScroll: true })
}

// ---------------------------------------------------------------------------------------------------------- The result
const factsOf = (r: Result): ResultFact[] => (Array.isArray(r.facts) ? r.facts : [])
const madeOf = (r: Result) => r.created_ids.length
const made = computed(() => (run.value?.results ?? []).reduce((n, r) => n + madeOf(r), 0))
const missing = computed(() => run.value?.missing ?? [])
const unsupported = computed(() => (run.value?.results ?? []).reduce((n, r) => n + (r.dropped.not_in_text ?? 0), 0))
// The words the instruction says that the text never does, as it wrote them (numbers and names first: app/utils/entity-choices.ts).
const notSaid = computed(() => (run.value?.results.length ? namedUnsupported(run.value.unsupported_words ?? [], run.value.instruction, unsupported.value) : []))
const notSaidText = computed(() => (notSaid.value.length
  ? `The text doesn’t say ${quoteNames(notSaid.value, 'or')}, so ${notSaid.value.length === 1 ? 'it isn’t' : 'they aren’t'} added: the box only chooses what to read; it never adds facts.`
  : ''))
// In the list's order: people first, then places, then the rest.
const results = computed(() => {
  const at = new Map(names.value.map((n, i) => [n.name, i]))
  return [...(run.value?.results ?? [])].sort((a, b) => (at.get(a.name) ?? 99) - (at.get(b.name) ?? 99))
})
const titleOf = (name: string) => { const n = run.value?.names.find(x => x.name === name); return n ? shownTitle(n) : name }
// The entity a result is about, said once: its page's name (or the name read, when no page was made).
// An unnamed entity's page keeps its stored title ("old scientist (unnamed)"); the result reads "old scientist · no name given".
const UNNAMED = /\s*\(unnamed\)\s*$/i
const headOf = (r: Result) => (r.entity?.name ?? titleOf(r.name)).replace(UNNAMED, '')
const unnamedResult = (r: Result) => UNNAMED.test(r.entity?.name ?? '') || !!run.value?.names.find(n => n.name === r.name)?.unnamed
const otherNames = (r: Result) => (r.names ?? []).map(titleOf).filter(n => normName(n) !== normName(headOf(r)))
const pageWord = (r: Result) => (r.status === 'failed' ? 'not read' : !r.entity ? 'no page made' : r.entity.created ? 'new page' : 'existing page')
const sentWord = (r: Result) => (r.status === 'failed' ? '' : madeOf(r) ? `${madeOf(r)} sent to Review` : linkedOf(r) ? '' : 'nothing new sent')
// Stored once (c206): "2 linked from Thomas": facts this reading found that another page of the run (or of Review) keeps.
const linkedOf = (r: Result) => r.linked?.length ?? 0
const plainNames = (list: string[]) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`)
const linkedWord = (r: Result) => {
  if (r.status === 'failed' || !linkedOf(r)) return ''
  const from = [...new Set((r.linked ?? []).map(l => l.from?.name.replace(UNNAMED, '') ?? ''))]
  return `${linkedOf(r)} linked from ${from.includes('') || !from.length ? (from.length > 1 ? 'other pages' : 'another page') : plainNames(from)}`
}
const linkedAll = computed(() => (run.value?.results ?? []).reduce((n, r) => n + linkedOf(r), 0))
// The top line: what happened, from the run's own data.
const summary = computed(() => {
  const r = run.value
  if (!r) return { tone: 'info', text: '' }
  if (made.value) return { tone: 'info', text: `${counted(made.value, 'candidate')} sent to Review.` }
  if (missing.value.length && !r.results.length) return { tone: 'warn', text: `${quoteNames(missing.value)} ${missing.value.length === 1 ? 'isn’t' : 'aren’t'} in this document, so nothing was read.` }
  if (!r.results.length) return { tone: 'warn', text: 'No entity in this document matches the instruction, so nothing was read.' }
  if (notSaidText.value) return { tone: 'warn', text: notSaidText.value }
  if (r.instruction && unsupported.value) return { tone: 'warn', text: 'Nothing in this document supports what the instruction asks, so nothing new was sent. The box only chooses what to read; it never adds facts.' }
  if (linkedAll.value) return { tone: 'info', text: `Nothing new was sent: ${counted(linkedAll.value, 'fact')} the AI found ${linkedAll.value === 1 ? 'is' : 'are'} already waiting in Review on another page, now linked here too.` }
  const already = r.results.some(x => x.same || x.merged)
  return { tone: 'info', text: already ? 'Nothing new was sent: the project already has what the AI found.' : 'Nothing new was sent.' }
})
// Why the rest didn't become a candidate, per entity, in plain words (one line under the entity).
const DROPPED: Record<string, [string, string]> = {
  not_in_text: ['the text doesn’t say it', 'the text doesn’t say them'],
  quote_not_found: ['its quote isn’t in the text', 'their quote isn’t in the text'],
  off_topic: ['it isn’t about this entity', 'they aren’t about this entity'],
  unquoted: ['it came without a quote', 'they came without a quote'],
  malformed: ['the AI’s answer couldn’t be read', 'the AI’s answer couldn’t be read'],
  repeats: ['it repeated another suggestion', 'they repeated other suggestions'],
}
function reasons(r: Result) {
  const out: string[] = []
  const conflicting = factsOf(r).filter(f => f.class === 'conflicting').length
  const changed = factsOf(r).filter(f => f.class === 'changed').length
  if (conflicting) out.push(`${conflicting} ${conflicting === 1 ? 'conflicts' : 'conflict'} with the page.`)
  if (changed) out.push(`${changed} ${changed === 1 ? 'changes' : 'change'} what the page says.`)
  if (r.same) out.push(`${counted(r.same, 'fact')} already waiting in Review.`)
  if (r.merged) out.push(`${counted(r.merged, 'fact')} already in canon.`)
  const rejected = r.skipped?.rejected ?? 0
  if (rejected) out.push(`${counted(rejected, 'fact')} rejected before, so not sent again.`)
  for (const [k, [one, many]] of Object.entries(DROPPED)) {
    const n = r.dropped[k] ?? 0
    if (n) out.push(`${counted(n, 'suggestion')} left out: ${n === 1 ? one : many}.`)
  }
  // Nothing new and no reason above: said with the entity's name, plus what already waits in Review about it (c200: "The AI found
  // no facts about it" while Review held two of them).
  if (r.status === 'done' && !madeOf(r) && !linkedOf(r) && !out.length) {
    const waiting = (r.entity && entityList.value?.find(e => e.id === r.entity!.id)?.pending) || 0
    out.push(`No new facts about ${headOf(r)} in this document${waiting ? `; ${waiting} ${waiting === 1 ? 'is' : 'are'} already waiting in Review` : ''}.`)
  }
  return out
}

const title = computed(() => (phase.value === 'done' ? 'Create entity: result' : 'Create entity from this document'))
const submit = () => (phase.value === 'ask' ? find() : phase.value === 'names' ? extract() : (shown.value = false))
</script>

<template>
  <UiDialog v-model:open="shown" wide class="from-doc" :title="title" @submit="submit">
    <div ref="body" class="from-doc-body">
      <template v-if="phase === 'ask'">
        <p class="small">From <b>{{ doc?.title }}</b>. Leave the box empty to list the characters, places, things, groups and events the story carries (leaving out passing objects, walk-ons, crowds and passing real-world mentions), or say what to do (“Update Thomas Brandt”). The instruction only narrows: facts come from the text, never from the box.</p>
        <UiField label="Instruction (optional)"><textarea v-model="instruction" rows="2" maxlength="1000" placeholder="Create Thomas Brandt's entity from this document" /></UiField>
      </template>

      <template v-else-if="phase === 'reading' || phase === 'extracting'">
        <p class="row reading" role="status"><span class="spinner" aria-hidden="true" />{{ phase === 'reading' ? `AI is reading “${doc?.title}”…` : `AI is finding the facts for ${counted(ticked.length || 1, 'name')}…` }}</p>
        <p class="small faint">Facts go to Review as candidates. Nothing becomes canon until someone accepts it.</p>
      </template>

      <template v-else-if="phase === 'failed'">
        <AiBlockedNotice v-if="refused" feature="Create entity" />
        <p v-else-if="error" class="notice bad" role="alert"><UiIcon name="conflicts" :size="16" /><span>{{ error }}</span></p>
        <p v-if="refused" class="small faint">{{ error }}</p>
      </template>

      <template v-else-if="phase === 'names' && run">
        <p v-if="run.scope_question" class="notice warn"><UiIcon name="conflicts" :size="16" /><span>{{ run.scope_question.text }}</span></p>
        <p v-else class="small">Tick the entities to read. Each one’s facts go to Review as candidates.</p>
        <p v-if="missing.length" class="notice warn" data-test="missing"><UiIcon name="conflicts" :size="16" /><span>{{ quoteNames(missing) }} {{ missing.length === 1 ? 'isn’t' : 'aren’t' }} in this document.</span></p>
        <p v-if="!run.names.length" class="notice warn"><UiIcon name="conflicts" :size="16" /><span>No entity with a quote from the document was found. Close this and add facts by selecting words in the text.</span></p>
        <fieldset v-else class="names">
          <legend class="names-head">
            <span>Entities <span class="faint" data-test="tick-count">({{ ticked.length }} of {{ run.names.length }} ticked)</span></span>
            <button type="button" class="linklike small" data-test="tick-all" @click="tickAll">{{ allTicked ? 'Untick all' : `Tick all (${run.names.length})` }}</button>
          </legend>
          <div v-for="n in names" :key="n.name" class="name" data-test="name-row" :data-name="n.name">
            <div class="name-line">
              <label class="pick">
                <input type="checkbox" :checked="ticked.includes(n.name)" @change="toggle(n.name, ($event.target as HTMLInputElement).checked)">
                <span><b data-test="name-title">{{ shownTitle(n) }}</b> <span class="faint small" data-test="name-meta">{{ metaLine(n) }}</span></span>
              </label>
              <button type="button" class="quote-toggle small" :aria-expanded="quoteOpen.has(n.name)" data-test="quote-toggle" @click="showQuote(n)">
                Quote<UiIcon name="down" :size="14" class="chev" />
              </button>
            </div>
            <p v-if="quoteOpen.has(n.name)" class="small quote" data-test="quote">{{ n.quote }}<span v-if="n.line" class="faint line"> (line {{ n.line }})</span></p>
            <fieldset v-if="n.question && ticked.includes(n.name)" class="choices" data-test="question">
              <legend class="small">{{ n.question.text }}</legend>
              <div class="choice-row">
                <label v-for="o in choicesOf(n)" :key="o.value" class="choice" :class="{ on: answers[n.name] === o.value }" data-test="choice">
                  <input type="radio" :name="`same-${n.name}`" :value="o.value" :checked="answers[n.name] === o.value" @change="answer(n, o.value)">{{ o.label }}
                </label>
              </div>
            </fieldset>
          </div>
        </fieldset>
      </template>

      <template v-else-if="phase === 'done' && run">
        <p class="notice" :class="summary.tone" role="status" data-test="summary"><UiIcon :name="summary.tone === 'warn' ? 'conflicts' : 'review'" :size="16" /><span>{{ summary.text }}</span></p>
        <p v-if="made && notSaidText" class="notice warn" data-test="unsupported"><UiIcon name="conflicts" :size="16" /><span>{{ notSaidText }}</span></p>
        <p v-if="missing.length && run.results.length" class="notice warn" data-test="missing"><UiIcon name="conflicts" :size="16" /><span>{{ quoteNames(missing) }} {{ missing.length === 1 ? 'isn’t' : 'aren’t' }} in this document, so nothing was read for {{ missing.length === 1 ? 'it' : 'them' }}.</span></p>
        <section v-for="r in results" :key="r.name" class="result" data-test="result">
          <h3 class="result-head">
            <NuxtLink v-if="r.entity" :to="`/entities/${r.entity.id}`" @click="shown = false">{{ headOf(r) }}</NuxtLink><template v-else>{{ headOf(r) }}</template>
            <span class="faint small"><template v-if="unnamedResult(r)"> · no name given</template> · {{ pageWord(r) }}<template v-if="otherNames(r).length"> · also {{ otherNames(r).join(', ') }}</template><template v-if="sentWord(r)"> · <span :class="{ ink: madeOf(r) }">{{ sentWord(r) }}</span></template><template v-if="linkedWord(r)"> · <span data-test="linked">{{ linkedWord(r) }}</span></template></span>
          </h3>
          <p v-if="r.status === 'failed'" class="small bad-text">{{ r.error ?? 'The AI could not read this one.' }}</p>
          <p v-else-if="reasons(r).length" class="reasons small" data-test="reasons">{{ reasons(r).join(' ') }}</p>
        </section>
      </template>
    </div>

    <template #actions>
      <template v-if="phase === 'ask'">
        <UiButton variant="ghost" @click="shown = false">Cancel</UiButton>
        <UiButton type="submit" variant="primary" icon="entities">{{ instruction.trim() ? 'Run' : 'Find entities' }}</UiButton>
      </template>
      <template v-else-if="phase === 'names'">
        <template v-if="whyDisabled && run?.names.length">
          <button v-if="unanswered.length && ticked.length" type="button" class="why small linklike" data-test="why" @click="toQuestion">{{ whyDisabled }}</button>
          <span v-else class="why small" data-test="why" role="status">{{ whyDisabled }}</span>
        </template>
        <UiButton variant="ghost" @click="shown = false">Cancel</UiButton>
        <UiButton type="submit" variant="primary" icon="review" :disabled="!!whyDisabled" data-test="find-facts">{{ findLabel }}</UiButton>
      </template>
      <template v-else-if="phase === 'done'">
        <UiButton variant="ghost" @click="shown = false">Close</UiButton>
        <UiButton v-if="made" variant="primary" icon="review" :to="`/review?entity_run=${run?.id}`" data-test="review-these" @click="shown = false">Review these</UiButton>
      </template>
      <UiButton v-else variant="ghost" @click="shown = false">Close</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
/* One scroll region at most: the dialog's body (Dialog.vue), and only when a names list is longer than about eight; the page
   behind is locked (main.css, html:has(dialog:modal)). The footer is opaque, so nothing shows through under it. */
.from-doc :deep(.ui-dialog-body) { overscroll-behavior: contain; }
.from-doc :deep(.ui-dialog-actions) { align-items: center; background: var(--raised); }
.from-doc-body { display: grid; gap: var(--s-3); min-width: 0; }
@media (max-width: 720px) {
  /* Two buttons side by side, the reason above them: the footer stays short so more names fit. */
  .from-doc :deep(.ui-dialog-actions) { flex-direction: row; }
  .from-doc :deep(.ui-dialog-actions .btn) { width: auto; flex: 1 1 0; }
  .why { flex-basis: 100%; text-align: center; margin-right: 0; }
}
.reading { gap: var(--s-2); color: var(--ink); }
textarea { width: 100%; }
fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
.names { display: grid; gap: 0; }
.names-head { display: flex; width: 100%; justify-content: space-between; align-items: baseline; gap: var(--s-3); padding: 0; margin-bottom: var(--s-1); font-weight: 600; color: var(--ink); }
.linklike { background: none; border: 0; padding: 0; color: var(--ink); cursor: pointer; font: inherit; font-weight: 500; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; min-height: 32px; }
.linklike:hover { text-decoration-color: currentColor; }
.name { display: grid; gap: var(--s-1); padding: 4px 0; border-top: 1px solid var(--line); }
.name-line { display: flex; gap: var(--s-2); align-items: flex-start; justify-content: space-between; }
.pick { display: flex; gap: var(--s-2); align-items: flex-start; color: var(--ink); cursor: pointer; min-width: 0; padding-top: 3px; }
.pick input { margin-top: 3px; flex: none; }
.quote-toggle { flex: none; display: inline-flex; align-items: center; gap: 2px; min-height: 28px; padding: 0 var(--s-2); border: 0; border-radius: var(--r-md); background: none; color: var(--muted); font: inherit; cursor: pointer; }
.quote-toggle:hover { color: var(--ink); background: var(--sunken); }
.quote-toggle .chev { transition: transform .15s; }
.quote-toggle[aria-expanded="true"] .chev { transform: rotate(180deg); }
/* The quote is shown once, as the text holds it: no quotation marks added around a quote that may carry its own. */
.quote { margin: 0 0 0 26px; color: var(--muted); font-style: italic; overflow-wrap: anywhere; font-family: var(--font-story); border-left: 2px solid var(--line-strong); padding-left: var(--s-2); }
.quote .line { font-style: normal; font-family: var(--font-ui); }
.choices { margin-left: 26px; }
.choices legend { padding: 0; margin-bottom: var(--s-1); color: var(--ink); }
.choice-row { display: flex; flex-wrap: wrap; gap: var(--s-2); }
.choice { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 var(--s-3); border: 1px solid var(--line-strong); border-radius: var(--r-md); color: var(--ink); cursor: pointer; font-size: var(--text-sm); }
.choice.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.choice input { margin: 0; }
.why { margin-right: auto; color: var(--muted); }
button.why { color: var(--ink); }
.result { display: grid; gap: 2px; padding-top: var(--s-2); border-top: 1px solid var(--line); }
.result-head { margin: 0; font-size: var(--text-md, 1rem); color: var(--ink); }
.result-head .faint { font-weight: 400; }
.reasons { margin: 0; color: var(--muted); }
.ink { color: var(--ink); }
.bad-text { color: var(--bad); }
</style>
