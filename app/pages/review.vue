<script setup lang="ts">
// Viewers read only; the server refuses their writes too (server/middleware/access.ts).
const editor = computed(() => canEdit(useMe().value))
// The continuity run behind a candidate is on Agent activity, which is for site admins only: nobody else gets the link.
const siteAdmin = computed(() => !!useMe().value?.user?.site_admin)
const route = useRoute()
// ?doc=<document id> / ?folder=<folder id> narrow the queue to candidates citing that document (any version) or a document in
// that Library folder (and the folders inside it). The server filters; the URL keeps the choice.
const qs = (k: string) => (typeof route.query[k] === 'string' && route.query[k] ? route.query[k] as string : undefined)
const docFilter = computed(() => qs('doc'))
const folderFilter = computed(() => qs('folder'))
// ?timeline=main|<id>: candidates that timeline sees (its own and its shared history; server/utils/timelines.ts).
const timelineFilter = computed(() => qs('timeline'))
// ?language=other: only the candidates the language banner counts (server/utils/language.ts notInLanguage, the list Re-phrase sends).
const languageFilter = computed(() => qs('language') === 'other')
// ?entity=<entity id>: the candidates on that page (naming it by any of its names, or linked to it: the rule its "Review these N"
// counts by, c200); ?entity_run=<run id>: the
// candidates one Create entity run made (its result's "Review these"). Both are shown as a chip above the queue, clearable.
const entityFilter = computed(() => qs('entity'))
const runFilter = computed(() => qs('entity_run'))
const filtered = computed(() => !!docFilter.value || !!folderFilter.value || !!timelineFilter.value || languageFilter.value || !!entityFilter.value || !!runFilter.value)
const { data: language } = useFetch('/api/language', { key: 'review-language', lazy: true })
// The run behind ?entity_run=, for its chip. Started here, before the queue is awaited, and awaited with it below: lazily loaded,
// the chip read "one Create entity run" until the answer came, which a slow server showed and the gate's probe read (c192f gate).
const runRequest = useAsyncData('review-entity-run', () => (runFilter.value ? $fetch(`/api/entity-runs/${runFilter.value}`).catch(() => null) : Promise.resolve(null)), { watch: [runFilter] })
await useTimelines()
const { branched, timelines, name: timelineName } = useTimelineNames()
const { data: pending, refresh } = await useFetch('/api/facts', { query: computed(() => ({ status: 'pending', doc: docFilter.value, folder: folderFilter.value, timeline: timelineFilter.value, language: languageFilter.value ? 'other' : undefined, entity: entityFilter.value, entity_run: runFilter.value })) })
// What the two Create entity filters are, in words: the page's name, and the run's document and instruction.
const { data: entityList } = useNuxtData<EntityListItem[]>('entities')
// A direct link (/review?entity=…) may arrive before anything loaded the list: then the page's name is read here (c192r).
const listedName = (id: string | undefined) => (entityList.value ?? []).find(e => e.id === id)?.name
const { data: fetchedEntityName } = await useAsyncData('review-entity-name', () => (entityFilter.value && !listedName(entityFilter.value)
  ? $fetch('/api/entities').then(l => l.find(e => e.id === entityFilter.value)?.name ?? null).catch(() => null)
  : Promise.resolve(null)), { watch: [entityFilter] })
const entityFilterName = computed(() => listedName(entityFilter.value) ?? fetchedEntityName.value ?? 'this entity')
const { data: filterRun } = await runRequest
const runFilterText = computed(() => {
  const r = filterRun.value
  if (!r) return 'one Create entity run'
  const who = r.results.map(x => x.entity?.name ?? x.name)
  return `Create entity${who.length ? ` for ${who.join(', ')}` : ''} on “${r.document.title ?? 'a document'}”${r.instruction ? ` (“${r.instruction}”)` : ''}`
})
const clearFilter = (k: 'entity' | 'entity_run') => navigateTo({ query: { ...route.query, [k]: undefined, fact: undefined } }, { replace: true })
// What the filters offer: documents and folders with candidates waiting (pending_facts is per document, every version).
const { data: libDocs } = useFetch('/api/documents', { key: 'review-docs', lazy: true, default: () => [] })
const { data: library } = useFetch('/api/library', { key: 'review-library', lazy: true })
const docOptions = computed(() => (libDocs.value ?? []).filter(d => d.pending_facts > 0 || d.id === docFilter.value))
const folderOptions = computed(() => (library.value?.folders ?? []).map((f) => {
  const ids = new Set([f.id, ...(library.value?.folders ?? []).filter(c => c.parent_id === f.id).map(c => c.id)])
  const parent = library.value?.folders.find(p => p.id === f.parent_id)
  return { id: f.id, path: parent ? `${parent.name} / ${f.name}` : f.name, pending: (libDocs.value ?? []).filter(d => d.folder_id && ids.has(d.folder_id)).reduce((n, d) => n + d.pending_facts, 0) }
}).filter(f => f.pending > 0 || f.id === folderFilter.value))
// Where the queue is narrowed to, in words, for the bulk menu and its confirmation ("From: …"). The server filters by document,
// folder and timeline; a timeline keeps what it sees (its own candidates and its shared history), so it reads "seen from".
const languageText = computed(() => `aren’t in ${language.value?.name ?? 'the project’s language'}`)
const scopeText = computed(() => {
  const place = [docFilter.value && `“${docOptions.value.find(d => d.id === docFilter.value)?.title ?? 'this document'}”`,
    folderFilter.value && (folderOptions.value.find(f => f.id === folderFilter.value)?.path ?? 'this folder')].filter(Boolean).join(' in ')
  return [place || 'all documents', timelineFilter.value && `seen from ${timelineName(timelineFilter.value)}`, languageFilter.value && `only candidates that ${languageText.value}`,
    entityFilter.value && `only ${entityFilterName.value}’s candidates`, runFilter.value && `only the candidates from ${runFilterText.value}`].filter(Boolean).join(', ')
})
// A pending candidate's timeline: its document's, or one set on the candidate (editors; canon is moved on Canon).
const moveError = ref('')
async function moveCandidate(id: string, to: string) {
  moveError.value = ''
  try {
    await $fetch(`/api/facts/${id}/timeline`, { method: 'POST', body: { timeline_id: to || null } })
    selectedId.value = id
    await Promise.all([refresh(), refreshTimelines()])
  } catch (e) {
    moveError.value = errorMessage(e)
  }
}
const setFilter = (k: 'doc' | 'folder' | 'timeline', v: string) => navigateTo({ query: { ...route.query, [k]: v || undefined, fact: undefined } }, { replace: true })
const { data: rejected, refresh: refreshRejected } = await useFetch('/api/facts', { query: { status: 'rejected' } })
const { data: stats } = await useFetch('/api/stats', { key: 'stats' })
const fill = useFillAction()
// Documents the AI is still reading in the background: their candidates are added to the queue when each run ends. The
// candidate on screen stays the one on screen (pinned by id before the queue reloads).
const { active: reading } = useExtractions(async () => {
  if (current.value) selectedId.value = current.value.id
  await refresh()
  refreshNuxtData('review-language')
})

// The language notice's count (key review-language) is refreshed wherever the queue is (after a decision, a reopen, new candidates),
// so the notice and the "that aren't in …" filter line never disagree until a reload.
// Decisions made on this visit. They leave the queue at once; the refresh that follows confirms it from the server.
const decided = reactive<Record<string, 'accepted' | 'rejected'>>({})
const last = ref<{ decision: 'accepted' | 'rejected' | 'added', statement: string }>()
// The confirmation is a short-lived toast above the decide bar, on every screen: a line at the top of the page would be out of
// sight whenever the page is scrolled. It takes no tap (pointer-events: none) and goes away on its own.
const lastShown = ref(false)
let lastTimer: ReturnType<typeof setTimeout> | undefined
watch(last, () => {
  lastShown.value = true
  clearTimeout(lastTimer)
  lastTimer = setTimeout(() => { lastShown.value = false }, 5000)
})
onBeforeUnmount(() => clearTimeout(lastTimer))
const tour = useTourSignal()
const all = computed(() => (pending.value ?? []).filter(f => !decided[f.id]))
// Every candidate ends up pending, canon or rejected; applying a change swaps one canon fact for another, so this sum stays the candidate count.
const total = computed(() => (stats.value ? stats.value.canon - stats.value.authored_canon + stats.value.rejected + stats.value.pending : all.value.length))
const reviewed = computed(() => Math.max(0, total.value - all.value.length))

// The AI critic's opinion is advice on a candidate, shown as an "AI note": a badge and one line why. The queue can be narrowed or
// sorted by it. A keep is no approval (c171: the critic keeps nearly everything, and many of its keeps were wrong or trivial), so it
// reads "No issue found" in a neutral tone, gets no badge in the queue and narrows no bulk accept.
type Cand = NonNullable<typeof pending.value>[number]
// A keep read before canon about its names changed is stale (it may now repeat a fact): no verdict here, like bulk accept.
const verdictOf = (f: Cand) => (f.critic?.current && !(f.critic.verdict === 'keep' && f.critic.canon_changed) ? f.critic.verdict : null)
const CRITIC_TONE = { keep: 'neutral', reject: 'bad', needs_edit: 'warn' } as const
const CRITIC_LABEL = { keep: 'No issue found', reject: 'Says reject', needs_edit: 'Says needs edit' } as const
const CRITIC_ORDER = { reject: 0, needs_edit: 1, keep: 2 } as const
const criticFilter = ref<'all' | CriticVerdict | 'none'>('all')
const criticFirst = ref(false)
const criticCount = (v: CriticVerdict | 'none') => all.value.filter(f => (verdictOf(f) ?? 'none') === v).length
const queue = computed(() => {
  const list = criticFilter.value === 'all' ? all.value : all.value.filter(f => (verdictOf(f) ?? 'none') === criticFilter.value)
  const rank = (f: Cand) => { const v = verdictOf(f); return v ? CRITIC_ORDER[v] : 3 }
  return criticFirst.value ? [...list].sort((a, b) => rank(a) - rank(b)) : list
})
// The last candidate of a filtered view was decided: show the whole queue again rather than an empty one.
watch(() => queue.value.length, (n) => { if (!n && criticFilter.value !== 'all') criticFilter.value = 'all' })
const decidedNow = computed(() => Object.values(decided))
// The header counts what the filters leave of what waits in the project. The server-side filters (document, folder, timeline) hide the
// rest from the list, so the project's total comes from the stats; the AI critic filter only narrows the list already loaded.
const waitingTotal = computed(() => (filtered.value && stats.value ? Math.max(stats.value.pending, all.value.length) : all.value.length))
const elsewhere = computed(() => Math.max(0, waitingTotal.value - all.value.length))
const filterCount = computed(() => [docFilter.value, folderFilter.value, timelineFilter.value, languageFilter.value, entityFilter.value, runFilter.value].filter(Boolean).length + (criticFilter.value === 'all' ? 0 : 1))
const queueCount = computed(() => (queue.value.length === waitingTotal.value ? `${waitingTotal.value} waiting` : `${queue.value.length} of ${waitingTotal.value} waiting`))
function clearFilters() {
  criticFilter.value = 'all'
  if (filtered.value) navigateTo({ query: { ...route.query, doc: undefined, folder: undefined, timeline: undefined, language: undefined, entity: undefined, entity_run: undefined, fact: undefined } }, { replace: true })
}
// The filters sit behind one button on every screen; they start open only while a filter is on, so the list gets the room otherwise.
const filtersOpen = ref(filterCount.value > 0)
// Wide screens: #q-filters sits at the top of .q-body, so opening Filters while the list is scrolled down brings them into view
// inside .q-body without moving the page.
watch(filtersOpen, async (o) => {
  if (!o) return
  await nextTick()
  if (qBody.value && matchMedia(WIDE).matches) qBody.value.scrollTop = 0
})

const selectedId = ref(typeof route.query.fact === 'string' ? route.query.fact : undefined)
// The guided tour opens a candidate by link while Review is already open.
watch(() => route.query.fact, (v) => { if (typeof v === 'string') selectedId.value = v })
const current = computed(() => queue.value.find(f => f.id === selectedId.value) ?? queue.value[0])
// The workbench shows while there is a candidate, and also when the filters leave none but others wait (the filters must stay reachable).
const showSplit = computed(() => !!current.value || (filtered.value && elsewhere.value > 0))
const index = computed(() => (current.value ? queue.value.indexOf(current.value) : -1))
const verified = (f: Record<string, any>) => f.evidence.some((e: any) => e.verified)
const lowConfidence = (f: Record<string, any>) => f.confidence != null && f.confidence < 0.7

