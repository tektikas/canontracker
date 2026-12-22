<script setup lang="ts">
// The queue pane. From 640px wide it is a scroller of its own, a sibling of the source (never inside another scroller): a wheel over
// it moves only the queue. On a phone it is the List view and the page scrolls it. Every row is rendered (j reaches the last one);
// group headers stick to the top of the pane. A decided row stays where it was, same height, dimmed; only the latest reject has Undo.
import { BLOCKED, CRITIC_TONE, shortDocLabel } from '~/composables/reviewQueue'

const q = useReview()
const emit = defineEmits<{ pick: [id: string] }>()
const root = ref<HTMLElement>()
const rowEl = (id?: string) => (id ? root.value?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] .queue-item`) : null)
const scroller = () => (root.value && getComputedStyle(root.value).overflowY !== 'visible' ? root.value : null)

// Keep the selected row in view with at least two rows below it, scrolling whole rows only when needed. Never touches window.scrollY.
function keepInView(id?: string) {
  const el = rowEl(id)
  const box = scroller()
  if (!el || !box) return
  const b = box.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  const head = el.closest('.rv-group')?.querySelector<HTMLElement>('.rv-group-head')?.offsetHeight ?? 0
  const rows = [...box.querySelectorAll<HTMLElement>('.queue-item')]
  const after = rows[rows.indexOf(el) + 2] ?? rows.at(-1) ?? el
  const need = after.getBoundingClientRect().bottom + 2 - b.bottom
  if (need > 0) box.scrollTop += Math.ceil(Math.min(need, Math.max(0, r.top - b.top - head)))
  else if (r.top < b.top + head) box.scrollTop -= Math.ceil(b.top + head - r.top)
}
function focusQueue() {
  const el = rowEl(q.current.value?.id ?? q.currentRejected.value?.id) ?? root.value?.querySelector<HTMLElement>('.queue-item')
  el?.focus({ preventScroll: true })
  keepInView(q.current.value?.id)
}
function focusRow(id?: string) {
  const el = rowEl(id) ?? rowEl(q.current.value?.id ?? q.currentRejected.value?.id) ?? root.value?.querySelector<HTMLElement>('.queue-item')
  el?.focus({ preventScroll: true })
}
defineExpose({ keepInView, focusQueue, focusRow, root })

const badge = (f: ReturnType<typeof useReview>['flat']['value'][number]['f']) => {
  if (!q.verified(f)) return { tone: 'bad' as const, text: 'Blocked', dot: true, title: BLOCKED[q.blockedReason(f)].badge, test: undefined, quiet: false }
  const flag = criticFlag(f.critic)
  if (flag) return { tone: CRITIC_TONE[flag], text: flag === 'reject' ? 'AI: reject' : 'AI: edit', dot: true, title: `AI note: ${flag === 'reject' ? 'Says reject' : 'Says needs edit'}`, test: undefined, quiet: false }
  if (!q.publishedClash(f) && q.hasDuplicate(f)) return { tone: 'pencil' as const, text: 'Duplicate?', dot: false, title: 'May say the same as another waiting candidate', test: 'queue-dup-badge', quiet: true }
  return null
}
const citeMeta = (f: { evidence: any[] }) => {
  const e = q.citeEv(f)
  if (!e) return ''
  const where = e.start_ms != null ? `at ${clockMs(e.start_ms)}` : e.start_line ? `line ${e.start_line}` : !q.verified(f) ? 'No matching line' : ''
  if (q.group.value === 'document') return where
  const doc = e.document_title ? shortDocLabel(e.document_title) : ''
  return [doc, where].filter(Boolean).join(' · ')
}
</script>

<template>
  <div ref="root" class="rv-queue" data-pane="queue" tabindex="-1">
    <template v-if="q.view.value === 'rejected'">
      <ol class="rv-rows" aria-label="Rejected candidates">
        <li v-for="(f, i) in q.rejected.value" :key="f.id" :data-id="f.id">
          <button type="button" class="queue-item" :aria-current="f.id === q.currentRejected.value?.id ? 'true' : undefined" @click="emit('pick', f.id)">
            <span class="q-n">{{ i + 1 }}</span>
            <span class="q-text">
              <span class="q-statement rejected">{{ q.plainText(f as FactTextInput) }}</span>
              <span class="q-src">{{ f.merged_into ? `Merged into: ${f.merged_into.statement}` : f.auto_rejected ? 'Rejected automatically' : f.rationale }}</span>
            </span>
          </button>
        </li>
      </ol>
      <p v-if="!q.rejected.value.length" class="rv-empty small muted">Nothing rejected yet.</p>
    </template>
    <template v-else>
      <section v-for="g in q.groups.value" :key="g.key" class="rv-group" :aria-label="g.fullLabel || 'Queue'">
        <header v-if="q.group.value !== 'none'" class="rv-group-head">
          <span class="rv-group-name" :title="g.fullLabel">{{ g.label }}</span>
          <span class="rv-group-left">{{ g.left }} left</span>
          <button v-if="q.editor.value && g.verified" type="button" class="rv-group-bulk" @click="q.bulkGroup(g.key)">Accept verified ({{ g.verified }})</button>
        </header>
        <ol class="rv-rows">
          <li
            v-for="r in g.rows" :key="r.f.id" :data-id="r.f.id"
            :class="{ done: r.decision, 'has-undo': r.decision && q.last.value?.id === r.f.id && q.last.value.undo }"
            :style="r.decision && q.rowHeights[r.f.id] ? { height: `${q.rowHeights[r.f.id]}px` } : undefined"
          >
            <label v-if="q.selecting.value && !r.decision" class="q-tick" :aria-label="`Select candidate ${r.n}`">
              <input type="checkbox" :checked="q.ticked.has(r.f.id)" @change="q.ticked.has(r.f.id) ? q.ticked.delete(r.f.id) : q.ticked.add(r.f.id)">
            </label>
            <button type="button" class="queue-item" :aria-current="r.f.id === q.current.value?.id ? 'true' : undefined" @click="emit('pick', r.f.id)">
              <span class="q-n">{{ r.n }}</span>
              <span class="q-text">
                <span class="q-statement">{{ q.plainText(r.f as FactTextInput) }}</span>
                <span v-if="r.decision" class="q-done">{{ r.decision === 'accepted' ? '✓ Accepted' : r.decision === 'merged' ? `Merged into #${r.mergedIntoN ?? '?'}` : '✕ Rejected' }}</span>
                <span v-else-if="citeMeta(r.f)" class="q-src" :title="q.citeEv(r.f)?.document_title">{{ citeMeta(r.f) }}</span>
                <span v-if="!r.decision && q.publishedClash(r.f)" class="q-pub">
                  <UiBadge tone="warn" dot data-test="queue-published-badge" :title="`${counted(r.f.published_contradictions!.length, 'clash', 'clashes')} with published canon`">Clashes with published</UiBadge>
                </span>
              </span>
              <span v-if="!r.decision" class="q-badges">
                <template v-for="b in [badge(r.f)]" :key="b?.text ?? 'none'">
                  <UiBadge v-if="b" :tone="b.tone" :dot="b.dot" :class="{ 'q-dup-chip': b.quiet }" :data-test="b.test" :title="b.title">{{ b.text }}</UiBadge>
                </template>
              </span>
            </button>
            <span v-if="r.decision && q.last.value?.id === r.f.id && q.last.value.undo" class="q-undo">
              <button type="button" class="linklike" :disabled="!!q.reopening.value" @click="q.undo()">Undo</button>
            </span>
          </li>
        </ol>
      </section>
      <p v-if="!q.flat.value.length" class="rv-empty small muted">{{ q.filtered.value || q.criticFilter.value !== 'all' ? 'No candidates match.' : 'Nothing waiting.' }}</p>
    </template>
  </div>
