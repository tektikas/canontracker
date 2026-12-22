import type { InjectionKey } from 'vue'

// Review's state, in one place (Workbench layout): the rows the queue shows, grouping (entity first, then document, then none),
// which candidate is open, decisions made on this visit, reject undo (via reopen), bulk accept (c221: AI-flagged excluded) and
// the edit / reject forms. The page calls useReviewQueue() once and provides it; the panes inject it with useReview().
//
// Invariants kept: only a person decides (every write is a click or key on the web; the server refuses agents), a blocked
// candidate (quote not word for word in its source) is never accepted, bulk accept sends each candidate's fingerprint and
// excludes current AI flags (c221), and facts are always shown in plain words with no predicate arrows (c191).

export type ReviewGroup = 'entity' | 'document' | 'none'
export type Decision = 'accepted' | 'rejected' | 'merged'
export type BlockedReason = 'repeated' | 'fragment' | 'missing'
type Mode = 'idle' | 'edit' | 'reject'
export interface PublishedHit {
  published_fact_id: string
  rule: string
  rationale: string
  published_statement: string
  published_quote: string | null
  published_source_title: string
  candidate_statement?: string
  candidate_quote?: string | null
  candidate_source_title?: string | null
}

export interface FinishedHit {
  fact_id: string
  rule: string
  rationale: string
  statement: string
  quote: string | null
  source_title: string
}

const GROUPS: ReviewGroup[] = ['entity', 'document', 'none']
export const GROUP_LABEL: Record<ReviewGroup, string> = { entity: 'Entity', document: 'Document', none: 'None' }
export const REJECT_REASONS = [
  'Figurative, not a literal relationship',
  'Not supported by the quote',
  'Quote not found in the source',
  'Duplicate of an existing fact',
  'A passing detail, not worth keeping',
  'Wrong name, time or place',
] as const
export const CRITIC_TONE = { keep: 'neutral', reject: 'bad', needs_edit: 'warn' } as const
export const CRITIC_LABEL = { keep: 'No issue found', reject: 'Says reject', needs_edit: 'Says needs edit' } as const
const CRITIC_ORDER = { reject: 0, needs_edit: 1, keep: 2 } as const