type Mode = 'idle' | 'edit' | 'reject'
const mode = ref<Mode>('idle')
const form = reactive({ statement: '', subject: '', predicate: '', object: '', time_from: '', time_to: '', approximate: false, rationale: '' })
// The candidate's own story time, as the edit form opened with it: time is sent only when the person (or a suggestion) changed it.
const timeAtOpen = ref('')
const timeOf = () => JSON.stringify([form.time_from.trim(), form.time_to.trim(), form.approximate])
// Times are shown and typed in the story calendar of the candidate's timeline (its own, else the project's); the API gets
// "D<day>" (useStoryCalendar).
const calendar = useStoryCalendar(() => current.value?.timeline_id)
const timeError = (v: string) => (v.trim() && !calendar.toStory(v) ? calendar.hint() : '')
const error = ref('')
const busy = ref(false)
const evIndex = ref(0)
type BlockedReason = 'repeated' | 'fragment' | 'missing'
const blockedReason = (f: Record<string, any>): BlockedReason =>
  f.evidence.find((e: any) => !e.verified && e.blocked_reason === 'repeated')?.blocked_reason
  ?? f.evidence.find((e: any) => !e.verified && e.blocked_reason === 'fragment')?.blocked_reason
  ?? 'missing'
const BLOCKED: Record<BlockedReason, { refused: string, notice: string, badge: string }> = {
  repeated: {
    refused: 'Accept is blocked: these words appear more than once in the source.',
    notice: 'These words appear more than once in the source, so the quote can’t be tied to one place and this can’t become canon. Reject it, or select the right place in the source and use Add fact.',
    badge: 'Quote appears more than once in source',
  },
  fragment: {
    refused: 'Accept is blocked: these words appear only as a fragment and can’t be placed as a quote.',
    notice: 'These words appear in the source only as part of a sentence or word, so the quote can’t be placed and this can’t become canon. Reject it, or select the full sentence in the source and use Add fact.',
    badge: 'Quote is only a fragment in source',
  },
  missing: {
    refused: 'Accept is blocked: this quote isn’t in the source word for word.',
    notice: 'The AI quoted a sentence that isn’t in the source, so this can’t become canon. Reject it. If the fact is true, select the real sentence in the source and use Add fact.',
    badge: 'Quote not found in source',
  },
}
const isBlockedError = computed(() => Object.values(BLOCKED).some(b => b.refused === error.value))
// An Enter that confirms an IME composition (Japanese, Chinese, Korean…) is not a decision.
const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229
// Same breakpoint as the CSS that hides the key hints: touch or narrow screens get buttons only.
const NO_KEYS = '(hover: none), (max-width: 900px)'

// Every move to another candidate starts clean: no half-typed reason carries over.
watch(() => current.value?.id, () => {
  mode.value = 'idle'
  error.value = ''
  evIndex.value = 0
})

