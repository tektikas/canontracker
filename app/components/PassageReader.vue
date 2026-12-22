<script setup lang="ts">
import type { SelectionMode, TextSelection } from './SelectionDialog.vue'

// A source document read as passages with line numbers. `active` highlights one passage; `quote` marks the cited words inside it.
// `clamp` (the review split view): only the passages around the active one show (3 each side), with an inline Show more context /
// Show less that widens it in the page's flow. The reader never scrolls inside itself.
// `annotate`: selecting words offers "Add fact", "Add entity" and "Add note" (keys F, E and N). `research`: it offers "Research this"
// (key R), which opens the chat in Research mode with the selection quoted, and "Check continuity" (key C), which checks the
// selection against canon in the chat (Canon mode). `notes` puts a marker beside passages that have one.
const props = defineProps<{
  doc: { id?: string, title?: string, content: string, passages: Record<string, any>[], timeline_id?: string | null }
  active?: string | null, quote?: string, clamp?: boolean, leadSentence?: boolean, noKeys?: boolean, annotate?: boolean, research?: boolean
  /** Other cited quotes in the active passage, marked lighter (overlapping quotes stay visible; full view only, not `clamp`). */
  also?: string[]
  notes?: { id: string, anchor: string | null, status: string }[]
}>()
const emit = defineEmits<{ saved: [kind: 'fact' | 'note', result: Record<string, any>], notes: [passageId: string] }>()

// Line gutter grows with the longest label ("1204–1206" must not run into the text).
const gutter = computed(() => (timed.value ? '10ch' : `${Math.max(3, ...props.doc.passages.map(p => String(p.start_line).length + (p.end_line !== p.start_line ? String(p.end_line).length + 1 : 0))) + 1}ch`))
// A recording's transcript: each passage is one transcribed turn and plays from its start time instead of showing a line number.
const timed = computed(() => props.doc.passages.some(p => p.start_ms != null))
const lines = computed(() => props.doc.content.split('\n'))
const heading = (p: Record<string, any>) => /^#{1,6}\s/.test(lines.value[p.start_line - 1] ?? '')

// Verified quotes are stored as the passage's exact characters, so a plain indexOf finds the cited words.
function marked(p: Record<string, any>): [number, number] | null {
  if (p.id !== props.active || !props.quote) return null
  const i = p.text.indexOf(props.quote)
  return i < 0 ? null : [i, i + props.quote.length]
}
const notesAt = (id: string) => props.notes?.filter(n => n.anchor === id) ?? []
function softMarks(p: Record<string, any>): [number, number][] {
  if (p.id !== props.active || props.clamp || !props.also?.length) return []
  return props.also.filter(q => q && q !== props.quote).map((q) => { const i = p.text.indexOf(q); return i < 0 ? null : [i, i + q.length] as [number, number] }).filter((x): x is [number, number] => !!x)
}

// One margin mark per passage, shaped by its most pressing note: open (note), ready (check), only done ones (filled check).
const MARK = {
  open: { icon: 'note', label: 'open' }, ready: { icon: 'check', label: 'ready' }, done: { icon: 'checked', label: 'done' },
} as const
const markOf = (id: string) => {
  const ns = notesAt(id)
  if (!ns.length) return null
  const status = (['open', 'ready', 'done'] as const).find(s => ns.some(n => n.status === s))!
  const n = ns.filter(x => x.status === status).length
  return { status, n, ...MARK[status], aria: `${n} ${MARK[status].label} ${n === 1 ? 'note' : 'notes'} on this passage${ns.length > n ? `, ${ns.length} in all` : ''}` }
}

const root = ref<HTMLElement>()

