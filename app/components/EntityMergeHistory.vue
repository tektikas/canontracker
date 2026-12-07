<script setup lang="ts">
const props = defineProps<{ entityId: string, history: { audit_id: string, at: string, from: string, undone: boolean }[], editable: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const busy = shallowRef('')
const error = shallowRef('')
const restored = shallowRef('')
async function unmerge(auditId: string) {
  busy.value = auditId
  error.value = ''
  restored.value = ''
  try {
    const result = await $fetch(`/api/entities/${props.entityId}/unmerge`, { method: 'POST', body: { merge_audit_id: auditId } })
    restored.value = ['The pages and their original facts have been restored.', result.message].filter(Boolean).join(' ')
    await refreshEntities()
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <details class="merge-history small">
    <summary>Merge history</summary>
    <p class="muted">Unmerge restores the original pages and fact links. Later decisions or edits may prevent an exact restore.</p>
    <ul class="stack">
      <li v-for="item in history" :key="item.audit_id" class="row">
        <span>Merged from {{ item.from }} · {{ shortDate(item.at) }}</span>
        <span v-if="item.undone" class="muted">Undone</span>
        <UiButton v-else-if="editable" size="sm" :loading="busy === item.audit_id" :disabled="!!busy" :aria-label="`Unmerge ${item.from}`" @click="unmerge(item.audit_id)">Unmerge</UiButton>
      </li>
    </ul>
    <p v-if="error" class="notice bad" role="alert">{{ error }}</p>
    <p v-if="restored" class="notice info" role="status">{{ restored }}</p>
  </details>
</template>

<style scoped>
.merge-history { max-width: 70ch; }
.merge-history summary { cursor: pointer; color: var(--muted); }
.merge-history ul { padding: 0; list-style: none; }
</style>
