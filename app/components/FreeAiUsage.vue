<script setup lang="ts">
// A Free studio's AI this month (server/utils/wallet.ts, c164), on Home and the Plan tab: "This month's AI use: 37%", a heads-up
// from 80% with the renewal day, and at 100% a plain line with that day and the way out (owner: Upgrade; anyone else: ask the
// owner). Only a percentage: Free members never see dollars or tokens (c165: nor any other customer). Shown only on a server that charges AI (wallet on).
// `upgradeTo`: where Upgrade goes (the Plan tab, or its plan cards when this sits on the Plan tab).
const props = withDefaults(defineProps<{ upgradeTo?: string }>(), { upgradeTo: '/settings/plan' })
const { data: w } = useWallet()
const me = useMe()
const owner = computed(() => me.value?.current?.role === 'owner')
const u = computed(() => freeUsage(w.value))
// Waiting for the e-mail: an owner who hasn't confirmed theirs has the "Confirm your e-mail" banner; anyone else (an editor, or a
// confirmed co-owner) is told who can turn it on.
const show = computed(() => !!u.value && (u.value.state !== 'email' || !owner.value || (!!w.value && !w.value.guest && w.value.email_verified)))
</script>

<template>
  <section v-if="show && u" class="free-ai" :class="u.state" aria-label="This month’s AI use">
    <template v-if="u.state === 'email'">
      <p class="line">Free AI turns on when your studio owner confirms their e-mail.</p>
    </template>
    <template v-else>
      <div class="head">
        <span class="label">{{ u.state === 'none' ? 'No free AI in this studio' : u.state === 'off' ? 'AI isn’t included in the Free plan right now' : `This month’s AI use: ${u.pct}%` }}</span>
        <span v-if="u.state !== 'none' && u.state !== 'off'" class="bar" aria-hidden="true"><span :style="{ width: `${u.pct}%` }" /></span>
      </div>
      <p v-if="u.state === 'high'" class="line">You’ve used {{ u.pct }}% of this month’s AI.<template v-if="u.renews"> It renews on {{ u.renews }}.</template></p>
      <p v-else-if="u.state === 'busy'" class="line">AI is busy with another job; try again when it finishes.</p>
      <p v-else-if="u.state === 'out'" class="line">You’ve used all of this month’s AI.<template v-if="u.renews"> It renews on {{ u.renews }}.</template><template v-if="!owner"> Ask your studio owner to upgrade.</template></p>
      <p v-else-if="u.state === 'none'" class="line">Free AI comes with one studio per person.<template v-if="!owner"> Ask your studio owner to upgrade.</template></p>
      <p v-else-if="u.state === 'off'" class="line">{{ owner ? 'Upgrade to use AI.' : 'Ask your studio owner to upgrade.' }}</p>
      <div v-if="owner && (u.state === 'out' || u.state === 'none' || u.state === 'off')" class="actions">
        <UiButton size="sm" :to="props.upgradeTo">Upgrade</UiButton>
      </div>
    </template>
  </section>
</template>

<style scoped>
.free-ai { display: grid; gap: var(--s-2); padding: var(--s-3) var(--s-4); border: 1px solid var(--line); border-radius: var(--r-md); background: var(--raised); }
.head { display: grid; gap: var(--s-2); }
.label { font: 600 var(--text-md) var(--font-heading); }
.bar { height: 6px; border-radius: 3px; background: var(--sunken); box-shadow: inset 0 0 0 1px var(--line); overflow: hidden; }
.bar span { display: block; height: 100%; background: var(--action); }
.line { margin: 0; font-size: var(--text-sm); }
.actions { display: flex; gap: var(--s-2); }
/* From 80%, and when it's used up: rust caution, never red pencil (red means a conflict or a destructive action). */
.high, .out, .none, .off { border-color: var(--warn); }
.high .bar span, .out .bar span { background: var(--warn); }
</style>