const panel = ref<HTMLElement>()
const firstField = ref<HTMLInputElement | HTMLTextAreaElement>()
// Narrow screens: From / Until / Roughly / Note sit behind "Time and note" so the first four fields fit the card without scrolling;
// wide screens always show them. A time that does not parse opens them (its message must be seen).
const moreFields = ref(false)
const optionalOpen = computed(() => moreFields.value || !!timeError(form.time_from) || !!timeError(form.time_to))
const timeSummary = computed(() => [form.time_from.trim(), form.time_to.trim() && `until ${form.time_to.trim()}`, form.approximate && 'roughly', form.rationale.trim() && 'note'].filter(Boolean).join(' · '))
async function toggleMore() {
  moreFields.value = !optionalOpen.value
  await nextTick()
  if (moreFields.value) reveal(panel.value?.querySelector('.optional'))
}
const shownTime = (t: ReturnType<typeof splitTimeLabel>) => ({ ...t, from: calendar.label(t.from), to: calendar.label(t.to) })
// What open() put in the time boxes, as stored labels (the candidate's own time, and what was put: its own or a suggestion's) and as
// shown. When the calendar changes in another tab (409 CALENDAR_CHANGED), boxes still showing what open() put are re-labelled in the
// new calendar; anything the person typed stays exactly as typed.
let opened = { own: splitTimeLabel(''), put: splitTimeLabel(''), shown: { from: '', to: '' } }
function relabelOpened() {
  const shown = { from: calendar.label(opened.put.from), to: calendar.label(opened.put.to) }
  if (form.time_from === opened.shown.from) form.time_from = shown.from
  if (form.time_to === opened.shown.to) form.time_to = shown.to
  opened.shown = shown
  const own = shownTime(opened.own)
  timeAtOpen.value = JSON.stringify([own.from.trim(), own.to.trim(), own.approximate])
}
// prefill: the AI critic's suggested edit, put in the form for the person to read, change and save (or cancel).
async function open(m: Mode, prefill?: CriticSuggestion | null) {
  const f = current.value
  if (!f || busy.value) return
  if (m === 'edit' && !verified(f)) {
    error.value = BLOCKED[blockedReason(f)].refused
    return
  }
  error.value = ''
  pubExtra.value = []
  ackPublished.value = false
  const own = splitTimeLabel(f.time_label)
  const t = shownTime(own)
  // A detail ("wound_location_is") shows its answer in the third box; whatever is typed there is saved as the answer.
  const answer = (predicate: string, object: string | null | undefined) => object || (isDetailPredicate(predicate) ? f.value ?? '' : '')
  Object.assign(form, { statement: f.statement, subject: f.subject, predicate: f.predicate, object: answer(f.predicate, f.object), time_from: t.from, time_to: t.to, approximate: t.approximate, rationale: '' })
  timeAtOpen.value = timeOf()
  if (prefill) {
    const s = prefill.time === undefined ? t : shownTime(splitTimeLabel(prefill.time))
    Object.assign(form, { statement: prefill.statement, subject: prefill.subject, predicate: prefill.predicate, object: answer(prefill.predicate, prefill.object), time_from: s.from, time_to: s.to, approximate: s.approximate, rationale: 'AI critic suggestion' })
  }
  opened = { own, put: prefill && prefill.time !== undefined ? splitTimeLabel(prefill.time) : own, shown: { from: form.time_from, to: form.time_to } }
  moreFields.value = false
  mode.value = m
  await nextTick()
  fitText(firstField.value)
  measurePin()
  await nextTick() // a card taller than the window stops being sticky before the form is brought into view
  // preventScroll: the browser's own scroll-to-focus ignores the decide bar; reveal() keeps the form clear of it.
  firstField.value?.focus({ preventScroll: true })
  reveal(panel.value?.querySelector('form.decision'))
}
// The page scrolls the candidate and source. What can sit on top of what a person is reading: the phone top bar (sticky, under 900px), the bottom
// nav (phones) and the decide bar (sticky at the foot of the window while the candidate is on screen).
const topInset = () => {
  const bar = document.querySelector('.topbar')
  return bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect().bottom : 0
}
const bottomInset = () => {
  const nav = document.querySelector('.bottom-nav')
  const navTop = nav && nav.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight
  const bar = panel.value?.querySelector<HTMLElement>('.decide-bar')
  return innerHeight - navTop + (bar?.offsetHeight ?? 0)
}
// Scroll the page just enough that `el` sits clear of the top bar and the decide bar: all of it if it fits, else from its top.
function reveal(el?: Element | null) {
  if (!el) return
  const r = el.getBoundingClientRect()
  const top = topInset() + 8
  const limit = innerHeight - bottomInset() - 8
  if (r.bottom > limit) window.scrollBy({ top: r.height <= limit - top ? r.bottom - limit : r.top - top, behavior: 'instant' })
  else if (r.top < top) window.scrollBy({ top: r.top - top, behavior: 'instant' })
}
const WIDE = '(min-width: 1101px)'
// Wide screens: while the card fits in the window it is sticky (CSS, .pin), so the source can be read under it with the quote
// and the buttons still on screen (the queue scrolls in its own pane beside it). A card taller than the window (a form open, a
// long note) scrolls with the page and never gets a scroll of its own. --src-top keeps the source's sticky header under a pinned card.
const pin = ref(false)
const cardH = ref(0)
function measurePin() {
  const el = panel.value
  cardH.value = el?.offsetHeight ?? 0
  // Pinned only while the card and the source's sticky header (which sits under it) both fit the window; else the page scrolls it.
  const head = document.querySelector('.source-head')?.getBoundingClientRect().height ?? 0
  pin.value = !!el && matchMedia(WIDE).matches && el.offsetHeight + head + 48 <= innerHeight
}
// Wide screens: keep the right-hand queue panel fitted inside the visible window both at scrollY = 0 (below the page header) and
// once stuck at top: var(--s-4), so its bottom edge, rounded corners and last rows never hang past the fold.
const queuePanel = ref<HTMLElement>()
const qBody = ref<HTMLElement>()
let lastQueueTop: number | null = null
function measureQueueTop() {
  const el = queuePanel.value
  if (!el) return
  if (!matchMedia(WIDE).matches) {
    if (lastQueueTop !== null) {
      el.style.removeProperty('--q-top')
      lastQueueTop = null
    }
    return
  }
  const top = Math.max(16, Math.round(el.getBoundingClientRect().top))
  if (top !== lastQueueTop) {
    el.style.setProperty('--q-top', `${top}px`)
    lastQueueTop = top
  }
}
let pickedByClick = false
let keepRowVisible = true
// Wide screens: .q-body is the queue's own scroller. Bring the open candidate's row into its visible area by changing ONLY
// qBody.scrollTop (never scrollIntoView, which moves the page too) by the least needed.
function revealRow() {
  const box = qBody.value
  if (!box || !matchMedia(WIDE).matches) return
  const row = box.querySelector<HTMLElement>('.queue-item[aria-current="true"]')
  if (!row) return
  const br = box.getBoundingClientRect()
  const rr = row.getBoundingClientRect()
  const top = Math.max(br.top, 0)
  const bottom = Math.min(br.bottom, innerHeight)
  if (rr.top < top) box.scrollTop += Math.floor(rr.top - top)
  else if (rr.bottom > bottom) box.scrollTop += Math.ceil(rr.bottom - bottom)
}
function onRowLeft() {
  if (keepRowVisible) revealRow()
}
const pinSizes = import.meta.client ? new ResizeObserver(measurePin) : undefined
watch(panel, (el, old) => {
  if (old) pinSizes?.unobserve(old)
  if (el) pinSizes?.observe(el)
  measurePin()
}, { flush: 'post' })
watch([queuePanel, language, reading, entityFilter, runFilter, showSplit], () => nextTick(measureQueueTop), { flush: 'post' })
// The statement box grows with its text, so it never scrolls inside the card.
const fitText = (el?: Element | null) => {
  if (!(el instanceof HTMLTextAreaElement)) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px` // scrollHeight has no border
}
const refit = () => { fitText(panel.value?.querySelector('form.decision textarea')); measurePin(); measureQueueTop() }
onMounted(() => {
  window.addEventListener('resize', refit)
  window.addEventListener('scroll', measureQueueTop, { passive: true })
  measureQueueTop()
  nextTick(revealRow)
})
onBeforeUnmount(() => { window.removeEventListener('resize', refit); window.removeEventListener('scroll', measureQueueTop); pinSizes?.disconnect() })
// The source's context steps (PassageReader keeps them for the cited passage): Show less sits in the source's sticky header, and
// folding the source brings its top back into the window instead of leaving the page somewhere below it.
const sourceSteps = ref(0)
async function lessSource() {
  sourceSteps.value = 0
  await nextTick()
  const top = document.querySelector('.reader-panel')?.getBoundingClientRect().top
  if (top != null && top < topInset()) window.scrollBy({ top: top - topInset() - 8, behavior: 'instant' })
}
// A candidate just opened (a row, J/K, a decision): the card's top must be on screen below the top bar. Only a card whose top is
// off the window moves the page; one already in view stays where it is.
function showCard() {
  const el = panel.value
  if (!el) return
  const t = el.getBoundingClientRect().top
  if (t < topInset() || t > innerHeight - 120) window.scrollBy({ top: t - topInset() - 12, behavior: 'instant' })
}
function cancel() {
  mode.value = 'idle'
  error.value = ''
  pubExtra.value = []
  ackPublished.value = false
  panel.value?.focus({ preventScroll: true })
}
// Esc cancels; Enter in the statement box saves instead of adding a line break. Keys that belong to an IME composition do neither.
function formKey(e: KeyboardEvent) {
  if (composing(e)) return
  if (pressed(e, 'review.cancel')) cancel()
  else if (pressed(e, 'review.submit') && e.target instanceof HTMLTextAreaElement) e.target.form?.requestSubmit()
  else return
  e.preventDefault()
}

function move(step: number) {
  const next = queue.value[index.value + step]
  if (!next) return
  // The slice stays "first N rows plus the open one": K and J move the open row without growing N, except J stepping off row N itself.
  if (step > 0 && index.value + 1 === shownN.value) shownN.value++
  selectedId.value = next.id
  // J/K are a row tap's twin: the card is brought into view and takes focus.
  nextTick(bringCard)
}
// A row: opens its candidate, brings the card's top into view (below the top bar) and focuses it; a click on the open row does the
// last two alone. A row the person clicked is already visible in the list, so do not move .q-body.
async function pick(id: string) {
  keepRowVisible = false
  if (id !== current.value?.id) {
    pickedByClick = true
    selectedId.value = id
    await nextTick()
    pickedByClick = false
  }
  bringCard()
}
function bringCard() {
  showCard()
  panel.value?.focus({ preventScroll: true })
}
// Is the card on the window at all? (A/E/R with the card out of sight only bring it back: a person must see the quote they decide on.)
const cardOffScreen = () => {
  const r = panel.value?.getBoundingClientRect()
  return !r || r.bottom <= topInset() || r.top >= innerHeight
}

// Published canon contradictions:
// - in idle mode, shown BEFORE clicking Accept (from /api/facts) or after a 409 CONTRADICTS_PUBLISHED;
// - in edit mode, the pre-edit clash is hidden so the person can edit it away without ticking a stale box first; the
//   server's answer decides, and the warning shows again only if the edited version still clashes (cleared on further edits).
const pubExtra = ref<Record<string, any>[]>([])
const ackPublished = ref(false)
watch(() => current.value?.id, () => { pubExtra.value = []; ackPublished.value = false })
watch(() => [form.statement, form.subject, form.predicate, form.object, form.time_from, form.time_to, form.approximate], () => {
  if (mode.value === 'edit' && pubExtra.value.length) {
    pubExtra.value = []
    ackPublished.value = false
    error.value = ''
  }
})
const pubHits = computed<Record<string, any>[]>(() => (
  mode.value === 'edit'
    ? pubExtra.value
    : (pubExtra.value.length ? pubExtra.value : (current.value?.published_contradictions ?? []))
))

async function decide(decision: 'accept' | 'correct_and_accept' | 'reject') {
  const f = current.value
  if (!f || busy.value) return
  if (decision !== 'reject' && !verified(f)) {
    error.value = BLOCKED[blockedReason(f)].refused
    return
  }
  if (decision === 'reject' && !form.rationale.trim()) {
    error.value = 'Say why it is rejected.'
    return
  }
  const retimed = decision === 'correct_and_accept' && timeOf() !== timeAtOpen.value
  if (retimed && (timeError(form.time_from) || timeError(form.time_to))) {
    error.value = timeError(form.time_from) || timeError(form.time_to)
    return
  }
  const i = queue.value.indexOf(f)
  busy.value = true
  error.value = ''
  try {
    await $fetch(`/api/facts/${f.id}/review`, {
      method: 'POST',
      body: {
        decision,
        rationale: mode.value === 'idle' ? undefined : form.rationale,
        corrected: decision === 'correct_and_accept'
          ? { statement: form.statement, subject: form.subject, predicate: form.predicate, object: form.object,
              ...(retimed && { time_from: calendar.toStory(form.time_from) ?? '', time_to: calendar.toStory(form.time_to) ?? '', precision: form.approximate ? 'approximate' : 'exact' }) }
          : undefined,
        // The calendar these times were read with (the candidate's timeline's): a calendar changed meanwhile, or the candidate
        // moved to another timeline, is refused (409 CALENDAR_CHANGED), nothing decided.
        calendar_version: retimed ? calendar.version() : undefined,
        timeline_id: retimed ? f.timeline_id : undefined,
        ...(decision !== 'reject' && ackPublished.value && pubHits.value.length ? { acknowledge_published: [...new Set(pubHits.value.map(h => h.published_fact_id))] } : {}),
      },
    })
  } catch (e: any) {
    if ((e?.data?.statusMessage ?? e?.data?.data?.code) === 'CONTRADICTS_PUBLISHED' && Array.isArray(e?.data?.data?.contradictions)) {
      pubExtra.value = e.data.data.contradictions
      ackPublished.value = false
    }
    const changed = await calendar.changed(e)
    if (changed) {
      await refresh() // the candidate may be on another timeline now
      relabelOpened()
      moreFields.value = true // the times are where the person checks them
    }
    error.value = changed ?? errorMessage(e)
    return
  } finally {
    busy.value = false
  }
  // If the user moved to another candidate while the request ran, keep their choice; otherwise advance from the decided one.
  const stayed = current.value?.id === f.id
  const next = queue.value[i + 1] ?? queue.value[i - 1]
  decided[f.id] = decision === 'reject' ? 'rejected' : 'accepted'
  last.value = { decision: decided[f.id]!, statement: decision === 'correct_and_accept' ? form.statement : f.statement }
  if (stayed) selectedId.value = next?.id
  tour.value = { did: decided[f.id]!, id: f.id }
  mode.value = 'idle'
  panel.value?.focus({ preventScroll: true })
  // Not awaited: a newer refresh cancels an older one, and a cancelled refresh never settles.
  refresh()
  refreshRejected()
  refreshNuxtData(['stats', 'review-language'])
  if (decision !== 'reject') refreshEntities() // a new canon name gets its page; mentions link it
}

// The kind of a candidate in plain words (c192): never the stored kind ("sentence", "character"). FactSummary shows the badge,
// so the card passes it a copy whose kind is this word and whose statement is already the fact in plain words (c191's factText,
// worked out from the real kind: "Thomas says: …", "Thomas’s age at Day 3: 27"; the copy's predicate is blanked so FactSummary
// doesn't read it again). The decision still goes out with the candidate itself.
const KIND_WORDS: Record<string, string> = { character: 'About a character', location: 'Place', relationship: 'Relationship', event: 'Event', rule: 'World rule', claim: 'Claim', sentence: 'Statement' }
function kindWord(f: Record<string, any>) {
  if (f.kind === 'claim') return 'Claim' // its speaker is in the plain text ("Thomas says: …"), never printed twice
  const a = attributeOf(f as { kind: string, predicate: string })
  if (a) return a.key === 'location_at' ? 'Where they are' : 'Who they are'
  if (f.kind === 'character' && isDetailPredicate(f.predicate)) return 'Who they are'
  return KIND_WORDS[f.kind] ?? f.kind
}
const plain = useFactText()
const shownFact = computed(() => (current.value
  ? { ...current.value, kind: kindWord(current.value), statement: plain(current.value as FactTextInput), predicate: '' }
  : null))
// The critic's suggestion in plain words (c192r): factText on the candidate with the suggestion's fields, never an arrow or a
// snake_case predicate. Its time is said apart only when it differs and the text doesn't already carry it (an attribute does).
const suggestion = computed(() => {
  const f = current.value
  const s = f?.critic?.suggestion
  if (!f || !s) return null
  const merged = { ...f, ...s, time_label: s.time ?? null } as FactTextInput
  const timeChanged = (s.time ?? null) !== f.time_label
  return { text: plain(merged), time: timeChanged && !(attributeOf(merged) && s.time) ? (calendar.label(s.time) ?? 'no time') : '' }
})
const { standing: sourceLabel } = useDocumentTypes()
const sourceType = (f: Record<string, any>) => {
  const ev = f.evidence.find((x: any) => x.verified) ?? f.evidence[0]
  return ev?.source?.type ? sourceLabel({ ...ev.source, kind: ev.document_kind }) : ''
}
// Where a candidate came from: its document and version ("Dallanma noktası · v2"), the verified citation first.
// The document a row's source line names, by id (two documents may share a title and version).
const srcDocOf = (f: Record<string, any>) => (f.evidence.find((x: any) => x.verified) ?? f.evidence[0])?.document_id ?? ''
const srcOf = (f: Record<string, any>) => {
  const e = f.evidence.find((x: any) => x.verified) ?? f.evidence[0]
  return e ? `${e.document_title} · v${e.document_version}` : ''
}
// A person sends a rejected candidate back to the queue (an automatic rejection after a newer version, or anyone's).
const reopening = ref<string>()
const reopenError = reactive<Record<string, string>>({})
async function reopen(f: { id: string }) {
  reopening.value = f.id
  delete reopenError[f.id]
  try {
    await $fetch(`/api/facts/${f.id}/reopen`, { method: 'POST', body: {} })
    delete decided[f.id]
    await Promise.all([refresh(), refreshRejected()])
    refreshNuxtData(['stats', 'review-language'])
  } catch (e) {
    reopenError[f.id] = errorMessage(e)
  } finally {
    reopening.value = undefined
  }
}

// Accept every verified candidate without a current AI flag still waiting, as one informed decision: the sheet lists each one
// (statement and source) before anything happens. Blocked candidates (quote not in the source) and AI-flagged ones (reject or
// needs edit) are never in the list; the server re-checks each.
const verifiedLeft = computed(() => all.value.filter(verified))
// Keeps still narrow nothing (c171); current AI flags (reject or needs edit) and candidates contradicting published canon
// stay out of every bulk accept (c221, published lock).
const bulkFlagged = computed(() => verifiedLeft.value.filter(f => criticFlag(f.critic)))
const bulkPublished = computed(() => verifiedLeft.value.filter(f => !criticFlag(f.critic) && (f.published_contradictions?.length ?? 0) > 0))
const bulkReady = computed(() => verifiedLeft.value.filter(f => !criticFlag(f.critic) && !(f.published_contradictions?.length)))
const bulkList = () => bulkReady.value
const bulkOpen = ref(false)
const bulkBusy = ref(false)
const bulkError = ref('')
const bulkShown = ref<typeof verifiedLeft.value>([])
// Candidates the person unticked in the sheet: they are not sent, so they stay in the queue. Everything starts ticked.
const bulkOff = reactive(new Set<string>())
const bulkSel = computed(() => bulkShown.value.filter(f => !bulkOff.has(f.id)))
// Candidates the server refused because they changed after the sheet opened; they stay in the queue for a one-by-one look.
const bulkChanged = ref<typeof verifiedLeft.value>([])
const citeEv = (f: Record<string, any>) => f.evidence.find((x: any) => x.verified)
const cite = (f: Record<string, any>) => {
  const e = citeEv(f)
  return e ? `${e.document_title}${e.start_ms != null ? `, at ${clockMs(e.start_ms)}` : e.start_line ? `, line ${e.start_line}` : ''}` : ''
}
// Merge decisions that rename names on accept, as the single review shows them; counted once per name.
const bulkBlocked = computed(() => all.value.length - verifiedLeft.value.length)
const bulkMapped = computed(() => new Set(bulkSel.value.flatMap(f => f.identity.map(i => `${i.from}\u0000${i.to}`))).size)
// What stays waiting after this decision, in one muted line: verified candidates unticked or not in the set, AI-flagged ones,
// blocked ones, and (with a document, folder or timeline filter) what the filter hides.
const bulkStays = computed(() => {
  const parts: { n: number, one: string, many?: string }[] = [
    { n: Math.max(0, bulkReady.value.length - bulkSel.value.length), one: 'other verified candidate' },
    { n: bulkFlagged.value.length, one: 'candidate the AI flagged', many: 'candidates the AI flagged' },
    { n: bulkPublished.value.length, one: 'candidate that contradicts published canon', many: 'candidates that contradict published canon' },
    { n: bulkBlocked.value, one: 'blocked candidate' },
  ].filter(p => p.n > 0)
  const labels = parts.map(p => counted(p.n, p.one, p.many))
  const joined = labels.length > 2 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels.join(' and ')
  const line = parts.length ? `${joined} ${parts.length === 1 && parts[0]!.n === 1 ? 'stays' : 'stay'} waiting.` : ''
  return [line, elsewhere.value ? `${elsewhere.value} more ${elsewhere.value === 1 ? 'is' : 'are'} waiting outside this filter.` : ''].filter(Boolean).join(' ')
})
// "Bulk accept…": verified candidates with no current AI flag, as a menu item. It comes from the document/folder/timeline-filtered
// list; the AI note filter and the sort never narrow it.
const bulkChoices = computed(() => {
  const v = bulkReady.value.length
  if (!v) return []
  const rej = bulkFlagged.value.filter(f => criticFlag(f.critic) === 'reject').length
  const edit = bulkFlagged.value.length - rej
  const flagged = [rej && counted(rej, 'marked Reject', 'marked Reject'), edit && counted(edit, 'marked Edit', 'marked Edit')].filter(Boolean)
  const note = flagged.length ? ` ${flagged.join(' and ')} by the AI ${bulkFlagged.value.length === 1 ? 'stays' : 'stay'} for you to decide one by one.` : ''
  const pubNote = bulkPublished.value.length ? ` ${counted(bulkPublished.value.length, 'candidate contradicting published canon', 'candidates contradicting published canon')} ${bulkPublished.value.length === 1 ? 'stays' : 'stay'} for one-by-one review.` : ''
  return [{ n: v, title: `Accept ${counted(v, 'candidate')} with verified quotes…`, sub: `Each quote was found word for word in its source.${note}${pubNote}` }]
})
// The menu opens over the list (absolute, under the button's row), so it never pushes rows around or gets cut by the panel.
const bulkMenu = ref(false)
function closeBulkMenu(refocus = false) {
  bulkMenu.value = false
  if (refocus) document.querySelector<HTMLElement>('.q-bulk-btn')?.focus()
}
const bulkOutside = (e: Event) => { if (!(e.target instanceof Element && e.target.closest('.q-bulk-part'))) closeBulkMenu() }
const bulkMenuEl = ref<HTMLElement>()
watch(bulkMenu, async (o) => {
  document[o ? 'addEventListener' : 'removeEventListener']('pointerdown', bulkOutside)
  if (!o) return
  await nextTick()
  const menu = bulkMenuEl.value
  if (menu) {
    if (!matchMedia(WIDE).matches) menu.scrollIntoView({ block: 'nearest' })
    else {
      // Wide screens: .queue is sticky, so scrollIntoView on a child can jump the page; only nudge the page if the menu
      // overflows the window while .queue still has room to move up toward its sticky top.
      const r = menu.getBoundingClientRect()
      const qTop = queuePanel.value?.getBoundingClientRect().top ?? 0
      const room = Math.max(0, qTop - 16)
      if (r.bottom > innerHeight && room > 0) window.scrollBy({ top: Math.min(r.bottom - innerHeight + 8, room), behavior: 'instant' })
    }
    menu.querySelector('button')?.focus({ preventScroll: true })
  }
})
watch(() => bulkChoices.value.length, (n) => { if (!n) closeBulkMenu() })
onBeforeUnmount(() => document.removeEventListener('pointerdown', bulkOutside))
function openBulk() {
  bulkShown.value = bulkList()
  bulkOff.clear()
  bulkChanged.value = []
  bulkError.value = ''
  bulkOpen.value = !!bulkShown.value.length
}
function pickBulk() {
  closeBulkMenu()
  openBulk()
}
// The tour opens the sheet with ?bulk=1; the person still reads the list and confirms.
watch(() => route.query.bulk, (v) => {
  if (v !== '1' || !editor.value) return
  openBulk()
  navigateTo({ query: { ...route.query, bulk: undefined } }, { replace: true })
})
onMounted(() => { if (route.query.bulk === '1' && editor.value) openBulk() })
// Ctrl/⌘+Enter on a ticked row sends the sheet: the rows sit outside the dialog's footer form, so the app-wide shortcut can't find it.
function bulkKey(e: KeyboardEvent) {
  if (!pressed(e, 'form.send') || composing(e)) return
  e.preventDefault()
  acceptAll()
}
async function acceptAll() {
  if (bulkBusy.value || !bulkSel.value.length) return
  bulkBusy.value = true
  bulkError.value = ''
  try {
    // Each candidate goes with the fingerprint of what this sheet shows; the server refuses the lot if any of them changed.
    const items = bulkSel.value.map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) }))
    // The server takes at most BULK_MAX per request: send the confirmed list in order, batch by batch. A batch that finds
    // a changed candidate stops here (earlier batches stay accepted) and the changed ones are shown again below.
    const r = { accepted: [] as string[], skipped: [] as unknown[] }
    for (let i = 0; i < items.length; i += BULK_MAX) {
      const part = await $fetch('/api/facts/accept-verified', { method: 'POST', body: { items: items.slice(i, i + BULK_MAX) } })
      for (const id of part.accepted) decided[id] = 'accepted'
      r.accepted.push(...part.accepted)
      r.skipped.push(...part.skipped)
    }
    last.value = { decision: 'accepted', statement: `${counted(r.accepted.length, 'candidate')}${r.skipped.length ? ` · ${r.skipped.length} skipped (already decided, quote not found or flagged by the AI)` : ''}` }
    tour.value = { did: 'bulk' }
    bulkOpen.value = false
  } catch (e) {
    const changed: string[] | undefined = (e as { data?: { data?: { changed?: string[] } } }).data?.data?.changed
    if (changed?.length) {
      // Nothing was accepted. Show the fresh list without the changed ones; the person reads it and confirms again.
      await refresh()
      bulkChanged.value = bulkShown.value.filter(f => changed.includes(f.id))
      bulkShown.value = bulkList().filter(f => !changed.includes(f.id))
    } else bulkError.value = errorMessage(e)
    return
  } finally {
    bulkBusy.value = false
  }
  if (!current.value || decided[current.value.id]) selectedId.value = queue.value[0]?.id
  refresh()
  refreshNuxtData(['stats', 'review-language'])
  refreshEntities()
}

// Ask the AI critic: one candidate, or every verified one in the queue without a current opinion. It writes opinions only.
const criticBusy = ref(false)
const criticNote = ref('')
const unread = computed(() => verifiedLeft.value.filter(f => !f.critic?.current || f.critic.canon_changed))
async function askCritic(ids: string[]) {
  if (criticBusy.value || !ids.length) return
  criticBusy.value = true
  criticNote.value = ''
  try {
    const r = await $fetch('/api/facts/critic', { method: 'POST', body: { ids } })
    criticNote.value = r.opinions ? `The AI wrote ${counted(r.opinions, 'note')}${r.left ? `; ${r.left} more next time` : ''}.` : 'The AI had no note on this.'
    await refresh()
  } catch (e) {
    criticNote.value = errorMessage(e)
  } finally {
    criticBusy.value = false
  }
}

// Keyboard triage (desktop). Each key is one explicit decision; held keys don't repeat, and typing in a field never triggers one.
function onKey(e: KeyboardEvent) {
  if (!editor.value || e.ctrlKey || e.metaKey || e.altKey || composing(e) || mode.value !== 'idle' || matchMedia(NO_KEYS).matches) return
  if (bulkOpen.value || (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable], .sidebar, .topbar, dialog'))) return
  if (pressed(e, 'review.next')) move(1)
  else if (pressed(e, 'review.prev')) move(-1)
  else if (e.repeat) return
  else if ((['review.accept', 'review.edit', 'review.reject'] as const).some(k => pressed(e, k)) && cardOffScreen()) bringCard()
  else if (pressed(e, 'review.accept')) decide('accept')
  else if (pressed(e, 'review.edit')) open('edit')
  else if (pressed(e, 'review.reject')) open('reject')
  else return
  e.preventDefault()
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

// The queue shows its first PAGE rows and "Show 30 more" adds more. The open candidate's row is always
// there, even past the slice. Numbers are positions in the whole queue.
const PAGE = 30
const shownN = ref(PAGE)
// A row whose document is the one of the row above leaves its source line out (the list is denser).
const rows = computed(() => {
  const shown = queue.value.map((f, i) => ({ f, n: i + 1 })).filter(r => r.n <= shownN.value || r.f.id === current.value?.id)
  return shown.map((r, i) => ({ ...r, same: i > 0 && !!srcDocOf(r.f) && srcDocOf(r.f) === srcDocOf(shown[i - 1]!.f) }))
})
const hidden = computed(() => queue.value.length - rows.value.length)
// Show 30 more always adds 30 rows: when the open candidate's row was already shown past the slice and the new slice reaches it,
// the slice grows by one more.
function showMoreRows() {
  const open = index.value + 1
  shownN.value += PAGE + (open > shownN.value && open <= shownN.value + PAGE ? 1 : 0)
}
watch([criticFilter, criticFirst, docFilter, folderFilter, timelineFilter, languageFilter, entityFilter, runFilter], async () => {
  shownN.value = PAGE
  keepRowVisible = true
  await nextTick()
  revealRow()
})

// A new selection shows its card from the top, below the top bar (the page scrolls only when the top is off the window), and on
// wide screens brings the open row into view inside .q-body (except when the person just clicked that visible row).
watch(() => [current.value?.id, index.value] as const, async ([id, idx], [wasId, wasIdx]) => {
  if (!id) return
  const clicked = pickedByClick
  pickedByClick = false
  if (!clicked) keepRowVisible = true
  await nextTick()
  if (wasId && id !== wasId) showCard()
  if (!clicked && (id !== wasId || idx !== wasIdx)) revealRow()
}, { flush: 'post' })

// A fact or note added from the source panel: a fact sent to review joins the queue; one added to canon shows on top.
function sourceSaved(kind: 'fact' | 'note', r: Record<string, any>) {
  if (kind === 'note') return
  last.value = { decision: r.to === 'canon' ? 'accepted' : 'added', statement: r.statement }
  refresh()
  refreshNuxtData(['stats', 'review-language'])
  if (r.to === 'canon') refreshEntities()
}

// Source passage for the split view.
const source = computed(() => current.value?.evidence[evIndex.value] ?? current.value?.evidence[0])
const docId = computed(() => source.value?.document_id as string | undefined)
// Another candidate (or another citation of it) reads at the clamped view, whatever the last one was widened to.
watch(() => [current.value?.id, source.value?.document_id, source.value?.passage_id], () => { sourceSteps.value = 0 })
// The source's sticky header changes height with its buttons (Show less, several sources): the card's pin is judged again.
watch([sourceSteps, () => current.value?.evidence.length], () => nextTick(measurePin))
// useRequestFetch forwards the session cookie during SSR; a bare $fetch there is signed out and the panel would hydrate empty.
const reqFetch = useRequestFetch()
const { data: doc } = await useAsyncData('review-source', () => (docId.value ? reqFetch(`/api/documents/${docId.value}`) : Promise.resolve(null)), { watch: [docId] })
const docReady = computed(() => doc.value && doc.value.id === docId.value ? doc.value : null)
</script>

<template>
  <UiPageHeader title="Review queue">
    The AI proposes; you decide. Nothing becomes canon until you accept it, and a quote that isn't in the source word for word can't be accepted.
    <template v-if="total && !filtered" #actions>
      <div class="progress" role="status">
        <div class="progress-label">
          <b>{{ reviewed }} of {{ total }} reviewed</b>
          <span class="faint">{{ all.length }} left</span>
        </div>
        <div class="progress-bar" aria-hidden="true"><span :style="{ width: `${(reviewed / total) * 100}%` }" /></div>
      </div>
    </template>
  </UiPageHeader>
  <!-- One notice at a time is mounted (it calls useWallet): here while no candidate is open, else inside .split, where the grid puts it
       above the candidate on a wide screen and under it on a phone, so a decision button stays on the first screen. -->
  <AiBlockedNotice v-if="!showSplit" feature="AI extraction and AI notes" />
  <LanguageNotice v-if="!docFilter && !folderFilter && !timelineFilter" @changed="refresh()" />

  <div v-if="entityFilter || runFilter" class="filter-chips" data-test="filter-chips">
    <span v-if="runFilter" class="filter-chip"><span>Only the candidates from {{ runFilterText }}</span><button type="button" class="chip-x" aria-label="Clear this filter" @click="clearFilter('entity_run')"><UiIcon name="close" :size="14" /></button></span>
    <span v-if="entityFilter" class="filter-chip"><span>Only {{ entityFilterName }}’s candidates</span><button type="button" class="chip-x" aria-label="Clear this filter" @click="clearFilter('entity')"><UiIcon name="close" :size="14" /></button></span>
  </div>

  <p class="last" :class="{ gone: !lastShown }" aria-live="polite">
    <template v-if="last">
      <UiBadge :tone="last.decision === 'accepted' ? 'accent' : last.decision === 'added' ? 'pencil' : 'bad'">{{ last.decision === 'accepted' ? 'Accepted into canon' : last.decision === 'added' ? 'Added to the queue' : 'Rejected' }}</UiBadge>
      <span class="last-text">{{ last.statement }}</span>
    </template>
  </p>

  <p v-if="reading.length" class="notice info reading" role="status">
    <span class="spinner" aria-hidden="true" />{{ counted(reading.length, 'document') }} still being read; new candidates appear here.
  </p>

  <UiPanel v-if="!showSplit">
    <UiEmptyState :title="reviewed ? 'Queue done' : 'Nothing waiting for review'" :icon="reviewed ? 'check' : 'review'">
      <template v-if="decidedNow.length">You decided {{ decidedNow.length }} {{ decidedNow.length === 1 ? 'candidate' : 'candidates' }} on this visit: {{ decidedNow.filter(d => d === 'accepted').length }} accepted, {{ decidedNow.filter(d => d === 'rejected').length }} rejected.</template>
      <template v-else-if="reviewed">All {{ reviewed }} candidates have a decision.</template>
      <template v-else-if="stillReading(stats)">Candidates appear here as soon as the AI finishes reading.</template>
      <template v-else-if="stats?.documents">No candidates were proposed from this project’s sources. Select words in a source to add a fact, or send one here for someone to review.</template>
      <template v-else>Add sources on Home and the AI’s candidates show up here. You can also select text in a source and send a fact here for someone to review.</template>
      <template v-if="reviewed || decidedNow.length || stats?.canon" #actions>
        <UiButton variant="primary" to="/canon" icon="canon">Browse canon</UiButton>
        <UiButton to="/conflicts" icon="conflicts">Check conflicts</UiButton>
      </template>
      <template v-else #actions>
        <UiButton variant="primary" :icon="fill.icon" :to="fill.to">{{ fill.label }}</UiButton>
      </template>
    </UiEmptyState>
  </UiPanel>

  <div v-else class="split">
    <div class="main-col" :style="pin ? { '--src-top': `${cardH + 32}px` } : undefined">
    <section v-if="current" ref="panel" class="panel candidate" :class="{ pin }" data-tour="candidate" :data-fact="current.id" tabindex="-1" :aria-label="`Candidate ${index + 1} of ${queue.length}`">
      <header class="cand-head">
        <span class="cand-pos">Candidate {{ index + 1 }} <span class="faint">of {{ queue.length }}</span></span>
        <div class="row">
          <UiBadge tone="pencil" data-test="waiting" title="A candidate: not canon until someone accepts it.">Waiting for review</UiBadge>
          <UiBadge v-if="current.agent_name" tone="accent" :title="`Proposed over MCP with the API token “${current.agent_name}”. Not canon until you accept it.`">
            Agent proposal
          </UiBadge>
          <UiBadge v-if="current.confidence != null" :tone="lowConfidence(current) ? 'warn' : 'neutral'" :title="lowConfidence(current) ? 'Low model confidence: read the source closely' : 'Model confidence'">
            {{ percent(current.confidence) }} confidence
          </UiBadge>
          <!-- No "No AI note yet" line until a note is asked for (c192f): the action stays here, one tap away. -->
          <button v-if="!current.critic && editor && verified(current)" type="button" class="linklike small ask-note" data-test="ask-note" :disabled="criticBusy" @click="askCritic([current.id])">{{ criticBusy ? 'Asking…' : 'Ask for an AI note' }}</button>
        </div>
      </header>
      <FactSummary v-if="mode !== 'edit' && shownFact" :fact="shownFact" />
      <div v-if="branched" class="tl-line small">
        <TimelineChip :id="current.timeline_id" :shared="!!timelineFilter && current.timeline_id !== timelineFilter" />
        <label v-if="editor" class="tl-move">Timeline
          <select :value="current.timeline_set ? current.timeline_id : ''" aria-label="Timeline of this candidate" @change="moveCandidate(current.id, ($event.target as HTMLSelectElement).value)">
            <option value="">Its document’s</option>
            <option v-for="t in timelines" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
        </label>
        <span v-if="moveError" class="field-error" role="alert">{{ moveError }}</span>
      </div>

      <p v-for="i in current.identity" :key="i.role" class="notice info identity">
        <UiIcon name="merge" :size="16" />
        <span>
          <b>{{ i.from }} → <NuxtLink v-if="i.entity_id" :to="`/entities/${i.entity_id}`">{{ i.to }}</NuxtLink><template v-else>{{ i.to }}</template></b>
          (merged on {{ shortDate(i.merged_at) }}<template v-if="i.merged_by_name"> by {{ i.merged_by_name }}</template>).
          Accepting saves the {{ i.role }} as {{ i.to }}; the statement and quote stay as written.
        </span>
      </p>

      <div class="evidence">
        <SourceRef v-for="ev in current.evidence" :key="ev.id" :ev="ev" clamp />
      </div>
      <!-- The fact and its quote first, where it came from after (c192f). -->
      <p v-if="current.origin === 'human'" class="small faint model">Added by {{ current.created_by_name ?? 'a teammate' }} from the source, not proposed by a model</p>
      <p v-else-if="current.origin.startsWith('research:')" class="small faint model">Promoted by {{ current.created_by_name ?? 'a teammate' }} from a <NuxtLink :to="`/research/${current.origin.slice(9)}`">research note</NuxtLink> (outside sources, not canon until you accept it)</p>
      <p v-else-if="current.origin.startsWith('continuity:')" class="small faint model">Sent by {{ current.created_by_name ?? 'a teammate' }} from a <NuxtLink v-if="siteAdmin" :to="`/agents/runs?run=${current.origin.slice(11)}`">continuity check</NuxtLink><template v-else>continuity check</template> (the AI’s reading of the source; not canon until you accept it)</p>
      <p v-else-if="current.entity_run" class="small faint model" data-test="entity-run-line">Made by Create entity for <NuxtLink v-if="current.entity_run.entity_id" :to="`/entities/${current.entity_run.entity_id}`">{{ current.entity_run.entity_name }}</NuxtLink><template v-else>{{ current.entity_run.entity_name ?? 'an entity' }}</template> from <NuxtLink :to="`/documents/${current.entity_run.document_id}`">{{ current.entity_run.document_title ?? 'a document' }}</NuxtLink><template v-if="current.agent_name"> by agent <strong>{{ current.agent_name }}</strong> for {{ current.proposed_by_name }}</template><template v-else-if="current.created_by_name">, run by {{ current.created_by_name }}</template><template v-if="current.entity_run.instruction"> (“{{ current.entity_run.instruction }}”)</template>. The AI’s reading of the source; not canon until you accept it.<template v-if="runFilter !== current.entity_run.id">{{ ' ' }}<NuxtLink :to="{ query: { entity_run: current.entity_run.id } }">This run’s candidates</NuxtLink></template></p>
      <p v-else-if="current.entity_proposal" class="small faint model">From ‘Create entity’ on <NuxtLink :to="`/documents/${current.entity_proposal.document_id}`">{{ current.entity_proposal.document_title ?? 'a document' }}</NuxtLink><template v-if="current.agent_name"> by agent <strong>{{ current.agent_name }}</strong> for {{ current.proposed_by_name }}</template><template v-else-if="current.created_by_name">, sent by {{ current.created_by_name }}</template> (the AI’s reading of the source; not canon until you accept it)</p>
      <p v-else-if="current.agent_name" class="small faint model">Proposed by agent <strong>{{ current.agent_name }}</strong> for {{ current.proposed_by_name }}</p>
      <p v-else class="small faint model">Proposed by AI</p>
      <!-- Stored once (c206): Create entity found this sentence for other pages too; they show this one fact as a link. -->
      <p v-if="current.also_on?.length" class="small faint model" data-test="also-on">Also on: <template v-for="(pg, k) in current.also_on" :key="pg.id"><template v-if="k">, </template><NuxtLink :to="`/entities/${pg.id}`">{{ pg.name.replace(/\s*\(unnamed\)\s*$/i, '') }}</NuxtLink></template>. One fact, stored once: your decision counts on every page.</p>

      <section v-if="current.critic" class="critic" :class="current.critic.current ? CRITIC_TONE[current.critic.verdict] : 'old'" aria-label="AI note" data-test="critic">
        <div class="critic-head">
          <UiIcon name="review" :size="15" />
          <b>AI note</b>
          <UiBadge :tone="current.critic.current ? CRITIC_TONE[current.critic.verdict] : 'neutral'">{{ CRITIC_LABEL[current.critic.verdict] }}</UiBadge>
          <span v-if="current.critic.verdict !== 'keep'" class="small muted">{{ CRITIC_REASONS[current.critic.reason] }}</span>
        </div>
        <p v-if="current.critic.explanation" class="critic-why">{{ current.critic.explanation }}</p>
        <p v-if="current.critic.duplicate_of" class="small">Same as canon: <NuxtLink :to="`/canon#fact-${current.critic.duplicate_of}`">“{{ current.critic.duplicate_statement ?? current.critic.duplicate_of }}”</NuxtLink></p>
        <div v-if="current.critic.suggestion && current.critic.current" class="critic-edit small">
          <span data-test="critic-suggestion">Suggested: “{{ suggestion?.text }}”<span v-if="suggestion?.time" class="faint"> · {{ suggestion.time }}</span></span>
          <UiButton v-if="editor && mode === 'idle' && verified(current)" size="sm" @click="open('edit', current.critic.suggestion)">Use in Edit &amp; accept</UiButton>
        </div>
        <p class="small faint critic-foot">
          <template v-if="current.critic.wording_changed">This opinion is about earlier wording of the candidate (re-phrased since), so its note isn’t shown. </template>
          <template v-else-if="!current.critic.current">This opinion is about an earlier form of the candidate (its source, wording or names changed since). </template>
          <template v-else-if="current.critic.canon_changed">Canon about these names changed since the AI read this, so it may now repeat a fact. </template>
          Advice only, not a check: you decide.
          <button v-if="editor && (!current.critic.current || current.critic.canon_changed)" type="button" class="linklike" :disabled="criticBusy" @click="askCritic([current.id])">Ask again</button>
        </p>
      </section>

      <p v-if="!verified(current)" class="notice bad" data-tour="blocked" :class="{ refused: isBlockedError }">
        <UiIcon name="conflicts" :size="16" />
        <span><b v-if="isBlockedError" role="alert">Accept refused. </b>{{ BLOCKED[blockedReason(current)].notice }}</span>
      </p>

      <div v-if="mode !== 'reject' && pubHits.length" class="notice warn" role="alert" data-test="review-published-warning">
        <UiIcon name="lock" :size="16" />
        <div class="stack">
          <span><b>Contradicts published canon.</b> Accepting this opens {{ counted(pubHits.length, 'conflict') }} right away.</span>
          <div v-for="h in pubHits" :key="`${h.published_fact_id}-${h.rule}`" class="small">
            <div><b>Published ({{ h.published_source_title }}):</b> {{ h.published_statement }}</div>
            <div v-if="h.published_quote" class="faint">“{{ h.published_quote }}”</div>
            <div class="muted">{{ h.rationale }}</div>
          </div>
          <label v-if="editor" class="small" style="display:flex;align-items:flex-start;gap:8px;cursor:pointer"><input v-model="ackPublished" type="checkbox" style="width:auto;margin-top:3px;flex:none" data-test="review-ack-published"><span>I’ve seen this clash with published canon. Accept with an open conflict.</span></label>
        </div>
      </div>

      <!-- Above the buttons: the sticky bar would cover a message under it. -->
      <p v-if="error && !isBlockedError" class="notice bad" role="alert">{{ error }}</p>

      <p v-if="editor && mode === 'idle'" class="keys small faint">
        <kbd>{{ keyLabel('review.next') }}</kbd> <kbd>{{ keyLabel('review.prev') }}</kbd> next / previous · <kbd>{{ keyLabel('review.accept') }}</kbd> accept · <kbd>{{ keyLabel('review.edit') }}</kbd> edit · <kbd>{{ keyLabel('review.reject') }}</kbd> reject · <kbd>{{ keyLabel('review.cancel') }}</kbd> cancel
      </p>

      <form v-if="mode === 'edit'" class="stack decision" data-tour="decide" @submit.prevent="decide('correct_and_accept')" @keydown="formKey">
        <UiField label="Statement">
          <textarea ref="firstField" v-model="form.statement" rows="2" required @input="fitText($event.target as HTMLElement)" />
        </UiField>
        <div class="triple-fields">
          <UiField label="Subject"><input v-model="form.subject" type="text" required></UiField>
          <UiField label="Predicate"><input v-model="form.predicate" type="text" required></UiField>
          <UiField :label="isDetailPredicate(form.predicate) ? 'Answer' : 'Object'"><input v-model="form.object" type="text"></UiField>
        </div>
        <div class="optional" :class="{ open: optionalOpen }">
          <button type="button" class="more-toggle" :aria-expanded="optionalOpen" @click="toggleMore">
            <UiIcon name="down" :size="16" class="chev" /> Time and note<span v-if="timeSummary" class="faint"> · {{ timeSummary }}</span>
          </button>
          <div class="triple-fields time-fields">
            <UiField label="From" :error="timeError(form.time_from)"><input v-model="form.time_from" type="text" :placeholder="`e.g. ${calendar.example()}`" autocomplete="off"></UiField>
            <UiField label="Until" :error="timeError(form.time_to)"><input v-model="form.time_to" type="text" placeholder="Optional" autocomplete="off"></UiField>
            <label class="check"><input v-model="form.approximate" type="checkbox"> Roughly</label>
          </div>
          <UiField label="Note" hint="Optional. Saved to the audit log.">
            <input v-model="form.rationale" type="text" placeholder="e.g. Fixed the time to match the scene">
          </UiField>
        </div>
        <div class="row decide-bar">
          <UiButton type="submit" variant="primary" icon="check" :loading="busy" :disabled="busy || (pubHits.length > 0 && !ackPublished)">Save &amp; accept <kbd>{{ keyLabel('review.submit') }}</kbd></UiButton>
          <UiButton @click="cancel">Cancel <kbd>{{ keyLabel('review.cancel') }}</kbd></UiButton>
        </div>
      </form>

      <form v-else-if="mode === 'reject'" class="stack decision" data-tour="decide" @submit.prevent="decide('reject')" @keydown="formKey">
        <UiField label="Why reject it?" hint="Required. Saved to the audit log; the candidate is kept but never becomes canon.">
          <input ref="firstField" v-model="form.rationale" type="text" list="reject-reasons" required placeholder="e.g. Figurative, not a literal relationship">
        </UiField>
        <datalist id="reject-reasons">
          <option value="Figurative, not a literal relationship" />
          <option value="Not supported by the quote" />
          <option value="Quote not found in the source" />
          <option value="Duplicate of an existing fact" />
        </datalist>
        <div class="row decide-bar">
          <UiButton type="submit" variant="danger" :loading="busy" :disabled="!form.rationale.trim()">Confirm reject <kbd>{{ keyLabel('review.submit') }}</kbd></UiButton>
          <UiButton @click="cancel">Cancel <kbd>{{ keyLabel('review.cancel') }}</kbd></UiButton>
        </div>
      </form>

      <p v-else-if="!editor" class="small muted decision"><UiIcon name="lock" :size="14" /> View only. An editor, admin or owner decides on candidates.</p>
      <div v-else class="decision decide-bar" data-tour="decide">
        <!-- v1.1.0 (c184): accepting confirms the reading, not how binding the fact is; that comes from the source's type and state.
             In the sticky bar with the buttons (c192f), so the bar never covers it, as one line so the bar stays one short row (gate
             c192f: ≤ 80 px, Umur's c172 "space on phones"). The bar's own width picks the wording (container query below): the whole
             sentence on a wide card, "· Source: World ·" on a narrower one, "Accept = the text says this · More" on a phone. -->
        <p class="small muted accept-means" data-test="accept-means">Accept = the text says this<span class="am-full">. How binding it is comes from its source<template v-if="sourceType(current)">: <b>{{ sourceType(current) }}</b></template>.{{ ' ' }}</span><span v-if="sourceType(current)" class="am-mid"> · Source: <b>{{ sourceType(current) }}</b></span><span class="am-dot"> · </span><NuxtLink to="/help/review">More</NuxtLink></p>
        <div class="row">
          <UiButton variant="primary" icon="check" :loading="busy" :disabled="!verified(current) || (pubHits.length > 0 && !ackPublished)" @click="decide('accept')">Accept <kbd>{{ keyLabel('review.accept') }}</kbd></UiButton>
          <UiButton :disabled="busy || !verified(current)" @click="open('edit')">Edit &amp; accept <kbd>{{ keyLabel('review.edit') }}</kbd></UiButton>
          <UiButton variant="danger" :disabled="busy" @click="open('reject')">Reject… <kbd>{{ keyLabel('review.reject') }}</kbd></UiButton>
        </div>
      </div>
    </section>
    <!-- Filters leave nothing: the panel and its filters stay so one of them can be changed. -->
    <UiPanel v-else class="split-empty">
      <UiEmptyState title="No candidates match these filters." icon="review">{{ counted(elsewhere, 'candidate') }} {{ elsewhere === 1 ? 'is' : 'are' }} waiting elsewhere.
        <template #actions><UiButton variant="primary" icon="review" @click="clearFilters">Clear filters</UiButton></template>
      </UiEmptyState>
    </UiPanel>

    <UiPanel v-if="current" class="reader-panel" flush>
      <header class="source-head">
        <div class="source-title">
          <UiIcon name="file" :size="16" />
          <b :title="source?.document_title">{{ source?.document_title }}</b>
          <span class="faint small">{{ !source?.verified ? 'no matching line' : source.start_ms != null ? `at ${clockMs(source.start_ms)}` : `line ${source.start_line}${source.end_line !== source.start_line ? `–${source.end_line}` : ''}` }}</span>
          <ClipButton v-if="source?.verified && source.start_ms != null" :doc-id="source.document_id" :start="source.start_ms" :end="source.end_ms" label="Play" />
        </div>
        <div class="row">
          <UiButton v-if="sourceSteps > 0" size="sm" variant="ghost" @click="lessSource">Show less</UiButton>
          <template v-if="current.evidence.length > 1">
            <UiButton v-for="(ev, i) in current.evidence" :key="ev.id" size="sm" :variant="i === evIndex ? 'primary' : 'ghost'" @click="evIndex = i">Source {{ i + 1 }}</UiButton>
          </template>
          <UiButton v-if="source" size="sm" variant="ghost" :to="`/documents/${source.document_id}${source.passage_id ? `?ev=${source.id}#${source.passage_id}` : ''}`">Open document</UiButton>
        </div>
      </header>
      <PassageReader v-if="docReady" class="source-body" :doc="docReady" :active="source?.passage_id" :quote="source?.verified ? source.quote : undefined" v-model:steps="sourceSteps" clamp :annotate="editor && docReady.latest.id === docReady.id" @saved="sourceSaved" />
      <p v-else class="source-body faint small loading">Loading source…</p>
    </UiPanel>
    </div>

    <AiBlockedNotice feature="AI extraction and AI notes" class="ai-notice" />

    <section ref="queuePanel" class="panel queue flush" aria-labelledby="queue-title">
      <header class="q-head">
        <h2 id="queue-title">Queue</h2>
        <span class="q-count" role="status">{{ queueCount }}</span>
        <button v-if="filterCount" type="button" class="linklike q-clear" @click="clearFilters">Clear filters</button>
      </header>
      <!-- Two rows, the same on every screen: Filters | Bulk accept…, then the sort toggle | Ask for AI notes. The filters unfold
           inside the scrolling list below; the Bulk accept… menu opens over the list. -->
      <div class="q-tools">
        <div class="q-row q-top">
          <UiButton class="q-filter-toggle" aria-controls="q-filters" :aria-expanded="filtersOpen" @click="filtersOpen = !filtersOpen">Filters{{ filterCount ? ` · ${filterCount}` : '' }}</UiButton>
          <UiButton v-if="editor && bulkChoices.length" class="q-bulk-btn q-bulk-part" icon="check" data-tour="bulk" aria-haspopup="true" :aria-expanded="bulkMenu" :disabled="bulkBusy || busy" @click="bulkMenu = !bulkMenu" @keydown.esc.prevent="closeBulkMenu(true)">Bulk accept…</UiButton>
          <div v-if="editor && bulkMenu && bulkChoices.length" ref="bulkMenuEl" class="q-bulk-menu q-bulk-part" role="group" aria-label="Bulk accept" @keydown.esc.prevent="closeBulkMenu(true)">
            <button v-for="c in bulkChoices" :key="c.title" type="button" class="bulk-choice" data-test="bulk-verified" @click="pickBulk()">
              <span class="bulk-title">{{ c.title }}</span>
              <span class="bulk-sub">{{ c.sub }}</span>
            </button>
            <p class="bulk-scope small muted">From: {{ scopeText }}. The AI note filter doesn’t narrow this.</p>
            <button type="button" class="bulk-close" @click="closeBulkMenu(true)">Close</button>
          </div>
        </div>
        <div class="q-row">
          <label class="q-sort"><input v-model="criticFirst" type="checkbox"> Show AI flags first</label>
          <UiButton v-if="editor && unread.length" class="q-ask" icon="review" :loading="criticBusy" @click="askCritic(unread.map(f => f.id))">Ask for AI notes ({{ unread.length }})</UiButton>
        </div>
        <p v-if="editor && criticNote" class="q-note small muted" role="status">{{ criticNote }}</p>
        <p v-if="!editor" class="q-viewonly small muted"><UiIcon name="lock" :size="14" /> View only: editors decide.</p>
      </div>
      <div ref="qBody" class="q-body">
        <div v-show="filtersOpen" id="q-filters" class="q-filters" role="group" aria-label="Filter">
          <p class="q-legend" aria-hidden="true">Filter</p>
          <label class="q-field"><span>Document</span>
            <select :value="docFilter ?? ''" aria-label="Filter by document" @change="setFilter('doc', ($event.target as HTMLSelectElement).value)">
              <option value="">All documents</option>
              <option v-for="d in docOptions" :key="d.id" :value="d.id">{{ d.title }} ({{ d.pending_facts }})</option>
            </select>
          </label>
          <label v-if="folderOptions.length || folderFilter" class="q-field"><span>Folder</span>
            <select :value="folderFilter ?? ''" aria-label="Filter by folder" @change="setFilter('folder', ($event.target as HTMLSelectElement).value)">
              <option value="">All folders</option>
              <option v-for="f in folderOptions" :key="f.id" :value="f.id">{{ f.path }} ({{ f.pending }})</option>
            </select>
          </label>
          <label v-if="branched" class="q-field"><span>Timeline</span>
            <TimelineFilter :model-value="timelineFilter ?? ''" @update:model-value="v => setFilter('timeline', v)" />
          </label>
          <label class="q-field"><span>AI note</span>
            <select v-model="criticFilter" aria-label="Filter by AI note">
              <option value="all">All</option>
              <option value="reject" :disabled="!criticCount('reject')">Says reject ({{ criticCount('reject') }})</option>
              <option value="needs_edit" :disabled="!criticCount('needs_edit')">Says needs edit ({{ criticCount('needs_edit') }})</option>
              <option value="keep" :disabled="!criticCount('keep')">No issue found ({{ criticCount('keep') }})</option>
              <option value="none" :disabled="!criticCount('none')">No note yet ({{ criticCount('none') }})</option>
            </select>
          </label>
          <p v-if="languageFilter" class="q-lang small muted">Only candidates that {{ languageText }}.</p>
        </div>
        <ol class="queue-list">
          <TransitionGroup name="q" @after-leave="onRowLeft">
            <li v-for="({ f, n, same }, idx) in rows" :key="f.id">
              <p v-if="f.entity_run && !runFilter && (rows[idx - 1]?.f.entity_run?.id !== f.entity_run.id || rows[idx - 1]?.f.entity_run?.entity_id !== f.entity_run.entity_id)" class="q-group small" data-test="entity-run-group">
                <!-- Grouped by the run that made them, not by the page they are about (c200): worded as where they came from, so the
                     rows under it never read as the entity page's waiting count. -->
                <UiIcon name="entities" :size="14" /><span><span class="faint">Made by Create entity for</span> <b>{{ f.entity_run.entity_name ?? 'an entity' }}</b> <span class="faint">· {{ f.entity_run.document_title ?? 'a document' }}</span></span>
              </p>
              <p v-if="f.entity_proposal && rows[idx - 1]?.f.entity_proposal?.id !== f.entity_proposal.id" class="q-group small" data-test="entity-group">
                <UiIcon name="entities" :size="14" /><span><b>{{ f.entity_proposal.target_name ?? f.entity_proposal.name }}</b> <span class="faint">· From ‘Create entity’ on {{ f.entity_proposal.document_title ?? 'a document' }}</span></span>
              </p>
              <button type="button" class="queue-item" :aria-current="f.id === current?.id ? 'true' : undefined" @click="pick(f.id)">
                <span class="q-n faint">{{ n }}</span>
                <span class="q-text"><span class="q-statement">{{ f.statement }}</span><span v-if="srcOf(f) && !same" class="q-src faint">{{ srcOf(f) }}</span></span>
                <span class="q-badges">
                  <UiBadge v-if="criticFlag(f.critic)" :tone="CRITIC_TONE[criticFlag(f.critic)!]" class="q-critic" :title="`AI note: ${CRITIC_LABEL[criticFlag(f.critic)!]} (${CRITIC_REASONS[f.critic!.reason]}). ${f.critic!.explanation}`">{{ criticFlag(f.critic) === 'needs_edit' ? 'Edit' : CRITIC_VERDICTS[criticFlag(f.critic)!] }}</UiBadge>
                  <UiBadge v-if="!verified(f)" tone="bad" dot :title="BLOCKED[blockedReason(f)].badge">Blocked</UiBadge>
                  <span v-else-if="f.origin === 'human'" class="q-conf" title="Added by a person">by hand</span>
                  <span v-else-if="f.agent_name" class="q-conf" :title="`Proposed by agent ${f.agent_name}`">agent</span>
                  <span v-else class="q-conf" :class="{ low: lowConfidence(f) }">{{ percent(f.confidence) }}</span>
                </span>
              </button>
            </li>
          </TransitionGroup>
        </ol>
        <button v-if="hidden > 0" type="button" class="q-more" @click="showMoreRows">Show {{ Math.min(PAGE, hidden) }} more<span v-if="hidden > PAGE" class="faint"> · {{ hidden }} left</span></button>
      </div>
    </section>

  </div>

  <UiDialog v-model:open="bulkOpen" wide class="bulk-dialog" :title="`Accept ${counted(bulkSel.length, 'candidate')} into canon?`" @submit="acceptAll">
    <p class="bulk-lead">{{ bulkSel.length === 1 ? 'This candidate becomes' : `These ${bulkSel.length} candidates become` }} canon, recorded under your name.</p>
    <p>Each quote was found word for word in its source.</p>
    <p>From: {{ scopeText }}</p>
    <p v-if="bulkStays" class="small faint">{{ bulkStays }}</p>
    <div v-if="bulkChanged.length" class="notice warn" role="alert">
      <UiIcon name="conflicts" :size="16" />
      <span><b>Nothing was accepted.</b> {{ counted(bulkChanged.length, 'candidate') }} changed since you opened the list (its source, version or name mapping), so {{ bulkChanged.length === 1 ? 'it was' : 'they were' }} taken out — review {{ bulkChanged.length === 1 ? 'it' : 'them' }} on {{ bulkChanged.length === 1 ? 'its' : 'their' }} own:
        <template v-for="(f, i) in bulkChanged" :key="f.id">{{ i ? '; ' : ' ' }}“{{ f.statement }}”</template>
        <template v-if="bulkShown.length"> Check the list below and confirm again.</template></span>
    </div>
    <p v-if="bulkMapped" class="notice info">
      <UiIcon name="merge" :size="16" />
      <span>{{ bulkMapped === 1 ? '1 name will be linked to an existing page' : `${bulkMapped} names will be linked to existing pages` }} (merged earlier); marked below. The statement and quote stay as written.</span>
    </p>
    <p class="small muted">Untick a candidate to leave it waiting.</p>
    <ol class="bulk-list" @keydown="bulkKey">
      <li v-for="f in bulkShown" :key="f.id">
        <label class="bulk-row">
          <input type="checkbox" :checked="!bulkOff.has(f.id)" @change="bulkOff.has(f.id) ? bulkOff.delete(f.id) : bulkOff.add(f.id)">
          <span class="bulk-body">
            <span class="statement">{{ f.statement }}</span>
            <span class="small muted bulk-meta">
              <UiBadge tone="good" dot>Quote verified</UiBadge>
              {{ cite(f) }}
              <UiBadge v-if="citeEv(f) && citeEv(f).latest_version > citeEv(f).document_version" tone="warn">Stale: source now v{{ citeEv(f).latest_version }}</UiBadge>
            </span>
            <span v-for="i in f.identity" :key="i.role" class="small mapping">
              <UiIcon name="merge" :size="14" /> Saved with {{ i.role }} <b>{{ i.from }} → {{ i.to }}</b>
            </span>
          </span>
        </label>
      </li>
    </ol>
    <p v-if="bulkError" class="notice bad" role="alert">{{ bulkError }}</p>
    <template #actions>
      <UiButton class="bulk-cancel" autofocus @click="bulkOpen = false">Cancel</UiButton>
      <UiButton variant="primary" type="submit" icon="check" :loading="bulkBusy" :disabled="!bulkSel.length">Accept {{ bulkSel.length }} into canon<UiSendKey /></UiButton>
    </template>
  </UiDialog>

  <details v-if="rejected?.length" class="panel rejected">
    <summary><b>Rejected</b> <span class="faint">{{ rejected.length }} · kept for the audit trail, never part of canon</span></summary>
    <ul class="rejected-list">
      <li v-for="f in rejected" :key="f.id">
        <div class="statement">{{ f.statement }}</div>
        <div v-if="f.auto_rejected" class="small muted">Rejected automatically: {{ f.auto_rejected.reason === 'changed' ? 'changed in' : 'not in' }}
          <NuxtLink :to="`/documents/${f.auto_rejected.document_id}`">the newer version ({{ f.auto_rejected.title }} · v{{ f.auto_rejected.version }})</NuxtLink><template v-if="srcOf(f)"> · was {{ srcOf(f) }}</template></div>
        <div v-else class="small muted"><template v-if="f.decided_by_name">Rejected by {{ f.decided_by_name }}<template v-if="f.decided_via"> via agent “{{ f.decided_via }}”</template> · </template>Reason: {{ f.rationale }}</div>
        <div v-if="editor" class="rejected-actions">
          <UiButton size="sm" variant="ghost" icon="refresh" :aria-label="`Reopen: ${[f.subject, f.predicate.replaceAll('_', ' '), f.object ?? f.value].filter(Boolean).join(' ')}`" :loading="reopening === f.id" :disabled="!!reopening" @click="reopen(f)">Reopen</UiButton>
          <span v-if="reopenError[f.id]" class="small bad" role="alert">{{ reopenError[f.id] }}</span>
        </div>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.tl-line { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); margin: var(--s-2) 0; }
.tl-move { display: inline-flex; align-items: center; gap: var(--s-2); color: var(--muted); }
.progress { display: grid; gap: 6px; min-width: 200px; }
.progress-label { display: flex; justify-content: space-between; gap: var(--s-3); font-size: var(--text-sm); }
.progress-bar { height: 6px; border-radius: 3px; background: var(--sunken); overflow: hidden; }
.progress-bar span { display: block; height: 100%; background: var(--action); transition: width var(--dur-2) var(--ease); }

/* The confirmation: a toast above the decide bar, centred in the page (the sidebar is 240px wide from 901px). It takes no tap and
   covers nothing a person must press for the five seconds it stays. */
.last { position: fixed; z-index: 30; left: calc(240px + (100vw - 240px) / 2); bottom: calc(var(--bottom-nav-h, 0px) + 76px); transform: translateX(-50%); display: flex; align-items: center; gap: var(--s-2); width: fit-content; max-width: min(560px, calc(100vw - 280px)); margin: 0; padding: 8px var(--s-3); border: 1px solid var(--line); border-radius: var(--r-md); background: var(--raised); box-shadow: var(--elev-overlay); font-size: var(--text-sm); color: var(--muted); pointer-events: none; }
.last:empty, .last.gone { display: none; }
.last-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }

/* Wide screens (1101px+): the candidate and the source reader run down the left (.main-col) in the page's scroll; the queue sticks
   on the right with .q-body as the one independent scroll box (no nested scrolling). Narrow screens (<= 1100px): one column, one
   page scroll, nothing scrolls inside the page (c172). While the candidate fits on wide screens it is sticky (.pin), so the source
   scrolls under it with the quote and buttons still on screen. */
.split {
  display: grid; gap: var(--s-4); align-items: start;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  grid-template-areas: "main queue";
  /* The page is moved only by our own scrolls (showCard, bringCard), never by the browser's scroll anchoring when a card or the source changes height. */
  overflow-anchor: none;
}
.split:has(> .ai-notice) { grid-template-areas: "notice notice" "main queue"; }
/* A flex column, not a grid: the sticky card's room is the whole column (a grid item sticks only inside its own row). */
.main-col { grid-area: main; display: flex; flex-direction: column; gap: var(--s-4); min-width: 0; align-self: stretch; }
.candidate { display: grid; gap: var(--s-3); align-content: start; min-width: 0; padding-bottom: 0; outline: none; }
@media (min-width: 1101px) {
  .candidate.pin { position: sticky; top: var(--s-4); z-index: 6; }
  /* Opaque page-coloured plates over the gaps above and below the pinned card, so the source and the queue never show through
     between the card and the window's top or the source's header. */
  .candidate.pin::before, .candidate.pin::after { content: ''; position: absolute; left: -1px; right: -1px; height: var(--s-4); background: var(--bg); z-index: -1; pointer-events: none; }
  .candidate.pin::before { bottom: 100%; height: calc(var(--s-4) + 2px); } /* 2px more: the card's top sits on a fractional pixel */
  .candidate.pin::after { top: 100%; height: calc(var(--s-4) + 1px); } /* the source header sits at the card's rounded-up height: no sliver between */
  /* The right-hand queue sticks in its column and scrolls only its own body, so browsing the queue never moves the candidate or
     source text on the left, and scrolling the source never moves the queue. .panel.queue.flush keeps overflow: visible so the
     Bulk accept… menu opens over the list; .q-body clips the list inside the panel's rounded bottom corners. */
  .queue { position: sticky; top: var(--s-4); display: flex; flex-direction: column; max-height: clamp(220px, calc(100dvh - var(--q-top, var(--s-4)) - var(--s-4)), calc(100dvh - 2 * var(--s-4))); }
  .q-head, .q-tools { flex: none; }
  .q-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; overflow-anchor: none; border-radius: 0 0 calc(var(--r-lg) - 1px) calc(var(--r-lg) - 1px); }
}
.candidate:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
/* The suggested fact reads as the story's own words, a step above the 16px story text of lists. */
.candidate :deep(.statement) { font-size: 1.0625rem; }
/* Accept / Edit & accept / Reject: one row at the foot of the window while any of the card is on screen (sticky inside the card, so
   it rests at the card's foot and never covers what is under the card), above the bottom nav on phones. Under 80px, no scroll. */
