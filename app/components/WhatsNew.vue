<script setup lang="ts">
// "What's new" (card c126): the lines since the person's last visit (once, after a release), or the recent releases from the
// account menu / palette. The five newest lines first, "Show N more" for the rest. Closing the unseen view marks it seen.
const { state, close } = useWhatsNew()
const all = ref(false)
watch(() => state.value.open, (open) => { if (open) all.value = false })

const news = computed(() => state.value.news)
const open = computed({ get: () => state.value.open, set: (v) => { if (!v) close() } })
const groups = computed(() => groupByDate(news.value ? [...news.value.items, ...(all.value ? news.value.more : [])] : []))
const unseen = computed(() => state.value.mode === 'unseen')
</script>

<template>
  <UiDialog v-model:open="open" :title="unseen ? 'What’s new since your last visit' : 'What’s new'">
    <p class="lead">{{ unseen ? 'What’s been added to CanonTracker, newest first.' : 'The latest updates, newest first.' }}</p>
    <div class="news" data-testid="whats-new">
      <section v-for="g in groups" :key="g.date" :aria-label="releaseDateLabel(g.date)">
        <h3><time :datetime="g.date">{{ releaseDateLabel(g.date) }}</time></h3>
        <ul>
          <li v-for="item in g.items" :key="item.title"><UiIcon name="sparkles" :size="16" class="mark" /><span><b>{{ item.title }}</b>{{ item.text }}</span></li>
        </ul>
      </section>
      <UiButton v-if="news?.more.length && !all" size="sm" class="all" @click="all = true">Show {{ news.more.length }} more</UiButton>
    </div>
    <template #actions>
      <!-- autofocus: the native dialog opens on "Got it" (Enter dismisses), not with a focus ring on the ×. -->
      <UiButton variant="primary" autofocus @click="close">Got it</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.lead { font-size: var(--text-sm); }
.news { display: grid; gap: var(--s-4); }
.news h3 { margin: 0 0 var(--s-2); font-size: var(--text-xs); font-weight: 600; letter-spacing: .02em; color: var(--faint); }
.news ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-3); }
.news li { display: flex; gap: var(--s-2); align-items: flex-start; font-size: var(--text-sm); line-height: 1.5; color: var(--muted); min-width: 0; }
.news li > span { min-width: 0; overflow-wrap: anywhere; }
.news li b { display: block; color: var(--ink); font-weight: 600; }
.mark { margin-top: 3px; color: var(--accent); }
.all { justify-self: start; }
</style>
