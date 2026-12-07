<script setup lang="ts">
// A passage's text as the reader shows it: Markdown emphasis (`_x_`, `*x*`, `**x**`) in italics or bold, entity names linked
// (MentionText), and `mark` = [from, to) raw offsets highlighted (a cited quote). The delimiters stay in the DOM but are
// hidden, so every character of the stored text is still there in order: selection (which skips hidden text; the server folds
// emphasis when it checks a quote), find (which skips .md) and citation offsets all work on the text as stored.
// `soft` = other cited quotes in the same passage, marked lighter, so overlapping quotes are all visible (c192); `mark` wins.
const props = defineProps<{ text: string, mark?: [number, number] | null, soft?: [number, number][] }>()
const zones = computed(() => {
  const [from, to] = props.mark ?? [-1, -1]
  const soft = props.soft ?? []
  const edges = [from, to, ...soft.flat()]
  const out: { hl: 'mark' | 'soft' | null, runs: EmphasisRun[] }[] = []
  for (const r of emphasisRuns(props.text)) {
    // Cut each run where a highlight starts and ends.
    const cuts = [r.start, ...[...new Set(edges)].filter(c => c > r.start && c < r.start + r.text.length).sort((a, b) => a - b), r.start + r.text.length]
    for (let k = 0; k + 1 < cuts.length; k++) {
      const piece = { ...r, start: cuts[k]!, text: props.text.slice(cuts[k]!, cuts[k + 1]!) }
      const hl = piece.start >= from && piece.start < to ? 'mark' : soft.some(([a, b]) => piece.start >= a && piece.start < b) ? 'soft' : null
      const last = out.at(-1)
      if (last && last.hl === hl) last.runs.push(piece)
      else out.push({ hl, runs: [piece] })
    }
  }
  return out
})
</script>

<template><component :is="z.hl ? 'mark' : 'span'" v-for="(z, i) in zones" :key="i" :class="{ soft: z.hl === 'soft' }"><template v-for="r in z.runs" :key="r.start"><span v-if="r.mark" class="md" aria-hidden="true">{{ r.text }}</span><component :is="r.strong ? 'strong' : 'em'" v-else-if="r.em || r.strong" :class="{ both: r.em && r.strong }"><MentionText :text="r.text" /></component><MentionText v-else :text="r.text" /></template></component></template>

<style scoped>
.md { display: none; }
/* The quoted line: the landing's marigold highlight, ink on it in both themes. */
mark { background: var(--highlight); color: var(--ink); border-radius: 2px; padding: 0 1px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
/* Another quote cited in this passage: a lighter wash with an underline, so it reads as "also cited", not as the one opened. */
mark.soft { background: color-mix(in srgb, var(--highlight) 35%, transparent); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--ink) 35%, transparent); text-underline-offset: 3px; }
.both { font-style: italic; }
</style>
