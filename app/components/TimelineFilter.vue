<script setup lang="ts">
// A timeline filter for Review, Canon and Conflicts: '' = every timeline, else 'main' or a branch id (the list then shows what
// that timeline sees: its own facts and its shared history). Hidden in a project without branches.
const model = defineModel<string>({ default: '' })
const { timelines, branched } = useTimelineNames()
</script>

<template>
  <select v-if="branched" v-model="model" class="tl-filter" aria-label="Timeline">
    <option value="">All timelines</option>
    <option v-for="t in timelines" :key="t.id" :value="t.id">{{ '— '.repeat(t.depth) }}{{ t.name }}</option>
  </select>
</template>