// The clamped window (`clamp`), capped by characters, never by "the rest of the document": the cited passage first, cut around the quoted
// words when it is long (a passage can run to thousands of characters), then its neighbours, the one after before the one before, a
// long one cut with a fade, until FIRST characters show (and at most SIDE passages each side). Each "Show more context" adds STEP
// characters and SIDE more passages each side; "Open document" is the way to the whole text. No active passage: the first passages.
const FIRST = 900
const STEP = 1200
const SIDE = 3
const steps = defineModel<number>('steps', { default: 0 })
watch(() => [props.active, props.doc.id, props.quote] as const, () => { steps.value = 0 })
type Piece = { p: Record<string, any>, text: string, mark: [number, number] | null, head: boolean, tail: boolean }
// Cut at a word edge, never inside a word.
const wordStart = (t: string, i: number) => { if (i <= 0) return 0; const j = t.slice(i, i + 40).search(/\s/); return j < 0 ? i : i + j + 1 }
const wordEnd = (t: string, i: number) => { if (i >= t.length) return t.length; const j = t.slice(Math.max(0, i - 40), i).search(/\s\S*$/); return j < 0 ? i : Math.max(0, i - 40) + j }
function piece(p: Record<string, any>, from: number, to: number, mark: [number, number] | null): Piece {
  const t = String(p.text)
  return { p, text: t.slice(from, to), mark: mark && mark[0] >= from ? [mark[0] - from, Math.min(mark[1], to) - from] : mark ? [0, Math.max(0, Math.min(mark[1], to) - from)] : null, head: from > 0, tail: to < t.length }
}
// Clean sentence start before a quote on the first clamped phone view: at most one sentence before the quote, never a fragment.
function leadStart(t: string, m0: number) {
  const starts = [0]
  for (const hit of t.matchAll(/[.!?]["'”’)\]]*\s+/g)) {
    const pos = hit.index! + hit[0].length
    if (pos <= m0) starts.push(pos)
    else break
  }
  const cur = starts.at(-1) ?? 0
  const prev = starts.length >= 2 ? starts.at(-2)! : 0
  if (m0 - prev <= 220) return prev
  if (m0 - cur <= 220) return cur
  return wordStart(t, Math.max(cur, m0 - 120))
}
const view = computed<{ pieces: Piece[], more: boolean }>(() => {
  const ps = props.doc.passages
  const whole = (p: Record<string, any>) => piece(p, 0, String(p.text).length, marked(p))
  if (!props.clamp) return { pieces: ps.map(whole), more: false }
  const budget = FIRST + STEP * steps.value
  const side = SIDE * (steps.value + 1)
  const i = ps.findIndex(p => p.id === props.active)
  const before: Piece[] = []
  const after: Piece[] = []
  let used = 0
  const from = i < 0 ? 0 : i
  const to = i < 0 ? 0 : i + 1
  let cut = false
  let mid: Piece | undefined
  if (i >= 0) {
    const t = String(ps[i]!.text)
    const m = marked(ps[i]!)
    if (props.leadSentence && steps.value === 0 && m) {
      const a = leadStart(t, m[0])
      const endTarget = Math.max(m[1] + 200, a + budget)
      const b = endTarget >= t.length ? t.length : wordEnd(t, Math.min(t.length, endTarget))
      mid = piece(ps[i]!, a, Math.max(b, m[1]), m)
      if (a > 0 || mid.tail) cut = true
    } else if (t.length <= budget) {
      mid = whole(ps[i]!)
    } else {
      const centre = m ? Math.round((m[0] + m[1]) / 2) : 0
      let a = m && m[1] - m[0] >= budget ? m[0] : Math.max(0, Math.min(t.length - budget, centre - Math.round(budget / 2)))
      let b = Math.min(t.length, a + budget)
      a = wordStart(t, a)
      b = wordEnd(t, b)
      mid = piece(ps[i]!, a, b, m)
      cut = true
    }
    used = mid.text.length
  }
  // Neighbours: on the first phone clamped view (`leadSentence` && `steps === 0`), only show text after the cited passage so the
  // quote sits right at the top above the decide bar; Show more context expands both before and after.
  const allowBefore = !(props.leadSentence && steps.value === 0)
  let fwd = to
  let back = from - 1
  const room = () => budget - used
  while (room() > 0 && (after.length < side || (allowBefore && before.length < side)) && (fwd < ps.length || (allowBefore && back >= 0))) {
    const takeAfter = fwd < ps.length && after.length < side && (!allowBefore || before.length >= after.length || back < 0 || before.length >= side)
    const takeBefore = allowBefore && !takeAfter && back >= 0 && before.length < side
    if (!takeAfter && !takeBefore) break
    const p = ps[takeAfter ? fwd : back]!
    const t = String(p.text)
    const left = room()
    const pc = t.length <= left ? whole(p) : takeAfter ? piece(p, 0, wordEnd(t, left), null) : piece(p, wordStart(t, t.length - left), t.length, null)
    if (t.length > left) cut = true
    used += pc.text.length
    if (takeAfter) { after.push(pc); fwd++ } else { before.unshift(pc); back-- }
  }
  const pieces = [...before, ...(mid ? [mid] : []), ...after]
  return { pieces, more: cut || back >= 0 || fwd < ps.length }
})
const shown = computed(() => view.value.pieces)

// Selection → a small toolbar under it. The quote is the selected text as the passage holds it (white-space: pre-wrap keeps
// line breaks), trimmed at the ends; the server checks it again before storing anything.
const sel = ref<(TextSelection & { top: number, left: number }) | { multi: true, top: number, left: number } | null>(null)
const open = ref<{ selection: TextSelection, mode: SelectionMode } | null>(null)
const textOf = (n: Node | null) => (n?.nodeType === 1 ? n as Element : n?.parentElement)?.closest('.passage .text')
let timer: ReturnType<typeof setTimeout> | undefined
function readSelection() {
  clearTimeout(timer)
  timer = setTimeout(() => {
    const s = getSelection()
    if (!(props.annotate || props.research) || !s || s.isCollapsed || !s.rangeCount || !root.value || open.value) return (sel.value = null)
    const range = s.getRangeAt(0)
    const [a, b] = [textOf(range.startContainer), textOf(range.endContainer)]
    if (!a || !b || !root.value.contains(a) || !root.value.contains(b)) return (sel.value = null)
    const r = range.getBoundingClientRect()
    const pos = { top: Math.min(r.bottom + 8, innerHeight - 56), left: Math.min(Math.max(r.left + r.width / 2, 120), innerWidth - 120) }
    if (a !== b) return (sel.value = { multi: true, ...pos })
    const passage = props.doc.passages.find(p => p.id === a.closest('.passage')!.id)
    const quote = s.toString().trim()
    sel.value = passage && quote && props.doc.id
      ? { doc: { id: props.doc.id, title: props.doc.title ?? '', timeline_id: props.doc.timeline_id ?? 'main' }, passage: { id: passage.id, start_line: passage.start_line, end_line: passage.end_line }, quote, ...pos }
      : null
  }, 120)
}
function start(mode: SelectionMode) {
  const s = sel.value
  if (!s || 'multi' in s) return
  open.value = { selection: { doc: s.doc, passage: s.passage, quote: s.quote }, mode }
  sel.value = null
}
function startChat(mode: 'research' | 'canon') {
  const s = sel.value
  if (!s || 'multi' in s) return
  const lines = `line ${s.passage.start_line}${s.passage.end_line !== s.passage.start_line ? `–${s.passage.end_line}` : ''}`
  openChat({ fresh: true, mode, check: mode === 'canon', quote: { type: 'passage', id: s.passage.id, label: `${s.doc.title}, ${lines}`, quote: s.quote } })
  sel.value = null
}
function onKey(e: KeyboardEvent) {
  if (props.noKeys || !sel.value || 'multi' in sel.value || open.value || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
  if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')) return
  if (props.research && (pressed(e, 'reader.research') || pressed(e, 'reader.continuity'))) {
    e.preventDefault()
    return startChat(pressed(e, 'reader.research') ? 'research' : 'canon')
  }
  const mode = props.annotate && (pressed(e, 'reader.fact') ? 'fact' : pressed(e, 'reader.entity') ? 'entity' : pressed(e, 'reader.note') ? 'note' : undefined)
  if (!mode) return
  e.preventDefault()
  start(mode)
}
function saved(kind: 'fact' | 'note', result: Record<string, any>) {
  open.value = null
  getSelection()?.removeAllRanges()
  emit('saved', kind, result)
}
onMounted(() => {
  if (!props.annotate && !props.research) return
  document.addEventListener('selectionchange', readSelection)
  window.addEventListener('scroll', readSelection, true)
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  document.removeEventListener('selectionchange', readSelection)
  window.removeEventListener('scroll', readSelection, true)
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div ref="root" class="reader" :class="{ clamp }" :style="{ '--gutter': gutter }">
    <div
      v-for="{ p, text, mark, head, tail } in shown" :id="String(p.id)" :key="String(p.id)"
      class="passage" :class="{ active: active === p.id, quoted: !!mark, heading: heading(p), 'cut-head': head, 'cut-tail': tail }"
      :aria-current="active === p.id ? 'location' : undefined"
    >
      <span class="ln">
        <template v-if="p.start_ms != null && doc.id">
          <ClipButton :doc-id="doc.id" :start="p.start_ms" :end="p.end_ms" />
          <span v-if="p.speaker" class="speaker" :title="`Speaker ${p.speaker}`">{{ p.speaker }}</span>
        </template>
        <template v-else>{{ p.start_line }}<template v-if="p.end_line !== p.start_line">–{{ p.end_line }}</template></template>
        <button v-if="markOf(p.id)" type="button" class="note-mark" :class="markOf(p.id)!.status" :aria-label="markOf(p.id)!.aria" :title="markOf(p.id)!.aria" @click="emit('notes', p.id)">
          <UiIcon :name="markOf(p.id)!.icon" :size="14" /><span v-if="markOf(p.id)!.n > 1">{{ markOf(p.id)!.n }}</span>
        </button>
      </span>
      <span class="text">
        <StoryText :text="head ? `…${text}` : text" :mark="mark && head ? [mark[0] + 1, mark[1] + 1] : mark" :soft="head || tail ? undefined : softMarks(p)" />
      </span>
    </div>

    <div v-if="clamp && (view.more || steps > 0)" class="reader-steps">
      <button v-if="view.more" type="button" class="reader-more" @click="steps++">Show more context</button>
      <button v-if="steps > 0" type="button" class="reader-more" @click="steps = 0">Show less</button>
    </div>

    <Teleport v-if="annotate || research" to="body">
    <div v-if="sel" class="sel-bar" role="toolbar" aria-label="Selected text" :style="{ top: `${sel.top}px`, left: `${sel.left}px` }" @pointerdown.prevent>
      <span v-if="'multi' in sel" class="sel-multi">Select words within one paragraph</span>
      <template v-else>
        <template v-if="annotate">
          <button type="button" class="sel-btn" @click="start('fact')"><UiIcon name="canon" :size="16" />Add fact <kbd>{{ keyLabel('reader.fact') }}</kbd></button>
          <button type="button" class="sel-btn" @click="start('entity')"><UiIcon name="entities" :size="16" />Add entity <kbd>{{ keyLabel('reader.entity') }}</kbd></button>
          <button type="button" class="sel-btn" @click="start('note')"><UiIcon name="note" :size="16" />Add note <kbd>{{ keyLabel('reader.note') }}</kbd></button>
        </template>
        <button v-if="research" type="button" class="sel-btn research" @click="startChat('research')"><UiIcon name="research" :size="16" />Research this <kbd>{{ keyLabel('reader.research') }}</kbd></button>
        <button v-if="research" type="button" class="sel-btn" title="Check the selected words against accepted canon" @click="startChat('canon')"><UiIcon name="conflicts" :size="16" />Check continuity <kbd>{{ keyLabel('reader.continuity') }}</kbd></button>
      </template>
    </div>
    <SelectionDialog v-if="open" :selection="open.selection" :mode="open.mode" @close="open = null" @saved="saved" />
    </Teleport>
  </div>
</template>

<style scoped>
.reader { display: grid; gap: 2px; max-width: 72ch; }
/* A cited quote is marked on its own characters (StoryText): its passage keeps the edge that says "here", not a wash over the
   whole paragraph that would read as the quote (c192). */
.passage.quoted.active, .passage.quoted:target { background: none; }
.reader.clamp { max-width: none; }
.reader-more { display: block; justify-self: start; min-height: 36px; margin: 2px 0 0; padding: 0; border: 0; background: none; font: inherit; font-size: var(--text-sm); color: var(--ink); cursor: pointer; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
.reader-more:hover { text-decoration-color: currentColor; }
.reader-more .faint { color: var(--faint); }
.passage.cut-tail .text::after { content: '…'; }
/* A neighbour cut short fades where it was cut; the cited passage shows the quote, never under a fade. */
.passage.cut-tail:not(.active) .text { -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 1.8em), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 1.8em), transparent); }
.passage.cut-head:not(.active) .text { -webkit-mask-image: linear-gradient(to top, #000 calc(100% - 1.8em), transparent); mask-image: linear-gradient(to top, #000 calc(100% - 1.8em), transparent); }
.reader-steps { display: flex; flex-wrap: wrap; gap: 0 var(--s-4); }
@media (max-width: 720px) { .reader-more { min-height: 44px; } }
.passage { grid-template-columns: max(44px, var(--gutter)) 1fr; scroll-margin-top: 96px; }
.passage .ln { display: grid; justify-items: end; align-content: start; gap: 4px; text-align: right; }
.passage .text { font-size: 1.0625rem; line-height: 1.7; text-wrap: pretty; }
.passage .ln { border-right: 1px solid var(--line); padding-right: var(--s-2); }
.passage.heading .text { font-weight: 600; font-size: var(--text-lg); line-height: 1.4; }
.passage.heading { padding-top: var(--s-3); }
.speaker { font: 600 var(--text-xs) var(--font-ui); color: var(--muted); }
.note-mark {
  display: inline-flex; align-items: center; gap: 2px; min-width: 26px; height: 24px; padding: 0 4px; justify-content: center;
  border: 1px solid color-mix(in srgb, var(--warn) 40%, transparent); border-radius: var(--r-sm); background: var(--warn-soft); color: var(--warn);
  font: 600 11px/1 var(--font-ui); cursor: pointer;
}
.note-mark:hover { border-color: currentColor; }
.note-mark.ready { border-color: color-mix(in srgb, var(--accent) 40%, transparent); background: var(--accent-soft); color: var(--accent-strong); }
.note-mark.done { border-color: var(--line); background: none; color: var(--faint); }
.sel-bar {
  position: fixed; z-index: 60; transform: translateX(-50%); display: flex; gap: 2px; padding: 3px;
  background: var(--raised); border: 1px solid var(--line-strong); border-radius: var(--r-md); box-shadow: var(--elev-overlay);
}
.sel-btn {
  display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 0 10px; border: 0; border-radius: var(--r-sm);
  background: none; color: var(--ink); font: 500 var(--text-sm) var(--font-ui); cursor: pointer; white-space: nowrap;
}
.sel-btn:hover, .sel-btn:focus-visible { background: var(--accent-soft); color: var(--ink); }
.sel-btn svg { color: var(--accent); }
.sel-btn.research svg { color: var(--research); }
.sel-btn.research:hover, .sel-btn.research:focus-visible { background: var(--research-soft); color: var(--research); }
.sel-multi { padding: 6px 10px; font-size: var(--text-sm); color: var(--muted); white-space: nowrap; }
/* A linked passage (/documents/<id>#<passage>) lands below what stays on top of it: under 900px the 52px top bar plus the sticky
   Find / Line bar (one row of 44px controls on phones), then a little air. */
@media (max-width: 900px) {
  .reader .passage { scroll-margin-top: calc(52px + 64px + var(--s-4)); }
}
@media (max-width: 720px) {
  /* Five actions wrap to two rows: centre the bar on the screen so it never runs off the edge. */
  .sel-bar { flex-wrap: wrap; justify-content: center; width: max-content; max-width: calc(100vw - 16px); left: 50% !important; }
  .passage { grid-template-columns: max(30px, var(--gutter)) 1fr; gap: var(--s-2); padding: 6px 8px; }
  .sel-btn { min-height: 40px; }
}
</style>