export const BLOCKED: Record<BlockedReason, { refused: string, notice: string, badge: string }> = {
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

const KIND_WORDS: Record<string, string> = {
  character: 'About a character', location: 'Place', relationship: 'Relationship',
  event: 'Event', rule: 'World rule', claim: 'Claim', sentence: 'Statement',
}

// Decide buttons ignore input this long after a decision, until the next candidate has drawn (no double-tap decisions).
const GUARD_MS = 300

// Short label for a document group header so chapters of one book ("A Study in Scarlet — Part I, Chapter IV: …") stay distinct
// in a narrow queue column instead of all truncating to the same book prefix. Full title stays on `title`.
export function shortDocLabel(title: string): string {
  const t = title.trim()
  const m = t.match(/^(.*?)\s*[—–-]\s*(?:Part\s+([IVXLC\d]+)\s*,\s*)?(?:Chapter|Ch\.?)\s+([IVXLC\d]+)(?:\s*[:—–-]\s*(.*))?$/i)
  if (m) {
    const book = m[1]!.replace(/^(?:The|A|An)\s+/i, '').trim()
    const shortBook = book.length > 18 ? (book.split(/\s+/).at(-1) ?? book.slice(0, 18)) : book
    const part = m[2] ? `${m[2]}·` : ''
    return `${shortBook} ${part}${m[3]}`.trim()
  }
  const ch = t.match(/^(?:Part\s+([IVXLC\d]+)\s*,\s*)?(?:Chapter|Ch\.?)\s+([IVXLC\d]+)\s*[:—–-]\s*(.+)$/i)
  if (ch) return `${ch[1] ? `${ch[1]}·` : 'Ch. '}${ch[2]} · ${ch[3]}`
  return t
}

export async function useReviewQueue() {
  const route = useRoute()
  const editor = computed(() => canEdit(useMe().value))
  const qs = (k: string) => (typeof route.query[k] === 'string' && route.query[k] ? route.query[k] as string : undefined)

  // Server-side filters: ?doc=, ?folder=, ?timeline=, ?language=other, ?entity=, ?entity_run=.
  const docFilter = computed(() => qs('doc'))
  const folderFilter = computed(() => qs('folder'))
  const timelineFilter = computed(() => qs('timeline'))
  const languageFilter = computed(() => qs('language') === 'other')
  const entityFilter = computed(() => qs('entity'))
  const runFilter = computed(() => qs('entity_run'))
  const filtered = computed(() => !!docFilter.value || !!folderFilter.value || !!timelineFilter.value || languageFilter.value || !!entityFilter.value || !!runFilter.value)

  // Entity grouping is the default (suggestions of one entity belong together); Document and None are the other choices.
  const group = computed<ReviewGroup>(() => (GROUPS.includes(qs('group') as ReviewGroup) ? qs('group') as ReviewGroup : 'entity'))
  const view = computed<'waiting' | 'rejected'>(() => (qs('view') === 'rejected' ? 'rejected' : 'waiting'))

  // Start all requests before the first await so SSR & hydration receive everything together (no placeholder filter chip).
  const pendingF = useFetch('/api/facts', {
    query: computed(() => ({
      status: 'pending',
      doc: docFilter.value,
      folder: folderFilter.value,
      timeline: timelineFilter.value,
      language: languageFilter.value ? 'other' : undefined,
      entity: entityFilter.value,
      entity_run: runFilter.value,
    })),
  })
  const rejectedF = useFetch('/api/facts', { key: 'review-rejected', query: { status: 'rejected' } })
  const statsF = useFetch('/api/stats', { key: 'stats' })
  const runF = useAsyncData('review-entity-run', () => (runFilter.value ? $fetch(`/api/entity-runs/${runFilter.value}`).catch(() => null) : Promise.resolve(null)), { watch: [runFilter] })
  const entitiesF = useEntityList()
  const { data: entityList } = entitiesF
  const entityLookup = useEntityLookup()
  const entityById = computed(() => new Map((entityList.value ?? []).map(e => [e.id, e])))
  const listedName = (id: string | undefined) => (id ? entityById.value.get(id)?.name : undefined)
  const entityNameF = useAsyncData('review-entity-name', () => (entityFilter.value && !listedName(entityFilter.value)
    ? $fetch('/api/entities').then(l => l.find(e => e.id === entityFilter.value)?.name ?? null).catch(() => null)
    : Promise.resolve(null)), { watch: [entityFilter] })

  const { data: pending, refresh } = pendingF
  const { data: rejected, refresh: refreshRejected } = rejectedF
  const { data: stats } = statsF
  const { data: filterRun } = runF
  const { data: fetchedEntityName } = entityNameF

  type Cand = NonNullable<typeof pending.value>[number]
  type Rej = NonNullable<typeof rejected.value>[number]

  const entityFilterName = computed(() => listedName(entityFilter.value) ?? fetchedEntityName.value ?? 'this entity')
  const runFilterText = computed(() => {
    const r = filterRun.value
    if (!r) return 'one Create entity run'
    const who = r.results.map(x => x.entity?.name ?? x.name)
    return `Create entity${who.length ? ` for ${who.join(', ')}` : ''} on “${r.document.title ?? 'a document'}”${r.instruction ? ` (“${r.instruction}”)` : ''}`
  })

  // ---- Plain words, kind words, source standing, blocked reasons --------------------------------------------------------
  const plain = useFactText()
  const plainText = (f: FactTextInput) => plain(f)
  function kindWord(f: { kind: string, predicate: string }) {
    if (f.kind === 'claim') return 'Claim'
    const a = attributeOf(f)
    if (a) return a.key === 'location_at' ? 'Where they are' : 'Who they are'
    if (f.kind === 'character' && isDetailPredicate(f.predicate)) return 'Who they are'
    return KIND_WORDS[f.kind] ?? f.kind
  }
  const { standing: sourceLabel } = useDocumentTypes()
  const citeEv = (f: { evidence: any[] }) => f.evidence.find((e: any) => !!e.verified) ?? f.evidence[0]
  const sourceType = (f: { evidence: any[] }) => {
    const ev = citeEv(f)
    return ev?.source?.type ? sourceLabel({ ...ev.source, kind: ev.document_kind }) : ''
  }
  const verified = (f: { evidence: { verified: unknown }[] }) => f.evidence.some(e => !!e.verified)
  const blockedReason = (f: { evidence: any[] }): BlockedReason =>
    f.evidence.find((e: any) => !e.verified && e.blocked_reason === 'repeated')?.blocked_reason
    ?? f.evidence.find((e: any) => !e.verified && e.blocked_reason === 'fragment')?.blocked_reason
    ?? 'missing'
  // A keep read before canon about its names changed is stale: no verdict, like bulk accept.
  const verdictOf = (f: Cand) => (f.critic?.current && !(f.critic.verdict === 'keep' && f.critic.canon_changed) ? f.critic.verdict : null)
  const aiFlagged = (f: Cand) => !!criticFlag(f.critic)
  const publishedClash = (f: Cand) => (f.published_contradictions?.length ?? 0) > 0
  const dupIds = (f: Cand): string[] => ('dup_with' in f && Array.isArray(f.dup_with) ? f.dup_with : [])
  // Any open duplicate partner not yet decided on this visit (mirrors server-side accept-verified even when filtered).
  const hasDuplicate = (f: Cand) => dupIds(f).some(id => !decided[id])
  const bulkEligible = (f: Cand) => verified(f) && !aiFlagged(f) && !publishedClash(f) && !hasDuplicate(f)
  const lowConfidence = (f: { confidence: number | null }) => f.confidence != null && f.confidence < 0.7

  // ---- Decisions on this visit ------------------------------------------------------------------------------------------
  // A decided row stays in the queue where it was, at the same height, until the group or a filter changes (or Hide done).
  const decided = reactive<Record<string, { decision: Decision, row: Cand, mergedIntoId?: string, mergedIntoN?: number }>>({})
  const hidden = reactive(new Set<string>())
  const rowHeights = reactive<Record<string, number>>({})
  const freeze = (id: string) => {
    if (!import.meta.client) return
    const el = document.querySelector<HTMLElement>(`.rv-queue [data-id="${CSS.escape(id)}"]`)
    if (el) rowHeights[id] = el.getBoundingClientRect().height
  }

  const live = computed(() => (pending.value ?? []) as Cand[])
  const waiting = computed(() => live.value.filter(f => !decided[f.id]))
  const criticFilter = ref<'all' | CriticVerdict | 'none'>('all')
  const criticFirst = ref(false)
  const filterNotice = ref('')
  const anyFilter = computed(() => filtered.value || criticFilter.value !== 'all')
  const criticCount = (v: CriticVerdict | 'none') => waiting.value.filter(f => (verdictOf(f) ?? 'none') === v).length
  const shownWaiting = computed(() => (criticFilter.value === 'all' ? waiting.value : waiting.value.filter(f => (verdictOf(f) ?? 'none') === criticFilter.value)))
  const total = computed(() => (stats.value ? stats.value.canon - stats.value.authored_canon + stats.value.rejected + stats.value.pending : waiting.value.length))
  const reviewed = computed(() => Math.max(0, total.value - waiting.value.length))
  const tally = computed(() => {
    const all = Object.values(decided)
    return { all: all.length, accepted: all.filter(d => d.decision === 'accepted').length, rejected: all.filter(d => d.decision === 'rejected' || d.decision === 'merged').length }
  })
  const waitingTotal = computed(() => (filtered.value && stats.value ? Math.max(stats.value.pending, waiting.value.length) : waiting.value.length))
  const elsewhere = computed(() => Math.max(0, waitingTotal.value - shownWaiting.value.length))

  // ---- Stable row order across refreshes --------------------------------------------------------------------------------
  const order = ref<string[]>([])
  function reconcile() {
    const fresh = live.value.map(f => f.id)
    const freshSet = new Set(fresh)
    const kept = order.value.filter(id => freshSet.has(id) || decided[id])
    const have = new Set(kept)
    fresh.forEach((id, i) => {
      if (have.has(id)) return
      const before = fresh.slice(0, i).reverse().find(x => have.has(x))
      kept.splice(before ? kept.indexOf(before) + 1 : 0, 0, id)
      have.add(id)
    })
    order.value = kept
  }
  watch(live, reconcile, { immediate: true })
  watch([docFilter, folderFilter, timelineFilter, languageFilter, entityFilter, runFilter, group], () => {
    for (const id of Object.keys(decided)) hidden.add(id)
    filterNotice.value = ''
  })
  watch(criticFilter, (v) => {
    if (v !== 'all') filterNotice.value = ''
  })

  // ---- Rows, groups and numbers -----------------------------------------------------------------------------------------
  const byId = computed(() => {
    const m = new Map<string, Cand>()
    for (const [id, d] of Object.entries(decided)) m.set(id, d.row)
    for (const f of live.value) m.set(f.id, f)
    return m
  })
  /** Waiting duplicate partners of `f` currently on screen, in queue order. */
  const dupPartners = (f?: Cand | null): Cand[] => {
    if (!f) return []
    const ids = dupIds(f)
    if (!ids.length) return []
    const set = new Set(ids.filter(id => !decided[id]))
    if (!set.size) return []
    const inOrder = flat.value.filter(r => !r.decision && set.has(r.f.id)).map(r => r.f)
    if (inOrder.length === set.size) return inOrder
    const have = new Set(inOrder.map(x => x.id))
    for (const id of set) {
      if (have.has(id)) continue
      const row = byId.value.get(id)
      if (row && !decided[id]) inOrder.push(row)
    }
    return inOrder
  }
  const cleanName = (s: string) => s.replace(/\s*\(unnamed\)\s*$/i, '').trim()
  // Entity grouping: under an ?entity= filter every candidate stays in one group under that entity's title; otherwise any
  // name belonging to a wiki page (title, analysis name, alias or merged name) groups under that page's title.
  function entityGroupOf(f: Cand): { key: string, label: string } {
    if (entityFilter.value) return { key: `ent:${entityFilter.value}`, label: entityFilterName.value }
    const byIdMap = entityById.value
    const keptPage = f.kept_on?.id ? byIdMap.get(f.kept_on.id) : undefined
    if (keptPage) return { key: `ent:${keptPage.id}`, label: keptPage.name }
    const subId = f.identity.find(i => i.role === 'subject')?.entity_id
    const subPage = subId ? byIdMap.get(subId) : undefined
    if (subPage) return { key: `ent:${subPage.id}`, label: subPage.name }
    const raw = cleanName(
      f.kept_on?.name
      ?? f.identity.find(i => i.role === 'subject')?.to
      ?? (f.kind === 'claim' && f.speaker ? f.speaker : f.subject)
      ?? '',
    )
    const byName = raw ? entityLookup.value.byName.get(normName(raw)) : undefined
    if (byName) return { key: `ent:${byName.id}`, label: byName.name }
    return { key: `name:${normName(raw) || 'other'}`, label: raw || 'Other' }
  }
  const docOf = (f: Cand) => citeEv(f)?.document_key ?? citeEv(f)?.document_id ?? ''
  const keyOf = (f: Cand) => (group.value === 'entity' ? entityGroupOf(f).key : group.value === 'document' ? docOf(f) : '')
  const fullLabelOf = (f: Cand) => (group.value === 'entity' ? entityGroupOf(f).label : group.value === 'document' ? citeEv(f)?.document_title ?? 'No source' : '')
  const shortLabelOf = (f: Cand) => {
    const full = fullLabelOf(f)
    return group.value === 'document' ? shortDocLabel(full) : full
  }

  type Row = { f: Cand, n: number, decision?: Decision, mergedIntoId?: string, mergedIntoN?: number, group: string }
  type Group = { key: string, label: string, fullLabel: string, rows: Row[], left: number, verified: number }

  const groups = computed<Group[]>(() => {
    let list = order.value.map(id => byId.value.get(id)!).filter(f => f && !hidden.has(f.id))
    if (criticFilter.value !== 'all') list = list.filter(f => decided[f.id] || (verdictOf(f) ?? 'none') === criticFilter.value)
    if (criticFirst.value) {
      const rank = (f: Cand) => { const v = verdictOf(f); return v ? CRITIC_ORDER[v] : 3 }
      list = list.map((f, i) => ({ f, i })).sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i).map(x => x.f)
    }
    const out: Group[] = []
    const at = new Map<string, Group>()
    for (const f of list) {
      const key = keyOf(f)
      let g = at.get(key)
      if (!g) {
        g = { key, label: shortLabelOf(f), fullLabel: fullLabelOf(f), rows: [], left: 0, verified: 0 }
        at.set(key, g)
        out.push(g)
      }
      const d = decided[f.id]
      g.rows.push({ f, n: 0, decision: d?.decision, mergedIntoId: d?.mergedIntoId, mergedIntoN: d?.mergedIntoN, group: key })
      if (!d) {
        g.left++
        if (bulkEligible(f)) g.verified++
      }
    }
    let n = 0
    for (const g of out) for (const r of g.rows) r.n = ++n
    return out
  })
  const flat = computed(() => groups.value.flatMap(g => g.rows))
  const numberOf = (id?: string) => flat.value.find(r => r.f.id === id)?.n
  const doneCount = computed(() => flat.value.filter(r => r.decision).length)

  // ---- Selection --------------------------------------------------------------------------------------------------------
  const selectedId = ref<string | undefined>(qs('c') ?? qs('fact'))
  watch(() => [route.query.c, route.query.fact], ([c, fact]) => {
    const v = (typeof c === 'string' && c) || (typeof fact === 'string' && fact)
    if (v) selectedId.value = v
  })
  const rejectedRows = computed(() => (rejected.value ?? []) as Rej[])
  const current = computed<Cand | undefined>(() => {
    if (view.value === 'rejected') return undefined
    const r = flat.value.find(x => x.f.id === selectedId.value) ?? flat.value.find(x => !x.decision) ?? flat.value[0]
    return r?.f
  })
  const currentRow = computed(() => flat.value.find(r => r.f.id === current.value?.id))
  const currentRejected = computed(() => (view.value === 'rejected' ? rejectedRows.value.find(f => f.id === selectedId.value) ?? rejectedRows.value[0] : undefined))
  const index = computed(() => flat.value.findIndex(r => r.f.id === current.value?.id))
  const nextUndecided = (from: number, step = 1) => {
    for (let i = from + step; i >= 0 && i < flat.value.length; i += step) if (!flat.value[i]!.decision) return flat.value[i]!.f.id
  }

  // When an AI-note filter runs out of undecided rows, reset it back to "all" so the reviewer is never trapped while more wait.
  function resetEmptyCriticFilter(selectNext = false) {
    const cf = criticFilter.value
    if (cf === 'all' || criticCount(cf) > 0) return false
    criticFilter.value = 'all'
    if (waiting.value.length > 0) {
      const label = cf === 'none' ? 'No note yet' : CRITIC_LABEL[cf]
      filterNotice.value = `No waiting candidates match “${label}”; AI note filter reset to All.`
      if (selectNext && (!current.value || decided[current.value.id])) {
        selectedId.value = flat.value.find(x => !x.decision)?.f.id
      }
    }
    return true
  }
  watch([waiting, criticFilter], () => resetEmptyCriticFilter(true))

  // ---- Forms ------------------------------------------------------------------------------------------------------------
  const mode = ref<Mode>('idle')
  const form = reactive({ statement: '', subject: '', predicate: '', object: '', time_from: '', time_to: '', approximate: false, rationale: '' })
  const calendar = useStoryCalendar(() => current.value?.timeline_id)
  const timeError = (v: string) => (v.trim() && !calendar.toStory(v) ? calendar.hint() : '')
  const timeAtOpen = ref('')
  const timeOf = () => JSON.stringify([form.time_from.trim(), form.time_to.trim(), form.approximate])
  const error = ref('')
  const isBlockedError = computed(() => Object.values(BLOCKED).some(b => b.refused === error.value))
  const busy = ref(false)
  const guardUntil = ref(0)
  const guarded = () => busy.value || Date.now() < guardUntil.value

  // Published canon contradictions:
  // - in idle mode, shown before clicking Accept (from /api/facts) or after a 409 CONTRADICTS_PUBLISHED;
  // - in edit mode, only what the server answered for this edit; any change of a field clears it and the tick.
  const pubExtra = ref<PublishedHit[]>([])
  const ackPublished = ref(false)
  const pubAckNotice = ref('')
  const clearPublishedAck = () => { pubExtra.value = []; ackPublished.value = false; pubAckNotice.value = '' }
  // Possible-duplicate compare dialog & "Edit the wording" merge-in-edit state (reuses the page's EditForm, no second form).
  const comparing = ref<{ aId: string, bId: string } | null>(null)
  const pendingMerge = ref<{ keepId: string, absorbId: string, keepFp: string, absorbFp: string, absorbN?: number, absorbStatement: string } | null>(null)
  watch(() => current.value?.id, (id) => {
    if (pendingMerge.value && pendingMerge.value.keepId === id) return
    pendingMerge.value = null
    mode.value = 'idle'
    error.value = ''
    clearPublishedAck()
  })
  watch(() => [form.statement, form.subject, form.predicate, form.object, form.time_from, form.time_to, form.approximate], () => {
    if (mode.value === 'edit' && pubExtra.value.length) {
      clearPublishedAck()
      error.value = ''
    }
  })
  watch(ackPublished, (v) => { if (v) pubAckNotice.value = '' })
  const pubHits = computed<PublishedHit[]>(() => (
    mode.value === 'edit'
      ? pubExtra.value
      : (pubExtra.value.length ? pubExtra.value : ((current.value?.published_contradictions ?? []) as PublishedHit[]))
  ))
  // Quiet finished-Work notice: shown only when there is no published contradiction and not editing. Never blocks Accept or bulk accept.
  const finHits = computed<FinishedHit[]>(() => (
    mode.value === 'edit' || pubHits.value.length > 0
      ? []
      : (((current.value as (Cand & { finished_contradictions?: FinishedHit[] }) | undefined)?.finished_contradictions ?? []) as FinishedHit[])
  ))
  const needsPublishedAck = computed(() => pubHits.value.length > 0 && !ackPublished.value)

  const shownTime = (t: ReturnType<typeof splitTimeLabel>) => ({ ...t, from: calendar.label(t.from), to: calendar.label(t.to) })
  let opened = { own: splitTimeLabel(''), put: splitTimeLabel(''), shown: { from: '', to: '' } }
  function relabelOpened() {
    const shown = { from: calendar.label(opened.put.from), to: calendar.label(opened.put.to) }
    if (form.time_from === opened.shown.from) form.time_from = shown.from
    if (form.time_to === opened.shown.to) form.time_to = shown.to
    opened.shown = shown
    const own = shownTime(opened.own)
    timeAtOpen.value = JSON.stringify([own.from.trim(), own.from ? own.to.trim() : own.to.trim(), own.approximate])
  }
  function open(m: Mode, prefill?: CriticSuggestion | null, allowUnverified = false) {
    const f = current.value
    if (!f || guarded() || decided[f.id]) return false
    if (m === 'edit' && !verified(f) && !allowUnverified) { error.value = BLOCKED[blockedReason(f)].refused; return false }
    error.value = ''
    clearPublishedAck()
    const own = splitTimeLabel(f.time_label)
    const t = shownTime(own)
    const answer = (predicate: string, object: string | null | undefined) => object || (isDetailPredicate(predicate) ? f.value ?? '' : '')
    Object.assign(form, { statement: f.statement, subject: f.subject, predicate: f.predicate, object: answer(f.predicate, f.object), time_from: t.from, time_to: t.to, approximate: t.approximate, rationale: '' })
    timeAtOpen.value = timeOf()
    if (prefill) {
      const s = prefill.time === undefined ? t : shownTime(splitTimeLabel(prefill.time))
      Object.assign(form, { statement: prefill.statement, subject: prefill.subject, predicate: prefill.predicate, object: answer(prefill.predicate, prefill.object), time_from: s.from, time_to: s.to, approximate: s.approximate, rationale: 'AI critic suggestion' })
    }
    opened = { own, put: prefill && prefill.time !== undefined ? splitTimeLabel(prefill.time) : own, shown: { from: form.time_from, to: form.time_to } }
    mode.value = m
    return true
  }
  function cancel() { pendingMerge.value = null; mode.value = 'idle'; error.value = ''; clearPublishedAck() }

  function openCompare(aId: string, bId?: string) {
    if (!editor.value || guarded()) return false
    const a = byId.value.get(aId)
    if (!a || decided[a.id]) return false
    const partner = bId ? byId.value.get(bId) : dupPartners(a)[0]
    if (!partner || decided[partner.id]) return false
    comparing.value = { aId: a.id, bId: partner.id }
    return true
  }

  function startEditMerge(keepId: string, absorbId: string) {
    const keep = byId.value.get(keepId)
    const absorb = byId.value.get(absorbId)
    if (!keep || !absorb || decided[keep.id] || decided[absorb.id]) return false
    pendingMerge.value = {
      keepId: keep.id,
      absorbId: absorb.id,
      keepFp: candidateFingerprint(keep),
      absorbFp: candidateFingerprint(absorb),
      absorbN: numberOf(absorb.id),
      absorbStatement: absorb.statement,
    }
    selectedId.value = keep.id
    const ok = open('edit', null, verified(absorb))
    if (!ok) { pendingMerge.value = null; return false }
    // When only the absorbed side has a story time, show it in the form so the reviewer can keep, edit or clear it.
    if (!keep.time_label && absorb.time_label) {
      const at = shownTime(splitTimeLabel(absorb.time_label))
      form.time_from = at.from
      form.time_to = at.to
      form.approximate = at.approximate
    }
    return true
  }

  async function mergeCandidates(
    keep: Cand,
    absorb: Cand,
    opts: {
      accept?: boolean
      corrected?: Record<string, unknown>
      calendar_version?: string
      timeline_id?: string | null
      acknowledge_published?: string[]
      fingerprints?: { keep: string, absorb: string }
    } = {},
  ) {
    if (!editor.value) return { error: 'View only.' }
    busy.value = true
    error.value = ''
    pubAckNotice.value = ''
    try {
      const res = await $fetch<{
        keep_id: string, absorbed_id: string, status: 'pending' | 'canon', copied: number
        accept_error?: { code: string, message: string, contradictions?: PublishedHit[] }
      }>('/api/facts/merge', {
        method: 'POST',
        body: {
          keep_id: keep.id,
          absorb_id: absorb.id,
          fingerprints: opts.fingerprints ?? { keep: candidateFingerprint(keep), absorb: candidateFingerprint(absorb) },
          corrected: opts.corrected,
          calendar_version: opts.calendar_version,
          timeline_id: opts.timeline_id ?? undefined,
          accept: !!opts.accept,
          ...(opts.acknowledge_published?.length ? { acknowledge_published: opts.acknowledge_published } : {}),
        },
      })
      const keepN = numberOf(keep.id)
      const absorbN = numberOf(absorb.id)
      freeze(absorb.id)
      decided[absorb.id] = { decision: 'merged', row: absorb, mergedIntoId: keep.id, mergedIntoN: keepN }
      ticked.delete(absorb.id)
      const newStmt = typeof opts.corrected?.statement === 'string' && opts.corrected.statement.trim() ? opts.corrected.statement.trim() : keep.statement
      if (res.status === 'canon') {
        freeze(keep.id)
        decided[keep.id] = { decision: 'accepted', row: { ...keep, statement: newStmt } }
        ticked.delete(keep.id)
        refreshEntities()
      }
      last.value = { id: absorb.id, n: absorbN, decision: 'merged', mergedIntoN: keepN, statement: absorb.statement, undo: true }
      comparing.value = null
      pendingMerge.value = null
      mode.value = 'idle'
      clearPublishedAck()
      if (res.accept_error) {
        selectedId.value = keep.id
        if (res.accept_error.code === 'CONTRADICTS_PUBLISHED' && Array.isArray(res.accept_error.contradictions) && res.accept_error.contradictions.length) {
          pubExtra.value = res.accept_error.contradictions
          ackPublished.value = false
        } else {
          error.value = res.accept_error.message
        }
      } else if (res.status === 'canon') {
        advanceFrom(keep.id, false)
      } else {
        selectedId.value = keep.id
        guardUntil.value = Date.now() + GUARD_MS
      }
      settle()
      return { res, error: '' }
    } catch (e: any) {
      const changed = await calendar.changed(e)
      if (changed) { await refresh(); relabelOpened() }
      const msg = changed ?? errorMessage(e)
      if ((e?.data?.data?.code ?? e?.data?.statusMessage) === 'CANDIDATE_CHANGED') await refresh()
      return { error: msg }
    } finally {
      busy.value = false
    }
  }

  async function submitEditMerge(accept: boolean) {
    const pm = pendingMerge.value
    if (!pm || guarded()) return null
    const keep = byId.value.get(pm.keepId)
    const absorb = byId.value.get(pm.absorbId)
    if (!keep || !absorb) { cancel(); return null }
    if (accept && needsPublishedAck.value) {
      pubAckNotice.value = 'Tick the confirmation above to accept this with an open conflict.'
      return null
    }
    const retimed = timeOf() !== timeAtOpen.value
    if (retimed && (timeError(form.time_from) || timeError(form.time_to))) {
      error.value = timeError(form.time_from) || timeError(form.time_to)
      return null
    }
    const r = await mergeCandidates(keep, absorb, {
      accept,
      fingerprints: { keep: pm.keepFp, absorb: pm.absorbFp },
      corrected: {
        statement: form.statement,
        subject: form.subject,
        predicate: form.predicate,
        object: form.object,
        ...(retimed && {
          time_from: calendar.toStory(form.time_from) ?? '',
          time_to: calendar.toStory(form.time_to) ?? '',
          precision: form.approximate ? 'approximate' : 'exact',
        }),
      },
      calendar_version: retimed ? calendar.version() : undefined,
      timeline_id: retimed ? keep.timeline_id : undefined,
      ...(accept && ackPublished.value && pubHits.value.length ? { acknowledge_published: [...new Set(pubHits.value.map(h => h.published_fact_id))] } : {}),
    })
    if (r.error) { error.value = r.error; return null }
    return keep.id
  }

  async function dismissDuplicate(aId: string, bId: string) {
    if (!editor.value) return 'View only.'
    try {
      await $fetch('/api/facts/duplicates/dismiss', { method: 'POST', body: { a_id: aId, b_id: bId } })
      // Update local dup_with right away so counts and badges respond without flicker.
      for (const f of live.value) {
        const list = dupIds(f)
        if (!list.length) continue
        if (f.id === aId) (f as any).dup_with = list.filter(x => x !== bId)
        else if (f.id === bId) (f as any).dup_with = list.filter(x => x !== aId)
      }
      if (comparing.value && ((comparing.value.aId === aId && comparing.value.bId === bId) || (comparing.value.aId === bId && comparing.value.bId === aId))) {
        const a = byId.value.get(comparing.value.aId)
        const next = a ? dupPartners(a).find(p => p.id !== bId && p.id !== aId) : undefined
        comparing.value = next && a ? { aId: a.id, bId: next.id } : null
      }
      await refresh()
      return ''
    } catch (e) {
      return errorMessage(e)
    }
  }

  // ---- Last decision confirmation (inline in decide bar on >= 640px, opaque docked strip on phone; never covers text) ---
  // Undo is for the latest reject or merge (reopens via POST /api/facts/:id/reopen); accept undo is out of scope.
  const last = ref<{ id: string, n?: number, decision: Decision | 'bulk' | 'added' | 'undone', mergedIntoN?: number, statement: string, undo: boolean }>()
  const confirmShown = ref(false)
  let confirmTimer: ReturnType<typeof setTimeout> | undefined
  watch(last, (v) => {
    confirmShown.value = !!v
    clearTimeout(confirmTimer)
    if (v) confirmTimer = setTimeout(() => { confirmShown.value = false }, 8000)
  })
  onBeforeUnmount(() => clearTimeout(confirmTimer))
  const tour = useTourSignal()

  const settle = () => {
    refresh()
    refreshRejected()
    refreshNuxtData(['stats', 'review-language'])
  }

  function advanceFrom(id: string, phone: boolean) {
    const i = flat.value.findIndex(r => r.f.id === id)
    const next = nextUndecided(i) ?? nextUndecided(i, -1)
    if (selectedId.value === id || !selectedId.value) selectedId.value = next
    guardUntil.value = Date.now() + GUARD_MS
    return phone ? next : undefined
  }

  async function decide(decision: 'accept' | 'correct_and_accept' | 'reject') {
    const f = current.value
    if (!f || guarded() || decided[f.id]) return null
    if (decision !== 'reject' && !verified(f)) { error.value = BLOCKED[blockedReason(f)].refused; return null }
    if (decision !== 'reject' && needsPublishedAck.value) {
      pubAckNotice.value = 'Tick the confirmation above to accept this with an open conflict.'
      return null
    }
    if (decision === 'reject' && !form.rationale.trim()) { error.value = 'Say why it is rejected.'; return null }
    const retimed = decision === 'correct_and_accept' && timeOf() !== timeAtOpen.value
    if (retimed && (timeError(form.time_from) || timeError(form.time_to))) { error.value = timeError(form.time_from) || timeError(form.time_to); return null }
    busy.value = true
    error.value = ''
    pubAckNotice.value = ''
    try {
      await $fetch(`/api/facts/${f.id}/review`, {
        method: 'POST',
        body: {
          decision,
          rationale: mode.value === 'idle' ? undefined : form.rationale,
          corrected: decision === 'correct_and_accept'
            ? {
                statement: form.statement,
                subject: form.subject,
                predicate: form.predicate,
                object: form.object,
                ...(retimed && {
                  time_from: calendar.toStory(form.time_from) ?? '',
                  time_to: calendar.toStory(form.time_to) ?? '',
                  precision: form.approximate ? 'approximate' : 'exact',
                }),
              }
            : undefined,
          calendar_version: retimed ? calendar.version() : undefined,
          timeline_id: retimed ? f.timeline_id : undefined,
          ...(decision !== 'reject' && ackPublished.value && pubHits.value.length
            ? { acknowledge_published: [...new Set(pubHits.value.map(h => h.published_fact_id))] }
            : {}),
        },
      })
    } catch (e: any) {
      if ((e?.data?.statusMessage ?? e?.data?.data?.code) === 'CONTRADICTS_PUBLISHED' && Array.isArray(e?.data?.data?.contradictions) && e.data.data.contradictions.length) {
        pubExtra.value = e.data.data.contradictions
        ackPublished.value = false
        pubAckNotice.value = ''
        error.value = ''
        return null
      }
      const changed = await calendar.changed(e)
      if (changed) { await refresh(); relabelOpened() }
      error.value = changed ?? errorMessage(e)
      return null
    } finally {
      busy.value = false
    }
    clearPublishedAck()
    const d: Decision = decision === 'reject' ? 'rejected' : 'accepted'
    const statement = decision === 'correct_and_accept' ? form.statement : f.statement
    const n = numberOf(f.id)
    filterNotice.value = ''
    freeze(f.id)
    decided[f.id] = { decision: d, row: decision === 'correct_and_accept' ? { ...f, statement } : f }
    resetEmptyCriticFilter(false)
    last.value = { id: f.id, n, decision: d, statement, undo: d === 'rejected' }
    tour.value = { did: d, id: f.id }
    mode.value = 'idle'
    settle()
    if (d === 'accepted') refreshEntities()
    return f.id
  }

  // ---- Reopen (Rejected view) and Reject / Merge Undo -------------------------------------------------------------------
  const reopening = ref<string>()
  const reopenError = ref('')
  const reopenNotice = ref('')
  async function reopen(id: string) {
    reopening.value = id
    reopenError.value = ''
    reopenNotice.value = ''
    try {
      const res = await $fetch<{ id: string, status: string, merge_undone?: { survivor_id: string, evidence_removed: number, survivor_status: string } }>(`/api/facts/${id}/reopen`, { method: 'POST', body: {} })
      delete decided[id]
      delete rowHeights[id]
      hidden.delete(id)
      if (res.merge_undone?.survivor_status === 'canon') {
        reopenNotice.value = 'Reopened. The kept fact is already canon, so its quotes stay there.'
      }
      await Promise.all([refresh(), refreshRejected()])
      refreshNuxtData(['stats', 'review-language'])
      return true
    } catch (e) {
      reopenError.value = errorMessage(e)
      return false
    } finally {
      reopening.value = undefined
    }
  }
  async function undo() {
    const l = last.value
    if (!l?.undo || reopening.value) return
    const ok = await reopen(l.id)
    if (!ok) return
    selectedId.value = l.id
    const verb = l.decision === 'merged' ? 'merge' : 'reject'
    last.value = { id: l.id, n: l.n, undo: false, decision: 'undone', statement: l.n ? `Undid ${verb} of #${l.n}` : `Back in the queue: ${l.statement}` }
  }

  // ---- Bulk accept (verified, not AI-flagged, not contradicting published canon, no open duplicate question) ------------
  // Works per group, per active filter (all waiting rows on screen, AI-note filter included), or on ticked rows in Select mode.
  const bulk = ref<{ scope: string, rows: Cand[], blocked: number, aiFlagged: number, aiReject: number, aiEdit: number, published: number, duplicates: number }>()
  const selecting = ref(false)
  const ticked = reactive(new Set<string>())
  watch(criticFilter, () => {
    const visibleIds = new Set(shownWaiting.value.map(f => f.id))
    for (const id of [...ticked]) if (!visibleIds.has(id)) ticked.delete(id)
  })
  const bulkReadyCount = computed(() => shownWaiting.value.filter(bulkEligible).length)

  function bulkFrom(rows: Cand[], scope: string) {
    const open = rows.filter(f => !decided[f.id])
    const ok = open.filter(bulkEligible)
    const flagged = open.filter(f => verified(f) && aiFlagged(f))
    const aiReject = flagged.filter(f => criticFlag(f.critic) === 'reject').length
    const published = open.filter(f => verified(f) && !aiFlagged(f) && publishedClash(f)).length
    const duplicates = open.filter(f => verified(f) && !aiFlagged(f) && !publishedClash(f) && hasDuplicate(f)).length
    bulk.value = {
      scope,
      rows: ok,
      blocked: open.filter(f => !verified(f)).length,
      aiFlagged: flagged.length,
      aiReject,
      aiEdit: flagged.length - aiReject,
      published,
      duplicates,
    }
  }
  const groupOf = (id?: string) => groups.value.find(g => g.rows.some(r => r.f.id === id))
  function bulkGroup(key?: string) {
    const g = key !== undefined ? groups.value.find(x => x.key === key) : groupOf(current.value?.id)
    if (!g || !editor.value) return
    bulkFrom(g.rows.map(r => r.f), group.value === 'none' ? 'the queue' : g.fullLabel)
  }
  function bulkAll() {
    if (!editor.value) return
    const scope = criticFilter.value !== 'all' ? 'this filter'
      : runFilter.value ? runFilterText.value
      : entityFilter.value ? `${entityFilterName.value}’s candidates`
      : filtered.value ? 'this filter'
      : 'the queue'
    bulkFrom(shownWaiting.value, scope)
  }
  function bulkTicked() {
    const rows = shownWaiting.value.filter(f => ticked.has(f.id))
    if (editor.value) bulkFrom(rows, counted(rows.length, 'selected candidate'))
  }
  async function acceptBulk(rows: Cand[]) {
    filterNotice.value = ''
    const r = { accepted: [] as string[], skipped: [] as { id: string, reason: string }[], changed: [] as string[], error: '' }
    for (let i = 0; i < rows.length; i += BULK_MAX) {
      const items = rows.slice(i, i + BULK_MAX).map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) }))
      try {
        const part = await $fetch('/api/facts/accept-verified', { method: 'POST', body: { items } })
        for (const id of part.accepted) {
          const f = byId.value.get(id)
          freeze(id)
          if (f) decided[id] = { decision: 'accepted', row: f }
          ticked.delete(id)
        }
        r.accepted.push(...part.accepted)
        r.skipped.push(...part.skipped)
      } catch (e) {
        const ids: string[] | undefined = (e as { data?: { data?: { changed?: string[] } } }).data?.data?.changed
        if (ids?.length) r.changed = ids
        else r.error = errorMessage(e)
        break
      }
    }
    if (r.accepted.length) {
      last.value = {
        id: '',
        decision: 'bulk',
        statement: `${counted(r.accepted.length, 'candidate')} accepted${r.skipped.length ? ` · ${r.skipped.length} skipped (already decided, quote not found, flagged by the AI, contradicts published canon or possible duplicate)` : ''}`,
        undo: false,
      }
      tour.value = { did: 'bulk' }
      if (!ticked.size) selecting.value = false
      resetEmptyCriticFilter(false)
      if (!current.value || decided[current.value.id]) selectedId.value = flat.value.find(x => !x.decision)?.f.id
      settle()
      refreshEntities()
    }
    if (!r.changed.length && !r.error) {
      if (!r.accepted.length) {
        last.value = {
          id: '',
          decision: 'bulk',
          statement: `${counted(0, 'candidate')} accepted${r.skipped.length ? ` · ${r.skipped.length} skipped (already decided, quote not found, flagged by the AI, contradicts published canon or possible duplicate)` : ''}`,
          undo: false,
        }
        tour.value = { did: 'bulk' }
        if (!ticked.size) selecting.value = false
        settle()
      }
      bulk.value = undefined
    }
    return r
  }

  // ---- AI notes ---------------------------------------------------------------------------------------------------------
  const criticBusy = ref(false)
  const criticNote = ref('')
  const unread = computed(() => waiting.value.filter(f => verified(f) && (!f.critic?.current || f.critic.canon_changed)))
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

  // ---- Candidate timeline (editors; canon is moved on Canon) ------------------------------------------------------------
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

  function sourceSaved(kind: 'fact' | 'note', r: Record<string, any>) {
    if (kind === 'note') return
    last.value = { id: '', decision: r.to === 'canon' ? 'accepted' : 'added', statement: r.statement, undo: false }
    refresh()
    refreshNuxtData(['stats', 'review-language'])
    if (r.to === 'canon') refreshEntities()
  }

  await Promise.all([pendingF, rejectedF, statsF, runF, entitiesF, entityNameF])
  reconcile()

  return {
    editor, docFilter, folderFilter, timelineFilter, languageFilter, entityFilter, runFilter, filtered, anyFilter,
    entityFilterName, runFilterText, group, view, pending, rejected: rejectedRows, stats, byId,
    refresh, refreshRejected, rowHeights, plainText, kindWord, sourceType, verified, blockedReason, isBlockedError,
    citeEv, verdictOf, aiFlagged, publishedClash, hasDuplicate, dupPartners, bulkEligible, bulkReadyCount, lowConfidence, decided, hidden, waiting, shownWaiting, total, reviewed, tally,
    waitingTotal, elsewhere, criticFilter, criticFirst, criticCount, filterNotice, groups, flat, numberOf, doneCount, selectedId, current,
    currentRow, currentRejected, index, nextUndecided, mode, form, calendar, timeError, error, busy, guarded, open, cancel,
    comparing, openCompare, pendingMerge, startEditMerge, mergeCandidates, submitEditMerge, dismissDuplicate,
    pubExtra, ackPublished, pubHits, finHits, needsPublishedAck, pubAckNotice,
    last, confirmShown, decide, advanceFrom, reopening, reopenError, reopenNotice, reopen, undo, bulk, selecting, ticked,
    bulkGroup, bulkAll, bulkTicked, acceptBulk, groupOf, criticBusy, criticNote, unread, askCritic, moveError,
    moveCandidate, sourceSaved,
  }
}

export type ReviewQueue = Awaited<ReturnType<typeof useReviewQueue>>
export const REVIEW_KEY: InjectionKey<ReviewQueue> = Symbol('review')
export function useReview(): ReviewQueue {
  const q = inject(REVIEW_KEY)
  if (!q) throw new Error('useReview() outside the Review page')
  return q
}