.candidate .decide-bar { position: sticky; bottom: var(--bottom-nav-h, 0px); z-index: 5; margin: 0 calc(-1 * var(--s-5)); padding: var(--s-2) var(--s-5); border-top: 1px solid var(--line); border-radius: 0 0 calc(var(--r-lg) - 1px) calc(var(--r-lg) - 1px); background: var(--raised); box-shadow: 0 -8px 12px -10px var(--shadow-pinned); }
.candidate > p.decision:last-child { padding-bottom: var(--s-4); }
/* Time and note: always shown beside the other fields on a wide screen; a toggle on narrow ones (below). */
.optional { display: contents; }
.more-toggle { display: none; }
.panel.reader-panel { display: flex; flex-direction: column; min-width: 0; overflow: visible; }
/* A decided row folds away in place: the page must not follow it (scroll anchoring would move the card under a finger). */
.queue { grid-area: queue; min-width: 0; }
/* The Bulk accept… menu opens over the list and may reach past a short queue's bottom edge. */
.panel.queue.flush { overflow: visible; }
/* The AI notice takes a row only while it renders (:has), so a page without one has no empty row and gap. */
.split > .ai-notice { grid-area: notice; margin: 0; }

.cand-head { display: flex; justify-content: space-between; align-items: center; gap: var(--s-2); flex-wrap: wrap; }
.cand-pos { font-weight: 600; font-size: var(--text-sm); }
.model { margin: 0; }
.evidence { display: grid; gap: var(--s-3); }
.notice.reading { margin-bottom: var(--s-4); align-items: center; }
.notice.refused { border-color: var(--bad); box-shadow: inset 3px 0 0 var(--bad); }
.decision { padding-top: var(--s-3); border-top: 1px solid var(--line); }
/* One line: the bar's width picks how much of the sentence shows (see the template). */
.candidate .decide-bar[data-tour="decide"] { container-type: inline-size; }
.accept-means { margin: 0 0 var(--s-1); line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.am-full, .am-mid { display: none; }
@container (min-width: 380px) { .am-mid { display: inline; } }
@container (min-width: 640px) { .am-full { display: inline; } .am-mid, .am-dot { display: none; } }
.ask-note { min-height: 24px; font-size: var(--text-sm); }
/* The statement box is sized to its text (fitText), so it never scrolls inside the card. */
.decision textarea { overflow: hidden; resize: none; }
.triple-fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s-3); }
.check { display: flex; align-items: center; gap: 6px; align-self: end; min-height: 36px; font-weight: 400; }
.check input { width: auto; }
.keys { margin: 0; }

