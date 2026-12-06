<script setup lang="ts">
const me = useMe()
const list = ref<HTMLElement>()
const { more, check } = useOverflowMore(list)
const TABS = [{ to: '/settings', label: 'Studio' }, { to: '/settings/plan', label: 'Plan' }, { to: '/settings/profile', label: 'Profile' }, { to: '/settings/team', label: 'Team' }, { to: '/settings/projects', label: 'Projects' }, { to: '/settings/agents', label: 'Agents' }]
</script>

<template>
  <div class="settings-page">
  <UiPageHeader title="Studio settings" :description="`${me?.current?.studio.name} · you are ${ROLE_LABEL[me?.current?.role ?? 'viewer'].toLowerCase()}`" />
  <div class="tabs-wrap" :class="{ more }">
    <nav ref="list" class="tabs link-tabs" aria-label="Studio settings" @scroll.passive="check">
      <NuxtLink v-for="t in TABS" :key="t.to" :to="t.to" class="link-tab" exact-active-class="active">{{ t.label }}</NuxtLink>
    </nav>
  </div>
  <NuxtPage />
  </div>
</template>

<style scoped>
.tabs-wrap { margin-bottom: var(--s-5); }
.link-tab { position: relative; display: inline-flex; align-items: center; padding: 10px 12px; font-weight: 600; color: var(--muted); text-decoration: none; white-space: nowrap; }
.link-tab:hover { color: var(--ink); }
.link-tab.active { color: var(--ink); }
.link-tab.active::after { content: ""; position: absolute; left: 8px; right: 8px; bottom: -1px; height: 3px; border-radius: 3px 3px 0 0; background: var(--accent); }
@media (max-width: 720px) { .link-tab { min-height: 44px; } }
</style>
