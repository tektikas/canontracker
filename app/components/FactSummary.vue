<script setup lang="ts">
// details: only what sits under the statement (Canon's one-line rows already show the statement and its badges).
// hideKind: the page groups facts under headings that already say what they are (the entity page), so the kind chip goes.
// dedupeQuote: a citation whose quote is the fact's own words shows only where it is, not the same sentence twice (c191f).
// hideTime: the row already says the time (the entity page's timeline).
const props = defineProps<{ fact: Record<string, any>, sources?: boolean, details?: boolean, hideKind?: boolean, dedupeQuote?: boolean, hideTime?: boolean }>()
const calendar = useStoryCalendar()
const plain = useFactText()
const text = computed(() => plain(props.fact as FactTextInput))
// Same words: letters and digits only, case and typography aside ("Lena Vogt, Thomas'ın kız kardeşidir" = its statement with a stop).
const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, ' ').trim()
const sameWords = (quote: string) => props.dedupeQuote && !!quote && [text.value, props.fact.statement ?? ''].some(t => fold(t) === fold(quote))
// Facts a person added from a passage say so, apart from model-proposed ones: "Added by Ada from Harbor Night, line 12".
const authored = computed(() => {
  if (props.fact.origin !== 'human') return ''
  const ev = props.fact.evidence?.[0]
  const where = ev ? ` from ${ev.document_title}${ev.start_line ? `, line ${ev.start_line}` : ''}` : ''
  return `Added by ${props.fact.created_by_name ?? 'a teammate'}${props.fact.decided_via ? ` via agent “${props.fact.decided_via}”` : ''}${where}`
})
// Canon a person decided through an MCP token (Review's accept, a change, a revert) says so; decisions in the app don't need a line.
const viaAgent = computed(() => (props.fact.origin !== 'human' && props.fact.decided_via
  ? `Accepted by ${props.fact.decided_by_name ?? 'a teammate'} via agent “${props.fact.decided_via}”` : ''))
// The same reason the citation badge gives ("Quote not in v5" / "Quote appears twice in v5"), per outdated citation.
const outdatedWhy = computed(() => (props.fact.evidence ?? []).filter((e: Record<string, any>) => e.recheck === 'outdated')
  .map((e: Record<string, any>) => `${e.document_title}: ${quoteLost(e.recheck_count ?? 0, e.latest_version).toLowerCase()}`).join('; '))
</script>

<template>
  <div class="fact">
    <div v-if="!details && (!hideKind || (fact.time_label && !hideTime) || fact.version > 1 || fact.recheck || fact.origin === 'sample')" class="row">
      <UiBadge v-if="!hideKind" :tone="fact.status === 'pending' ? 'pencil' : 'accent'">{{ fact.kind }}</UiBadge>
      <UiBadge v-if="fact.time_label && !hideTime" :tone="fact.precision === 'approximate' ? 'warn' : 'neutral'" :title="fact.precision === 'approximate' ? 'Approximate time' : undefined" class="when">{{ calendar.factLabel(fact) }}</UiBadge>
      <UiBadge v-if="fact.version > 1">v{{ fact.version }}</UiBadge>
      <UiBadge v-if="fact.recheck === 'outdated'" tone="bad" dot :title="`The quote this fact rests on changed in a newer version of its source (${outdatedWhy}). Re-check it.`">Evidence outdated</UiBadge>
      <UiBadge v-else-if="fact.recheck === 'unchanged'" tone="warn" title="Its source has a newer version; the quote reads the same there. Confirm to cite the newer version.">Source updated</UiBadge>
      <UiBadge v-if="fact.origin === 'sample'" tone="pencil" title="Loaded with a sample project. Its quote is verified, but no person reviewed or decided it.">Sample canon (preloaded)</UiBadge>
    </div>
    <!-- The fact in plain words (factText): "Odo’s age at Day 3: 27", "Ysolde says: …", else its statement. Never a predicate arrow. -->
    <div v-if="!details" class="statement"><MentionText :text="text" /></div>
    <div v-if="authored" class="authored small"><UiIcon name="review" :size="13" />{{ authored }}</div>
    <div v-else-if="viaAgent" class="authored small"><UiIcon name="review" :size="13" />{{ viaAgent }}</div>
    <div v-if="sources && fact.evidence?.length" class="fact-sources">
      <SourceRef v-for="ev in fact.evidence" :key="ev.id" :ev="ev" :waiting="fact.status === 'pending'" :hide-quote="sameWords(ev.quote)" />
    </div>
  </div>
</template>

<style scoped>
.fact { display: grid; gap: 6px; min-width: 0; }
.authored { display: flex; align-items: center; gap: 5px; color: var(--muted); }
.authored svg { flex: none; color: var(--faint); }
.fact-sources { display: grid; gap: var(--s-3); margin-top: 6px; }
.when { white-space: normal; overflow-wrap: anywhere; } /* a calendar date range may be longer than the card */
</style>