/* The source's header row (Show less, Open document) sticks under what is on top while the passage is open; it is in the page's flow. */
.source-head { position: sticky; top: var(--src-top, var(--s-2)); z-index: 4; display: flex; justify-content: space-between; align-items: center; gap: var(--s-2); flex-wrap: wrap; padding: var(--s-3) var(--s-4); border-bottom: 1px solid var(--line); border-radius: var(--r-lg) var(--r-lg) 0 0; background: var(--surface); }
/* An opaque page-coloured plate over the gap above the stuck header (under the phone top bar, or the window's top), so the passage
   never shows through between them; 2px more above for a fractional edge. Its last pixel overlaps the header in the header's own
   colour: where the header's top falls inside a device pixel (2.625× phones) the two edges never leave a half-covered row. It sits in
   the gap between the card and the source otherwise. */
.source-head::before { content: ''; position: absolute; left: -1px; right: -1px; bottom: calc(100% - 1px); height: calc(var(--s-2) + 3px); background: linear-gradient(var(--bg) calc(100% - 1px), var(--surface) 0); z-index: -1; pointer-events: none; }
.source-title { display: flex; align-items: center; gap: var(--s-2); flex: 1 1 10rem; min-width: 0; font-size: var(--text-sm); }
.source-title b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.source-title .faint { white-space: nowrap; }
.source-body { padding: var(--s-3); }
.loading { margin: 0; }

