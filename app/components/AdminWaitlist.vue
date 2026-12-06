<script setup lang="ts">
import type { InternalApi } from 'nitropack/types'

// Site settings → Waitlist (card c125): who left their e-mail while sign-up was closed, newest first, with a CSV download.
// "Has an account" is read live: someone on the list may have joined since through an invite.
// The route answers CSV only with ?format=csv; this call gets the JSON list.
type List = Exclude<InternalApi['/api/admin/waitlist']['get'], string>
const { data, error } = await useFetch<List>('/api/admin/waitlist')
const signup = useSignup()
</script>

<template>
  <UiPanel title="Waitlist" :description="`People who asked to hear when CanonTracker opens, newest first. Sign-up is ${signup.open ? 'open' : 'closed'}.`" flush>
    <template #actions>
      <span class="small muted">{{ data?.total ?? 0 }} {{ data?.total === 1 ? 'person' : 'people' }}</span>
      <a v-if="data?.total" class="btn secondary sm" href="/api/admin/waitlist?format=csv" download><UiIcon name="download" :size="16" />Download CSV</a>
    </template>
    <p v-if="error" class="notice bad empty" role="alert">{{ errorMessage(error) }}</p>
    <div v-else-if="data?.entries.length" class="scroll">
      <table class="list">
        <thead><tr><th scope="col">E-mail</th><th scope="col">Name</th><th scope="col">Studio</th><th scope="col">Joined</th><th scope="col" class="num">Requests</th></tr></thead>
        <tbody>
          <tr v-for="e in data.entries" :key="e.email">
            <td class="email">
              {{ e.email }} <UiBadge v-if="e.has_account" tone="neutral">Has an account</UiBadge>
              <span v-if="e.name || e.studio" class="phone small muted">{{ [e.name, e.studio].filter(Boolean).join(' · ') }}</span>
            </td>
            <td>{{ e.name || '—' }}</td>
            <td>{{ e.studio || '—' }}</td>
            <td class="nowrap"><time :datetime="e.created_at" :title="e.created_at">{{ dateTime(e.created_at) }}</time></td>
            <td class="num" :title="`Last request ${dateTime(e.last_seen_at)}`">{{ e.requests }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="small faint empty">Nobody on the waitlist yet.</p>
  </UiPanel>
</template>

<style scoped>
.scroll { overflow-x: auto; }
.list { width: 100%; border-collapse: collapse; font-size: var(--text-sm); }
.list th, .list td { text-align: left; padding: var(--s-2) var(--s-4); border-top: 1px solid var(--line); vertical-align: top; }
.list th { color: var(--muted); font-weight: 500; }
.list .num { text-align: right; font-variant-numeric: tabular-nums; }
.email { overflow-wrap: anywhere; }
.phone { display: none; }
.nowrap { white-space: nowrap; }
.empty { margin: 0; padding: var(--s-4); }
/* Phones: e-mail (name · studio under it) and date only. */
@media (max-width: 720px) {
  .list td:nth-child(n+2):not(:nth-child(4)), .list th:nth-child(n+2):not(:nth-child(4)) { display: none; }
  .list th, .list td { padding: var(--s-2) var(--s-3); }
  .phone { display: block; }
}
</style>
