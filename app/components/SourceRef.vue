<script setup lang="ts">
// clamp: a long quote shows its first lines with a fade and "Show all" (Review's pinned card keeps the citation in sight).
// waiting: the fact is a candidate nobody has decided yet, so the found quote reads as a neutral check, never the green that looks
// like approval (c191f). hideQuote: the fact already reads in the quote's own words (the entity page), so only where it is shows.
const props = defineProps<{ ev: Record<string, any>, clamp?: boolean, waiting?: boolean, hideQuote?: boolean }>()
const quote = ref<HTMLElement>()
const cut = ref(false) // the quote is longer than the clamp
const all = ref(false)
function measure() {
  const el = quote.value
  if (el && props.clamp && !all.value) cut.value = el.scrollHeight > el.clientHeight + 1
}
onMounted(() => { measure(); window.addEventListener('resize', measure) })
onBeforeUnmount(() => window.removeEventListener('resize', measure))
watch(() => props.ev.quote, () => { all.value = false; nextTick(measure) })
const { standing: sourceLabel } = useDocumentTypes()
const source = computed(() => props.ev.source?.type ? { ...props.ev.source, kind: props.ev.document_kind } : null)
const standing = computed(() => source.value ? sourceLabel(source.value) : '')
</script>

<template>
  <figure class="source" :class="{ compact: clamp }">
    <!-- A verified line carries the marigold highlight, as the landing marks found text; an unverified one keeps the red pencil. -->
    <blockquote v-if="!hideQuote" class="quote" :class="{ unverified: !ev.verified, prior: ev.support === 'prior_source' }">
      <!-- The clamp sits on an inner box: on the blockquote itself its padding would show the next line. -->
      <div ref="quote" class="q-body" :class="{ clamped: clamp && !all, faded: cut && !all }"><span class="hl"><EmText :text="ev.quote" /></span></div>
      <!-- Folded, the button sits on the faded last line (no row of its own: the card is short on a phone); open, it follows the text. -->
      <button v-if="clamp && (cut || all)" type="button" class="show-all" :class="{ over: !all }" :aria-expanded="all" @click="all = !all">{{ all ? 'Show less' : 'Show all' }}</button>
    </blockquote>
    <figcaption class="source-meta">
      <NuxtLink v-if="ev.passage_id" :to="`/documents/${ev.document_id}${ev.id ? `?ev=${ev.id}` : ''}#${ev.passage_id}`" class="source-link">
        <UiIcon :name="source ? typeIcon(source) : 'file'" :size="14" /><span class="doc">{{ ev.document_title }}</span>
        <span class="faint"><template v-if="ev.document_folder && !clamp">{{ ev.document_folder }} · </template>v{{ ev.document_version }}, <template v-if="ev.start_ms != null">at {{ clockMs(ev.start_ms) }}</template><template v-else>line {{ ev.start_line }}<template v-if="ev.end_line !== ev.start_line">–{{ ev.end_line }}</template></template></span>
      </NuxtLink>
      <ClipButton v-if="ev.start_ms != null && ev.passage_id" :doc-id="ev.document_id" :start="ev.start_ms" :end="ev.end_ms" label="Play" />
      <NuxtLink v-if="!ev.passage_id" :to="`/documents/${ev.document_id}`" class="source-link"><UiIcon :name="source ? typeIcon(source) : 'file'" :size="14" /><span class="doc">{{ ev.document_title }}</span></NuxtLink>
      <!-- The source's library type and Works state, from its latest version (c180): how binding the fact is comes from here, not from the click. -->
      <UiBadge v-if="ev.source?.type" class="standing" :title="`${ev.source.title}: ${standing} in the Library. How binding a fact is comes from its source’s type and state.`">{{ standing }}</UiBadge>
      <UiBadge v-if="!ev.verified" tone="bad" dot>{{ ev.blocked_reason === 'repeated' ? 'Quote appears more than once' : ev.blocked_reason === 'fragment' ? 'Quote is only a fragment' : 'Quote not found in source' }}</UiBadge>
      <UiBadge v-else-if="ev.support === 'prior_source'" tone="pencil">Prior source, wording changed</UiBadge>
      <UiBadge v-else-if="waiting" title="The quote is in the source word for word. Nobody has accepted the fact yet.">Quote found in the text</UiBadge>
      <UiBadge v-else tone="good" dot>Verbatim match</UiBadge>
      <!-- Canon citations of an older version say whether the quote survived (server/utils/recheck.ts); others just say stale. -->
      <UiBadge v-if="ev.recheck === 'outdated'" tone="bad" :title="`${ev.recheck_count ? 'The quote no longer sits in one place' : 'The quote no longer appears'} in v${ev.latest_version}. Re-check this citation.`">{{ quoteLost(ev.recheck_count ?? 0, ev.latest_version) }}</UiBadge>
      <UiBadge v-else-if="ev.recheck === 'unchanged'" tone="warn" :title="`The quote reads the same in v${ev.latest_version}${ev.recheck_line ? `, line ${ev.recheck_line}` : ''}. Confirm to cite v${ev.latest_version}.`">Same quote in v{{ ev.latest_version }}</UiBadge>
      <UiBadge v-else-if="ev.recheck === 'kept'" :title="`${quoteLost(ev.recheck_count ?? 0, ev.latest_version)}; a person checked it and kept this citation.`">Kept on v{{ ev.document_version }} (checked v{{ ev.latest_version }})</UiBadge>
      <!-- A citation a newer version re-pinned (c181): this row is its history, shown on the version it came from. -->
      <UiBadge v-else-if="ev.repinned_to" title="This quote is now cited on a newer version of the source. This is the earlier version it was quoted from.">Re-pinned to a newer version</UiBadge>
      <UiBadge v-else-if="ev.latest_version > ev.document_version" tone="warn" :title="`Cites v${ev.document_version}; the source now has v${ev.latest_version}. Re-check before relying on it.`">Stale: source now v{{ ev.latest_version }}</UiBadge>
    </figcaption>
  </figure>