.queue-list { list-style: none; margin: 0; padding: 0 0 var(--s-2); position: relative; }
/* The first rows, then a button for 30 more (on wide screens inside .q-body; on narrow screens in the page's flow). */
.q-more { display: block; width: 100%; min-height: 44px; padding: 0 var(--s-5); border: 0; border-top: 1px solid var(--line); background: var(--surface); color: var(--ink); font: 600 var(--text-sm) var(--font-ui); text-align: left; cursor: pointer; }
.q-more:hover { background: var(--sunken); }
.q-more .faint { font-weight: 400; }
.queue-item {
  display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; gap: 2px var(--s-2); align-items: start;
  width: 100%; min-height: 44px; padding: 5px var(--s-5); border: 0; background: none; text-align: left;
  font: inherit; font-size: var(--text-sm); color: var(--muted); cursor: pointer;
}
/* Candidates one Create entity proposal sent (c169) sit under its page name. */
.q-group { display: flex; gap: 6px; align-items: center; margin: var(--s-2) 0 0; padding: 4px var(--s-5); color: var(--ink); border-top: 1px solid var(--line); }
.q-group svg { flex: none; color: var(--muted); }
.q-group > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.queue-item:hover { background: var(--sunken); color: var(--ink); }
.queue-item[aria-current="true"] { background: var(--accent-soft); color: var(--ink); font-weight: 600; box-shadow: inset 3px 0 0 var(--action-edge); }
.q-n { font-family: var(--font-code); font-size: var(--text-xs); text-align: right; padding-top: 3px; }
.q-text { display: grid; gap: 1px; min-width: 0; }
/* The statement wraps to two lines (three on a phone), then clamps; it is never cut to one. */
.q-statement { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
.q-src { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-xs); line-height: 1.25; font-weight: 400; }
.q-badges { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 2px 6px; padding-top: 1px; }

