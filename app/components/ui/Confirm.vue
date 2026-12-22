<script setup lang="ts">
// Host for askConfirm(): one per app (app.vue). Esc, the backdrop and × answer "no".
const req = useConfirmRequest()
const open = computed({ get: () => !!req.value, set: (v) => { if (!v) answer(false) } })
function answer(ok: boolean) {
  const r = req.value
  if (!r) return
  req.value = null
  r.resolve(ok)
}
</script>

<template>
  <UiDialog v-model:open="open" :title="req?.title ?? ''" @submit="answer(true)">
    <p v-if="req?.body">{{ req.body }}</p>
    <ul v-if="req?.items?.length" class="confirm-items">
      <li v-for="(item, i) in req.items" :key="i">{{ item }}</li>
    </ul>
    <p v-if="req?.more" class="small muted">{{ req.more }}</p>
    <template #actions>
      <UiButton variant="ghost" :autofocus="!!req?.danger" @click="answer(false)">{{ req?.cancel ?? 'Cancel' }}</UiButton>
      <!-- A danger confirm is not a primary action: no submit button, so Ctrl/⌘+Enter does nothing there. -->
      <UiButton v-if="req?.danger" variant="danger" autofocus @click="answer(true)">{{ req?.confirm }}</UiButton>
      <UiButton v-else type="submit" variant="primary" autofocus>{{ req?.confirm }}<UiSendKey /></UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.confirm-items {
  margin: 0; padding: 0 0 0 18px; display: grid; gap: 6px;
  color: var(--ink); font-size: var(--text-sm); line-height: 1.45; overflow-wrap: anywhere;
}
</style>
