<script setup lang="ts">
// Change → impact on Broken Tide, client-side. The rule and its proposed change are the sample's (server/assets/broken-tide,
// guest.ts PROPOSALS); the documents listed are its gold impact D1 (S04, S07, S09, S10 and the lore file; not S01 or S03),
// each shown with the canon fact (candidates.json) that ties it to the chord stone.
const ITEMS = [
  { doc: 'S04.md', kind: 'Scene', fact: 'Leya holds the chord stone with her bare hands for about an hour on Day 1.' },
  { doc: 'S07.md', kind: 'Scene', fact: 'Arin carries the chord stone in a leather pouch overnight on Day 2.' },
  { doc: 'S09.md', kind: 'Scene', fact: 'Leya has no memory of 13:00–14:00 on Day 1, attributed to the chord stone.' },
  { doc: 'S10.md', kind: 'Scene', fact: 'Teodor briefly presses the chord stone to Arin’s hand so he forgets the night.' },
  { doc: 'lore-chord-stone.md', kind: 'Lore', fact: 'The chord stone is kept in a lead-lined box in the Old Archive.' },
]
const open = ref(false)
</script>

<template>
  <div class="impact">
    <div class="change">
      <p class="label">Change proposal, world rule</p>
      <p class="was"><del>The chord stone erases the last <b>hour</b> from the memory of whoever carries it.</del></p>
      <p class="now"><ins>The chord stone erases the last <b>day</b> from the memory of whoever carries it.</ins></p>
      <button type="button" class="btn primary lg" :aria-expanded="open" aria-controls="impact-list" @click="open = !open">
        {{ open ? 'Hide impact' : 'Show impact' }}
      </button>
    </div>
    <div id="impact-list" class="result" :class="{ open }">
      <template v-if="open">
        <p class="sum"><b>Possible review impact:</b> 5 documents cite canon that depends on the chord stone. Each becomes a re-review task when the change is applied.</p>
        <ol class="items">
          <li v-for="(it, i) in ITEMS" :key="it.doc" :style="{ '--i': i }">
            <p class="doc"><span class="kind">{{ it.kind }}</span><span class="file">{{ it.doc }}</span></p>
            <p class="hop">Rule <span aria-hidden="true">›</span> Chord Stone <span aria-hidden="true">›</span> this fact</p>
            <p class="fact">{{ it.fact }}</p>
          </li>
        </ol>
        <p class="not">Not listed: S01 and S03, which never touch the stone. Nothing changes until a person accepts the proposal.</p>
      </template>
      <p v-else class="hint">Press Show impact to see which documents this rule reaches before anyone rewrites a line.</p>
    </div>
  </div>
</template>

<style scoped>
.impact { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr); border: 1px solid var(--line-strong); border-radius: 12px; overflow: hidden; background: var(--raised); }
.change { padding: var(--s-5); display: grid; gap: var(--s-3); align-content: start; background: var(--quote-bg); border-right: 1px solid var(--line); }
.label { margin: 0; font-size: var(--text-sm); font-weight: 600; color: var(--pencil); }
.was, .now { margin: 0; font-family: var(--font-story); font-size: 1.05rem; line-height: 1.55; }
.was del { color: var(--muted); text-decoration-color: var(--bad); }
.now ins { text-decoration: none; background: var(--good-soft); box-shadow: inset 0 -2px 0 var(--good); }
.change .btn { justify-self: start; margin-top: var(--s-2); }
.result { padding: var(--s-5); min-height: 260px; }
.hint { margin: 0; color: var(--faint); font-size: var(--text-sm); height: 100%; display: grid; place-items: center; text-align: center; border: 1px dashed var(--line-strong); border-radius: var(--r-lg); padding: var(--s-5); }
.sum { margin: 0 0 var(--s-3); font-size: var(--text-sm); color: var(--muted); }
.sum b { color: var(--ink); }
.items { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-2); }
.items li { padding: 10px 12px; border: 1px solid var(--line); border-left: 3px solid var(--accent); border-radius: var(--r-md); animation: rise 380ms var(--ease) both; animation-delay: calc(var(--i) * 70ms); }
.doc { margin: 0; display: flex; gap: 8px; align-items: baseline; }
.kind { font-size: var(--text-xs); font-weight: 600; }
.file { font-family: var(--font-code); font-size: 0.72rem; color: var(--muted); }
.hop { margin: 2px 0; font-size: var(--text-xs); color: var(--faint); }
.fact { margin: 0; font-size: var(--text-sm); }
.not { margin: var(--s-3) 0 0; font-size: var(--text-xs); color: var(--muted); }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@media (max-width: 820px) {
  .impact { grid-template-columns: minmax(0, 1fr); }
  .change { border-right: 0; border-bottom: 1px solid var(--line); }
  .change .btn { justify-self: stretch; }
  .result { min-height: 0; }
}
@media (prefers-reduced-motion: reduce) { .items li { animation: none; } }
</style>