</template>

<style scoped>
.source { margin: 0; display: grid; gap: 6px; min-width: 0; }
/* Three lines, then a fade into the card; the button opens the rest. */
.q-body.clamped { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
.q-body.faded { -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 1.6em), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 1.6em), transparent); }
.quote { position: relative; }
.show-all { display: block; min-height: 28px; margin-top: 2px; padding: 0; border: 0; background: none; font: inherit; font-size: var(--text-sm); font-style: normal; color: var(--ink); cursor: pointer; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
.show-all.over { position: absolute; right: 0; bottom: 4px; margin: 0; padding: 0 10px 0 28px; border-radius: 0 0 var(--r-md) 0; background: linear-gradient(to right, transparent, var(--quote-bg) 55%); }
.show-all:hover { text-decoration-color: currentColor; }
/* In Review's card the citation is one line (title shortened, where it sits kept) so it and the badge stay in sight. */
.compact { grid-template-columns: minmax(0, 1fr); }
.compact .source-link { min-width: 0; max-width: 100%; flex-wrap: nowrap; overflow-wrap: normal; }
.compact .source-link .doc { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.compact .source-link .faint { flex: none; white-space: nowrap; }
@media (min-width: 641px) {
  .compact .source-meta { flex-wrap: nowrap; }
  .compact .source-link { flex: 1 1 0; }
  .compact .source-meta > :not(.source-link) { flex: none; }
}
.source-meta { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; font-size: var(--text-sm); }
/* The quoted line, highlighted like found text: ink on a soft marigold wash that follows the lines when it wraps. */
.quote:not(.unverified, .prior) .hl { background: color-mix(in srgb, var(--highlight) 50%, transparent); border-radius: 2px; padding: 0 2px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.source-link { display: inline-flex; align-items: center; gap: 6px; color: var(--ink); text-decoration: none; font-weight: 600; overflow-wrap: anywhere; }
.source-link svg { flex: none; color: var(--faint); }
/* Links read as the landing's: the document name is ink with a marigold underline, ink on hover. */
.source-link .doc { text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
.source-link:hover .doc { text-decoration-color: currentColor; }
.source-link .faint { font-weight: 400; }
</style>
