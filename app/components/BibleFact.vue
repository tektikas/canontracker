<script setup lang="ts">
// One canon fact in a story bible: number, labels, statement and every verified citation (document, version, lines, quote).
// Data only, no app links, so it renders the same on a public share page and in print.
withDefaults(defineProps<{ fact: BibleFact, linkedFrom?: string, anchor?: boolean }>(), { anchor: true })
</script>

<template>
  <article :id="anchor ? fact.n : undefined" class="bfact">
    <div class="bfact-head">
      <span class="num mono">{{ fact.n }}</span>
      <UiBadge tone="accent">{{ fact.kind }}</UiBadge>
      <UiBadge v-if="fact.published_in" tone="accent">Published in {{ fact.published_in }}</UiBadge>
      <UiBadge v-if="fact.override_from" tone="pencil">From {{ fact.override_from.start_label }} on</UiBadge>
      <UiBadge v-if="fact.time_label" :tone="fact.approximate ? 'warn' : 'neutral'" :title="fact.approximate ? 'Approximate time' : undefined">{{ fact.time_label }}</UiBadge>
      <UiBadge v-if="fact.version > 1">v{{ fact.version }}</UiBadge>
      <UiBadge v-if="fact.sample" tone="pencil" title="Came with a sample project. Its quote is verified, but no person decided it.">Sample canon (preloaded)</UiBadge>
    </div>
    <p class="statement">{{ fact.statement }}</p>
    <p v-if="fact.translation" class="small"><b>Translation ({{ fact.translation.language }}):</b> {{ fact.translation.statement }}</p>
    <p v-if="fact.override_from" class="small muted"><b>Published:</b> {{ fact.override_from.published_statement }} · <b>From {{ fact.override_from.start_label }} on:</b> {{ fact.statement }}<template v-if="fact.override_from.explanation">: {{ fact.override_from.explanation }}</template></p>
    <p v-for="(ov, j) in fact.overridden_from ?? []" :key="j" class="small muted"><b>Published:</b> {{ fact.statement }} · <b>From {{ ov.start_label }} on:</b> {{ ov.new_statement }}<template v-if="ov.explanation">: {{ ov.explanation }}</template></p>
    <p v-if="linkedFrom" class="small faint linked-from">Linked from {{ linkedFrom }}</p>
    <figure v-for="(c, i) in fact.citations" :key="i" class="cite">
      <blockquote class="quote" :class="{ prior: c.prior_source }"><EmText :text="c.quote" /></blockquote>
      <figcaption class="small">
        <UiIcon name="file" :size="13" />
        <span class="doc">{{ c.document }}</span>
        <span class="faint">{{ [c.folder, c.file].filter(Boolean).join(' / ') }} · v{{ c.version }}<template v-if="lineLabel(c)">, {{ lineLabel(c) }}</template></span>
        <UiBadge v-if="c.prior_source" tone="pencil">Prior source, wording changed</UiBadge>
        <UiBadge v-if="c.latest_version > c.version" tone="warn" :title="`Cites v${c.version}; the source now has v${c.latest_version}.`">Stale: source now v{{ c.latest_version }}</UiBadge>
      </figcaption>
    </figure>
  </article>
</template>

<style scoped>
.bfact { display: grid; gap: var(--s-2); padding: var(--s-4) 0; border-top: 1px solid var(--line); break-inside: avoid; scroll-margin-top: var(--s-6); }
.bfact-head { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.num { min-width: 2.4em; color: var(--faint); font-size: var(--text-xs); font-weight: 500; }
.statement { margin: 0; font-family: var(--font-story); font-size: var(--text-md); line-height: 1.55; color: var(--ink); max-width: 68ch; }
.linked-from { margin: 0; }
.cite { margin: 0; display: grid; gap: 4px; max-width: 68ch; }
.cite figcaption { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; color: var(--muted); }
.cite figcaption svg { color: var(--faint); }
.doc { font-weight: 500; color: var(--ink); overflow-wrap: anywhere; }
.faint { overflow-wrap: anywhere; }
</style>
