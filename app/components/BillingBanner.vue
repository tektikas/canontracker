<script setup lang="ts">
// Stripe couldn't take the studio's last payment (subscription past_due): the plan stays on while Stripe retries. Owners see
// it everywhere, since only they can fix it; everyone sees it on the Plan tab.
const me = useMe()
const route = useRoute()
const show = computed(() => !!me.value?.current?.billing.payment_issue && me.value.current.role === 'owner' && route.path !== '/settings/plan')
</script>

<template>
  <p v-if="show" class="notice bad billing-banner" role="alert">
    <UiIcon name="conflicts" :size="16" />
    <span class="text">Stripe couldn’t take the last payment for {{ me?.current?.studio.name }}. Your plan stays on while Stripe tries again.</span>
    <UiButton size="sm" to="/settings/plan">Update payment</UiButton>
  </p>
</template>

<style scoped>
.billing-banner { margin-bottom: var(--s-5); align-items: center; }
.billing-banner svg { flex: none; }
.text { flex: 1; min-width: 0; }
@media (max-width: 520px) { .billing-banner { flex-wrap: wrap; } .text { flex-basis: calc(100% - 30px); } }
</style>