</template>

<style scoped>
.rv-queue { min-width: 0; background: var(--surface); outline: none; }
@media (min-width: 640px) {
  .rv-queue { overflow-y: auto; overscroll-behavior: contain; min-height: 0; border-right: 1px solid var(--line); scroll-padding-top: 36px; }
}
.rv-group-head {
  position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: var(--s-2); min-height: 36px; padding: 4px var(--s-3) 4px var(--s-4);
  border-bottom: 1px solid var(--line); background: color-mix(in srgb, var(--surface) 92%, var(--sunken)); font-size: var(--text-xs);
}
.rv-group-name { flex: 1 1 auto; min-width: 0; font-weight: 700; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-group-left { flex: none; color: var(--muted); white-space: nowrap; }
.rv-group-bulk { flex: none; min-height: 26px; padding: 0 6px; border: 0; border-radius: var(--r-sm); background: none; color: var(--accent-strong); font: 600 var(--text-xs) var(--font-ui); cursor: pointer; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; white-space: nowrap; }
.rv-group-bulk:hover { background: var(--accent-soft); }
.rv-rows { list-style: none; margin: 0; padding: 0; }
.rv-rows li { position: relative; display: flex; align-items: stretch; border-bottom: 1px solid var(--line); }
.q-tick { display: grid; place-items: center; flex: none; width: 36px; padding-left: var(--s-2); cursor: pointer; }
.q-tick input { width: 18px; height: 18px; margin: 0; accent-color: var(--action); }
.queue-item {
  display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: 2px var(--s-2); align-items: center; flex: 1 1 auto; min-width: 0;
  min-height: 56px; padding: 8px var(--s-3) 8px var(--s-2); border: 0; background: none; text-align: left; font: inherit; color: var(--ink); cursor: pointer;
}
.queue-item:hover { background: var(--sunken); }
.queue-item:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.queue-item[aria-current="true"] { background: var(--accent-soft); box-shadow: inset 3px 0 0 var(--action-edge); }
.q-n { font-family: var(--font-code); font-size: 12px; color: var(--faint); text-align: right; align-self: start; padding-top: 3px; }
.q-text { display: grid; gap: 2px; min-width: 0; }
.q-statement { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; font-family: var(--font-story); font-size: 0.9375rem; line-height: 1.4; }
.q-statement.rejected { color: var(--faint); }
.q-src, .q-done { font-size: var(--text-xs); color: var(--faint); line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.done .q-statement { color: var(--faint); }
.rv-rows li.done { overflow: hidden; }
.done .queue-item { min-height: 0; }
.has-undo .q-done { padding-right: 48px; }
.q-undo { position: absolute; right: var(--s-3); bottom: 8px; font-size: var(--text-xs); }
.q-badges { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; align-self: start; padding-top: 2px; }
.q-badges :deep(.chip), .q-pub :deep(.chip) { font-size: var(--text-xs); white-space: nowrap; }
.q-dup-chip { border-style: dashed; }
.q-pub { display: flex; margin-top: 2px; }
.rv-empty { margin: 0; padding: var(--s-5) var(--s-4); }
.linklike { background: none; border: 0; padding: 0; color: var(--ink); cursor: pointer; font: inherit; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
.linklike:disabled { color: var(--faint); cursor: default; }
@media (max-width: 639px) {
  .rv-group-head { top: var(--rv-chips-bottom, 98px); padding-inline: var(--s-4); }
  .queue-item { min-height: 60px; padding-block: 10px; }
}
</style>
