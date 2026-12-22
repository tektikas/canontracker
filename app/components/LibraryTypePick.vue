<script setup lang="ts">
// Shared by Change type, Upload and Write.
// `name` keeps two pickers on one page apart (radio group names).
const type = defineModel<LibraryType>('type', { required: true })
const state = defineModel<WorkState>('state', { required: true })
const kind = defineModel<WorldKindChoice>('kind', { required: true })
defineProps<{ name: string, legend: string, recording?: boolean, compact?: boolean, keepLabels?: boolean }>()
const { label } = useDocumentTypes()

const HINTS: Record<LibraryType, string> = {
  works: 'Your story’s own text: chapters, scenes, scripts.',
  world: 'The world’s rules and history: lore, characters, places.',
  research: 'Real-world knowledge you draw on.',
  notes: 'Ideas and loose information. Not facts.',
}
const STATE_HINTS: Record<WorkState, string> = {
  draft: 'Still changing.',
  finished: 'Complete, not yet out.',
  published: 'Out in the world.',
}
</script>

<template>
  <fieldset class="type-pick" :class="{ compact }" data-test="type-pick">
    <legend class="small">{{ legend }}</legend>
    <template v-for="t in DOCUMENT_TYPES" :key="t">
      <label class="type-opt" :class="{ on: type === t }">
        <input v-model="type" type="radio" :name="`${name}-type`" :value="t" :data-test="`type-${t}`">
        <span><b>{{ label({ type: t, kind: recording ? 'recording' : null }) }}</b><span v-if="!compact" class="small muted">{{ HINTS[t] }}</span></span>
      </label>
      <template v-if="t === type && t === 'works'">
        <div class="state-pick" role="radiogroup" aria-label="State" data-test="state-pick">
          <span class="small muted">State</span>
          <label v-for="s in WORK_STATES" :key="s" class="state-opt" :class="{ on: state === s }" :title="STATE_HINTS[s]">
            <input v-model="state" type="radio" :name="`${name}-state`" :value="s" :data-test="`state-${s}`">{{ WORK_STATE_LABELS[s] }}
          </label>
        </div>
        <p class="small faint state-line" data-test="state-line">Finished or Published: facts from it count as settled once you accept them. Draft: provisional.</p>
      </template>
      <div v-if="t === type && t === 'world'" class="state-pick" role="radiogroup" aria-label="World label" data-test="world-pick">
        <span class="small muted label-heading">Label (optional)</span>
        <label v-if="keepLabels" class="state-opt" :class="{ on: kind === 'keep' }">
          <input v-model="kind" type="radio" :name="`${name}-label`" value="keep" data-test="world-keep">Keep labels
        </label>
        <label class="state-opt" :class="{ on: kind === null }">
          <input v-model="kind" type="radio" :name="`${name}-label`" :value="null" data-test="world-none">No label
        </label>
        <label v-for="k in WORLD_KINDS" :key="k" class="state-opt" :class="{ on: kind === k }">
          <input v-model="kind" type="radio" :name="`${name}-label`" :value="k" :data-test="`world-${k}`">{{ WORLD_LABELS[k] }}
        </label>
      </div>
    </template>
  </fieldset>
</template>

<style scoped>
.type-pick { display: grid; gap: var(--s-2); margin: 0; padding: 0; border: 0; min-width: 0; }
.type-pick.compact { display: flex; flex-wrap: wrap; }
.compact .state-pick, .compact .state-line { order: 1; flex-basis: 100%; }
.label-heading { flex-basis: 100%; }
.type-pick legend { margin-bottom: var(--s-2); color: var(--muted); }
.type-opt { display: flex; gap: var(--s-3); align-items: flex-start; padding: var(--s-2) var(--s-3); border: 1px solid var(--line-strong); border-radius: var(--r-md); color: var(--ink); cursor: pointer; }
.type-opt.on { border-color: var(--action-edge); background: var(--accent-soft); }
.type-opt input { width: 16px; height: 16px; margin-top: 3px; flex: none; accent-color: var(--action-edge); }
.type-opt > span { display: grid; gap: 0; }
.state-pick { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; padding-left: var(--s-1); }
.state-opt { display: inline-flex; gap: 6px; align-items: center; min-height: 32px; padding: 0 var(--s-3); border: 1px solid var(--line-strong); border-radius: 999px; color: var(--ink); font-size: var(--text-sm); cursor: pointer; }
.state-opt.on { border-color: var(--action-edge); background: var(--accent-soft); }
.state-line { margin: 0; padding-left: var(--s-1); }
.state-opt input { width: 14px; height: 14px; margin: 0; accent-color: var(--action-edge); }
@media (max-width: 720px) {
  .type-opt { padding: 6px var(--s-3); }
  .state-opt { min-height: 36px; }
}
</style>
