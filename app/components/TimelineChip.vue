<script setup lang="ts">
// Which timeline a fact or document is on. Shown only in a project with branches (useTimelineNames().branched). shared: the
// fact is in the filtered timeline's shared history (it lives on a timeline this one branches from).
const props = defineProps<{ id?: string | null, shared?: boolean }>()
const { branched, name } = useTimelineNames()
</script>

<template>
  <span v-if="branched" class="tl-chip" :class="{ main: (props.id ?? 'main') === 'main', shared: props.shared }" :title="props.shared ? `Shared history from ${name(props.id)}` : `On ${name(props.id)}`">
    <UiIcon :name="(props.id ?? 'main') === 'main' ? 'outline' : 'branch'" :size="12" />{{ name(props.id) }}<template v-if="props.shared"> · shared</template>
  </span>
</template>

<style scoped>
.tl-chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--accent); color: var(--accent); background: var(--surface); font-size: var(--text-xs); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tl-chip.main { border-color: var(--line-strong); color: var(--muted); }
.tl-chip.shared { border-style: dashed; color: var(--muted); border-color: var(--line-strong); }
</style>
