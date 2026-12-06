<script setup lang="ts">
// Site settings → Wallets: find a studio, read its AI wallet and ledger, and correct its credits by hand. An adjustment is a new
// ledger entry with who made it and why (never an edit), audited in the studio's projects; the newest ones across all studios
// are listed at the bottom, like the change log.
const q = ref('')
const studioId = ref('')
const query = computed(() => ({ ...(q.value.trim() ? { q: q.value.trim() } : {}), ...(studioId.value ? { studio: studioId.value } : {}) }))
const { data, refresh, error } = await useFetch('/api/admin/wallets', { query, watch: false })
const search = () => refresh()
async function open(id: string) {
  studioId.value = id
  await refresh()
}

const amount = ref('')
const note = ref('')
const busy = ref(false)
const formError = ref('')
const done = ref('')
async function adjust() {
  if (!data.value?.studio) return
  const n = Number(amount.value)
  const ok = await askConfirm({ title: `${n >= 0 ? 'Add' : 'Remove'} ${dollars(Math.abs(n))} of credits?`, body: `For ${data.value.studio.name}. The entry stays in the studio’s ledger with your e-mail and the reason.`, confirm: 'Adjust' })
  if (!ok) return
  busy.value = true
  formError.value = ''
  try {
    await $fetch('/api/admin/wallets/adjust', { method: 'POST', body: { studio_id: data.value.studio.id, amount_usd: n, note: note.value } })
    done.value = `${dollars(n)} recorded.`
    amount.value = ''
    note.value = ''
    await refresh()
  } catch (e) {
    formError.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
const KIND: Record<string, string> = { trial_grant: 'Trial', topup: 'Top-up', allowance_spend: 'Included use', credit_spend: 'Credit use', refund: 'Refund', admin_adjust: 'Adjustment' }
</script>

<template>
  <div class="stack" style="gap: var(--s-5)">
    <UiPanel title="Studio wallets" description="AI balance per studio: the plan’s included allowance, then credits. Find a studio by name, id or an owner’s e-mail.">
      <p class="small muted note">Studios are charged only while <b>AI wallet: charge studios</b> is on (Plans tab). It can be turned on once every text model has a price; images and voice are refused until they have one.</p>
      <form class="find" @submit.prevent="search">
        <UiField label="Studio">
          <input v-model="q" type="search" placeholder="Name, std_… id or owner e-mail" autocomplete="off">
        </UiField>
        <UiButton type="submit" icon="search">Find</UiButton>
      </form>
      <p v-if="error" class="notice bad" role="alert">{{ errorMessage(error) }}</p>
      <ul v-if="data?.studios.length" class="found">
        <li v-for="s in data.studios" :key="s.id" class="found-row">
          <div class="grow">
            <b>{{ s.name }}</b>
            <span class="small muted mono">{{ s.id }}</span>
            <span class="small muted">{{ s.owners.join(', ') }} · {{ PLAN_LABEL[s.plan] }}</span>
          </div>
          <span class="small">{{ dollars(s.credits_usd) }} credits</span>
          <UiButton size="sm" :variant="data.studio?.id === s.id ? 'primary' : undefined" @click="open(s.id)">Open</UiButton>
        </li>
      </ul>
      <p v-else-if="q.trim() && data" class="small muted">No studio matches.</p>
    </UiPanel>

    <UiPanel v-if="data?.studio" :title="data.studio.name" :description="`${data.studio.id} · ${data.studio.owners.join(', ')} · ${PLAN_LABEL[data.studio.wallet.plan]}`">
      <div class="figures small">
        <span v-if="data.studio.wallet.included_usd > 0">Included: {{ dollars(data.studio.wallet.allowance_used_usd) }} of {{ dollars(data.studio.wallet.included_usd) }} used</span>
        <span>Credits: <b>{{ dollars(data.studio.wallet.credits_usd) }}</b></span>
        <span>Spendable now (at cost): {{ dollars(data.studio.wallet.spendable_usd) }}</span>
        <span v-if="data.studio.wallet.plan === 'free'">Free AI: {{ data.studio.wallet.free.state.replace('_', ' ') }}<template v-if="data.studio.wallet.period.end"> · renews {{ data.studio.wallet.period.end.slice(0, 10) }}</template></span>
        <span v-if="data.studio.wallet.trial.state === 'granted'">Had the one-time trial</span>
      </div>
      <form class="adjust" @submit.prevent="adjust">
        <UiField label="Credits (USD)" hint="Negative removes credits.">
          <input v-model="amount" type="number" step="0.01" min="-10000" max="10000" required>
        </UiField>
        <UiField label="Reason" hint="Kept in the ledger.">
          <input v-model="note" type="text" maxlength="500" minlength="3" required>
        </UiField>
        <UiButton type="submit" variant="primary" :loading="busy" :disabled="!Number(amount) || note.trim().length < 3">Adjust</UiButton>
        <span v-if="done" class="small ok" role="status">{{ done }}</span>
      </form>
      <p v-if="formError" class="small field-error" role="alert">{{ formError }}</p>
      <table v-if="data.studio.history.length" class="ledger">
        <thead><tr><th scope="col">Date</th><th scope="col">Entry</th><th scope="col">Detail</th><th scope="col" class="num">Amount</th></tr></thead>
        <tbody>
          <tr v-for="r in data.studio.history" :key="r.id">
            <td class="nowrap">{{ dateTime(r.created_at) }}</td>
            <td>{{ KIND[r.kind] ?? r.kind }}</td>
            <td class="small">{{ r.kind.endsWith('_spend') ? `${r.purpose ?? 'AI'} · ${r.calls} call${r.calls === 1 ? '' : 's'} · cost ${dollars(r.cost_usd ?? 0)}` : [r.by, r.note].filter(Boolean).join(' · ') }}</td>
            <td class="num">{{ dollars(r.amount_usd) }}</td>
          </tr>
        </tbody>
      </table>
      <p v-else class="small muted">No entries yet.</p>
    </UiPanel>

    <UiPanel title="Recent adjustments" description="Every manual adjustment, newest first." flush>
      <ul v-if="data?.adjustments.length" class="adjustments">
        <li v-for="a in data.adjustments" :key="a.id" class="adj-row">
          <b>{{ dollars(a.amount_usd) }}</b>
          <span>{{ a.studio_name }}</span>
          <span class="small muted">{{ a.note }}</span>
          <span class="small muted">{{ a.actor_email }} · {{ dateTime(a.created_at) }}</span>
        </li>
      </ul>
      <p v-else class="small faint empty">No adjustments yet.</p>
    </UiPanel>
  </div>
</template>

<style scoped>
.note { margin: 0 0 var(--s-4); }
.find, .adjust { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: flex-end; }
.find :deep(.field) { flex: 1 1 260px; max-width: 420px; }
.adjust :deep(.field):last-of-type { flex: 1 1 260px; }
.found { list-style: none; margin: var(--s-4) 0 0; padding: 0; }
.found-row { display: flex; flex-wrap: wrap; gap: var(--s-2) var(--s-4); align-items: center; padding: var(--s-3) 0; border-top: 1px solid var(--line); }
.grow { flex: 1 1 260px; display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
.figures { display: flex; flex-wrap: wrap; gap: var(--s-2) var(--s-5); margin-bottom: var(--s-4); }
.ledger { width: 100%; margin-top: var(--s-4); border-collapse: collapse; font-size: var(--text-sm); }
.ledger th, .ledger td { text-align: left; padding: var(--s-2); border-bottom: 1px solid var(--line); vertical-align: top; }
.ledger th { color: var(--muted); font-weight: 500; }
.ledger .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.nowrap { white-space: nowrap; }
.ok { color: color-mix(in srgb, var(--good) 94%, var(--ink)); }
.adjustments { list-style: none; margin: 0; padding: 0; }
.adj-row { display: flex; flex-wrap: wrap; gap: var(--s-1) var(--s-3); align-items: baseline; padding: var(--s-3) var(--s-4); border-top: 1px solid var(--line); }
.adj-row:first-child { border-top: 0; }
.empty { margin: 0; padding: var(--s-4); }
@media (max-width: 720px) { .ledger td:nth-child(3), .ledger th:nth-child(3) { display: none; } }
</style>
