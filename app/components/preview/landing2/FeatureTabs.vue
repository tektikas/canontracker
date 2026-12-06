<script setup lang="ts">
// "What it does": three things the product guarantees, each shown by the app itself (a screenshot, or the impact slice).
const TABS = [
  { id: 'cited', label: 'Canon you can trust', title: 'Every fact cited to its source passage', text: 'Accepted facts form the canon: a list grouped by kind, a relationship graph and a story timeline. Each fact links to the exact passage that contains its quote, word for word. Superseded facts are kept with their history.', shot: { name: 'canon', alt: 'The canon list of The Ashbell Pass, grouped by kind, with the source of each fact.', caption: 'Canon in The Ashbell Pass: world rules and characters, each with the document it comes from.' } },
  { id: 'conflicts', label: 'Conflicts caught', title: 'Contradictions flagged by the rule that found them', text: 'Two places at once, a trip faster than the road allows, a relationship used after it ended, a character acting after their death, one detail with two answers. Both facts and both sources side by side; you decide each one.', shot: { name: 'conflicts', alt: 'Conflict candidates in The Ashbell Pass, a relationship used after it ended, with both cited facts.', caption: 'Conflicts in The Ashbell Pass: the rule that fired, and both facts with their sources.' } },
  { id: 'impact', label: 'Impact before you build', title: 'See what a change touches before you make it', text: 'Propose a change to a canon fact and CanonTracker lists the facts and documents it may reach, at most two steps away, each with its path and evidence. If nothing turns up it says “no impact found”. Try it on Broken Tide’s chord stone rule.' },
] as const
const active = ref<typeof TABS[number]['id']>('cited')
// The active tab's screenshot and the next one load eagerly: a lazy image inside a hidden panel never starts loading.
const at = computed(() => TABS.findIndex(t => t.id === active.value))
const tabEls = ref<HTMLButtonElement[]>([])
function key(e: KeyboardEvent, i: number) {
  const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!d) return
  e.preventDefault()
  const n = (i + d + TABS.length) % TABS.length
  active.value = TABS[n]!.id
  tabEls.value[n]?.focus()
}
</script>

<template>
  <div class="ft">
    <div class="ft-tabs" role="tablist" aria-label="What CanonTracker does">
      <button
        v-for="(t, i) in TABS" :id="`ft-tab-${t.id}`" :key="t.id" ref="tabEls" type="button" role="tab"
        :aria-selected="active === t.id" :aria-controls="`ft-panel-${t.id}`" :tabindex="active === t.id ? 0 : -1"
        class="tab" @click="active = t.id" @keydown="key($event, i)"
      >
        {{ t.label }}
      </button>
    </div>
    <div v-for="(t, i) in TABS" v-show="active === t.id" :id="`ft-panel-${t.id}`" :key="t.id" role="tabpanel" :aria-labelledby="`ft-tab-${t.id}`" class="ft-panel">
      <div class="copy">
        <h3>{{ t.title }}</h3>
        <p>{{ t.text }}</p>
      </div>
      <PreviewLanding2Shot v-if="'shot' in t" :name="t.shot.name" :alt="t.shot.alt" :caption="t.shot.caption" :eager="i === at || i === at + 1" sizes="(max-width: 900px) 100vw, 1100px" />
      <PreviewLanding2ImpactDemo v-else />
    </div>
  </div>
</template>

<style scoped>
.ft { display: grid; gap: var(--s-5); }
.ft-tabs { display: flex; gap: 2px; padding: 3px; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; width: max-content; max-width: 100%; overflow-x: auto; }
.tab { min-height: 44px; padding: 0 18px; border: 0; border-radius: 7px; background: transparent; color: var(--muted); font: 500 var(--text-base) var(--font-ui); cursor: pointer; white-space: nowrap; }
.tab:hover { color: var(--ink); }
.tab[aria-selected='true'] { background: var(--raised); color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px rgb(17 18 20 / 0.12); }
.ft-panel { display: grid; gap: var(--s-5); }
.copy { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr); gap: var(--s-6); align-items: baseline; }
.copy h3 { margin: 0; font-size: clamp(1.25rem, 2.2vw, 1.6rem); letter-spacing: -0.02em; }
.copy p { margin: 0; color: var(--muted); font-size: var(--text-md); line-height: 1.6; max-width: 62ch; }
@media (max-width: 820px) {
  .copy { grid-template-columns: minmax(0, 1fr); gap: var(--s-2); }
  .ft-tabs { width: 100%; }
  .tab { flex: 1 0 auto; padding: 0 12px; }
}
@media (max-width: 520px) {
  .ft-tabs { display: grid; grid-template-columns: minmax(0, 1fr); }
  .tab { text-align: left; padding: 0 14px; }
}
</style>