/* Header, the two button rows, the filters (folded) and the list: one column, top to bottom, the same on every screen. */
.q-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px var(--s-3); padding: var(--s-3) var(--s-5) var(--s-2); border-bottom: 1px solid var(--line); }
.q-head h2 { margin: 0; font-size: 1.0625rem; }
.q-count { margin-left: auto; color: var(--muted); font-size: var(--text-sm); font-variant-numeric: tabular-nums; }
.q-clear { font-size: var(--text-sm); }
.q-tools { display: grid; gap: var(--s-1); padding: var(--s-2) var(--s-5) var(--s-2); border-bottom: 1px solid var(--line); }
.q-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: center; gap: var(--s-2); }
.q-row > :only-child { grid-column: 1 / -1; }
.q-row .btn { width: 100%; min-height: 36px; white-space: normal; text-align: center; padding-inline: var(--s-3); }
.q-top { position: relative; }
.q-filters { display: grid; gap: var(--s-2); padding: var(--s-3) var(--s-5); border-bottom: 1px solid var(--line); background: var(--surface); }
.q-legend { margin: 0; font-size: var(--text-xs); font-weight: 600; color: var(--faint); }
.q-field { gap: 4px; min-width: 0; }
.q-field select { width: 100%; min-width: 0; text-overflow: ellipsis; }
@media (min-width: 721px) { .q-field select { min-height: 32px; padding-block: 4px; } }
.q-lang, .q-note, .q-viewonly { margin: 0; }
.q-sort { display: flex; align-items: center; gap: var(--s-2); min-height: 36px; font-weight: 400; line-height: 1.25; }
.q-sort input { width: auto; flex: none; }
.q-viewonly { display: flex; align-items: center; gap: 6px; }
/* Over the list: under the button row, as wide as the panel's content, above the rows and the pinned cards. */
.q-bulk-menu { position: absolute; z-index: 20; top: calc(100% + 6px); left: 0; right: 0; display: grid; gap: var(--s-2); padding: var(--s-2); border: 1px solid var(--line-strong); border-radius: var(--r-md); background: var(--raised); box-shadow: var(--elev-overlay); }
.bulk-choice { display: grid; gap: 2px; width: 100%; padding: 10px var(--s-3); border: 1px solid var(--line-strong); border-radius: var(--r-md); background: var(--raised); color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
.bulk-choice:hover { border-color: var(--ink); }
.bulk-title { font-size: var(--text-base); font-weight: 600; overflow-wrap: anywhere; }
.bulk-sub { font-size: var(--text-sm); color: var(--muted); }
/* Inset like the choice's text above it (its padding plus its 1px border), so the two lines start at one edge. */
.bulk-scope { margin: 0; padding: 0 calc(var(--s-3) + 1px); overflow-wrap: anywhere; }
.bulk-close { justify-self: end; min-height: 36px; padding: 0 var(--s-3); border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--raised); color: var(--ink); font: 600 var(--text-sm) var(--font-ui); cursor: pointer; }
.bulk-close:hover { border-color: var(--ink); }
@media (max-width: 720px) { .bulk-close { min-height: 44px; } }
/* The AI critic writes in the margin, like the landing's notes: a 3px rule in its verdict's colour (a keep stays neutral), no box. An opinion about an
   earlier form of the candidate is pencil and dashed: it no longer counts. */
.critic { display: grid; gap: 6px; padding: 2px 0 2px var(--s-3); border-left: 3px solid var(--faint); }
.critic.bad { border-left-color: var(--bad); }
.critic.warn { border-left-color: var(--warn); }
.critic.old { border-left: 3px dashed var(--pencil); }
.critic-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: var(--text-sm); }
.critic-head svg { color: var(--faint); }
.critic-why, .critic p { margin: 0; }
.critic-why { color: var(--ink); }
.critic-edit { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-2); }
.filter-chips { display: flex; flex-wrap: wrap; gap: var(--s-2); margin: 0 0 var(--s-3); }
.filter-chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 2px 4px 2px 10px; border: 1px solid var(--line-strong); border-radius: 999px; background: var(--raised); color: var(--ink); font-size: var(--text-sm); }
.filter-chip > span { overflow-wrap: anywhere; }
.chip-x { display: inline-grid; place-items: center; flex: none; width: 32px; height: 32px; border: 0; border-radius: 999px; background: none; color: var(--muted); cursor: pointer; }
.chip-x:hover, .chip-x:focus-visible { background: var(--accent-soft); color: var(--ink); }
.linklike { background: none; border: 0; padding: 0; color: var(--ink); cursor: pointer; font: inherit; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
.linklike:hover { text-decoration-color: currentColor; }
.linklike:disabled { color: var(--faint); cursor: default; text-decoration-style: dashed; }
.q-critic { font-size: var(--text-xs); }
.q-conf { font-size: var(--text-xs); color: var(--faint); font-variant-numeric: tabular-nums; }
.q-conf.low { color: var(--warn); font-weight: 600; }
/* A decided row folds away in place instead of the rows below jumping up (DESIGN: motion answers a user action). */
.queue-list li { overflow: hidden; }
.q-leave-active { transition: opacity var(--dur-1) var(--ease), max-height var(--dur-2) var(--ease); max-height: 44px; }
.q-leave-to { opacity: 0; max-height: 0; }
@media (prefers-reduced-motion: reduce) { .q-leave-active { transition: none; } }

.bulk-list { list-style: none; margin: 0; padding: 0; display: grid; border: 1px solid var(--line); border-radius: var(--r-md); color: var(--ink); }
.bulk-list li + li { border-top: 1px solid var(--line); }
.bulk-row { display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: var(--s-3); align-items: start; min-height: 44px; padding: var(--s-2) var(--s-3); color: inherit; font-size: var(--text-base); font-weight: 400; cursor: pointer; }
.bulk-row input { width: 18px; height: 18px; margin: 3px 0 0; }
.bulk-body { display: grid; gap: 4px; min-width: 0; }
.bulk-body .small { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.bulk-body .mapping { color: var(--ink); }
.bulk-lead { color: var(--ink); font-weight: 600; }
.bulk-dialog :deep(.ui-dialog-actions .btn) { min-height: 44px; }
/* The sheet's body is the one scroller while the dialog is open: the page behind it stays put at its ends. */
.bulk-dialog :deep(.ui-dialog-body) { overscroll-behavior: contain; }

.rejected { margin-top: var(--s-5); }
.rejected summary { cursor: pointer; display: flex; gap: var(--s-2); align-items: baseline; flex-wrap: wrap; min-height: 32px; }
.rejected-list { list-style: none; margin: var(--s-3) 0 0; padding: 0; display: grid; gap: var(--s-3); }
.rejected-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); margin-top: 4px; }
.rejected-list .statement { text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--bad) 70%, transparent); color: var(--muted); }

/* Narrow screens (tablet, foldable, phone): one column, the card first, then the source reader, then the queue. Nothing is pinned
   but the decide bar at the foot of the window; nothing scrolls inside the page. */
@media (max-width: 1100px) {
  .split { display: flex; flex-direction: column; align-items: stretch; }
  /* The main column's two panels join the split's column: card, source, then the queue. */
  .main-col { display: contents; }
  .split > .ai-notice { order: -1; }
  .split-empty { order: -1; }
  .candidate { flex: none; order: 0; }
  .panel.reader-panel { order: 1; }
  .queue { order: 2; }
  /* Time and note sit behind a toggle here: the form stays short beside the bar. */
  .optional { display: grid; gap: var(--s-3); }
  .more-toggle { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 40px; padding: 0 var(--s-3); border: 1px solid var(--line); border-radius: var(--r-md); background: var(--surface); color: var(--ink); font: inherit; font-size: var(--text-sm); font-weight: 600; text-align: left; cursor: pointer; }
  .more-toggle .faint { font-weight: 400; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .more-toggle .chev { flex: none; transition: transform var(--dur-1) var(--ease); }
  .optional.open .more-toggle .chev { transform: rotate(180deg); }
  .optional:not(.open) > :not(.more-toggle) { display: none; }
}
@media (max-width: 900px) { .source-head { top: var(--src-top, calc(52px + var(--s-2))); } .last { left: 50%; max-width: calc(100vw - 2 * var(--s-4)); } }
/* Phones: the AI notice sits under the candidate so a decision button stays on the first screen. */
@media (max-width: 640px) {
  .page-head { padding-bottom: var(--s-4); }
  .split > .ai-notice { order: 0; }
}
@media (max-width: 720px) {
  .triple-fields { grid-template-columns: 1fr; }
  .time-fields { grid-template-columns: 1fr 1fr; }
  .time-fields .check { grid-column: 1 / -1; min-height: 28px; }
  /* The three buttons share one row, so more of the quote shows above them. */
  .decide-bar.row { flex-wrap: nowrap; gap: 6px; }
  .candidate .decide-bar { margin-inline: calc(-1 * var(--s-4)); padding-inline: var(--s-4); }
  .candidate .decide-bar[data-tour="decide"] { padding-block: 6px; }
  .accept-means { margin-bottom: 2px; }
  .decide-bar .row { flex-wrap: nowrap; gap: 6px; }
  .decide-bar :deep(.btn) { flex: 1 1 auto; justify-content: center; padding-inline: 8px; white-space: nowrap; }
  .queue-item { grid-template-columns: 28px minmax(0, 1fr); padding: 10px var(--s-4); min-height: 48px; }
  .q-statement { -webkit-line-clamp: 3; line-clamp: 3; }
  .q-badges { grid-column: 2; justify-content: flex-start; }
  .q-head, .q-tools, .q-filters { padding-inline: var(--s-4); }
  .q-row .btn { min-height: 44px; }
  .q-sort { min-height: 44px; }
  .q-bulk-menu { left: calc(-1 * var(--s-2)); right: calc(-1 * var(--s-2)); }
  /* The sheet starts clear of the app's top bar instead of cutting through it; Cancel and Accept are both full 44px buttons, 12px apart. */
  .bulk-dialog.ui-dialog { max-height: calc(100dvh - 64px); }
  .bulk-dialog :deep(.ui-dialog-sheet) { max-height: calc(100dvh - 64px - 1px); }
  .bulk-dialog :deep(.ui-dialog-actions) { gap: var(--s-3); }
  .progress { min-width: 0; width: 100%; }
}
/* Shortcuts are a desktop affordance; touch users get the same buttons without the key hints. */
@media (hover: none), (max-width: 900px) {
  .keys { display: none; }
}
</style>
