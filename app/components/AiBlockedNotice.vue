<script setup lang="ts">
// Where an AI feature lives (Review, Ask, Research, Images, Library, dictation): when the studio can't run AI right now, says so
// and offers the way out (upgrade, Team's Raise limit, confirm the e-mail, sign up; no credits are sold, c166). Everything that doesn't call the AI keeps working, and
// says so. `feature`: what is paused here, in a few words ("AI extraction and the AI critic"). `compact`: one short line for a
// toolbar (the mic) or a page that needs its first screen (Review on a phone), with the same buttons. Its buttons are outlines: the
// page's own primary stays the one marigold button. Waiting for a confirmed e-mail is the one e-mail notice (EmailBanner, inline),
// so that state has one look and one action everywhere.
// "busy": there is a balance, but jobs that are running have reserved all of it; nothing to buy, just wait.
// A Free studio (c164) is told the renewal day and offered Upgrade (owner) or told to ask the owner; never a dollar amount or
// "buy extra usage". No notice names an amount or a token count (c165).
const signup = useSignup()
const props = defineProps<{ feature: string, compact?: boolean }>()
const { data: w } = useWallet()
const me = useMe()
const owner = computed(() => me.value?.current?.role === 'owner')
const busy = computed(() => !!w.value && !w.value.guest && w.value.blocked === 'busy')
const free = computed(() => freeUsage(w.value))
// Waiting for a confirmed e-mail: an owner who hasn't confirmed theirs gets the e-mail notice; anyone else in a Free studio
// (an editor, or an owner whose address is confirmed while another owner's isn't) is told who turns AI on.
const needsEmail = computed(() => !!w.value && !w.value.guest && w.value.blocked === 'trial_needs_email' && ((owner.value && !w.value.email_verified) || !free.value))
// `lead` says what happened and what to do; `tail` says what is paused here. Phones (≤ 720px) show the lead only, so the notice
// stays a short row above the page's own controls (the buttons beside it are the way out).
const parts = computed<{ lead: string, tail: string }>(() => {
  const v = w.value
  if (!v?.blocked) return { lead: '', tail: '' }
  if (busy.value) return { lead: 'AI is busy with another job; try again when it finishes.', tail: props.compact ? '' : `Paused until then: ${props.feature}.` }
  const f = free.value
  if (f) {
    const ask = owner.value ? '' : ' Ask your studio owner to upgrade.'
    const lead = f.state === 'email' ? 'Free AI turns on when your studio owner confirms their e-mail.'
      : f.state === 'none' ? `This studio has no free AI: it comes with one studio per person.${ask}`
        : f.state === 'off' ? `AI isn’t included in the Free plan right now.${ask}`
          : props.compact ? 'This month’s AI is used up.' : `You’ve used all of this month’s AI.${f.renews ? ` It renews on ${f.renews}.` : ''}${ask}`
    return { lead, tail: props.compact ? '' : `Paused for now: ${props.feature}. Everything else keeps working.` }
  }
  if (props.compact) {
    if (v.guest) return { lead: 'Demo AI used up.', tail: '' }
    return { lead: 'You’ve used this month’s AI limit.', tail: '' }
  }
  const paused = `Paused for now: ${props.feature}.`
  if (v.guest) return { lead: 'This demo’s AI allowance is used up.', tail: `${paused} Sign up to keep using AI; everything else in the demo still works.` }
  // No credits are sold (c166): Individual upgrades; Team, the top plan, raises its limit with a 2x or 5x add-on where one is offered.
  const resets = v.period.end ? ` It resets on ${shortDate(v.period.end)}.` : ''
  const way = v.plan === 'team'
    ? (v.addon_offered ? (owner.value ? ' Raise it with extra AI on the Plan tab.' : ' Ask your studio owner to raise it.') : '')
    : (owner.value ? ' Upgrade to Team for more AI.' : ' Ask your studio owner to upgrade.')
  return { lead: `You’ve used this month’s AI limit.${resets}${way}`, tail: `${paused} Everything else keeps working.` }
})
const text = computed(() => parts.value.lead)
// Team on Stripe with a 2x or 5x limit offered: the owner's way on is Raise limit (Plan tab, Extra AI).
const raise = computed(() => !!w.value && !w.value.guest && w.value.plan === 'team' && w.value.addon_offered)
</script>

<template>
  <EmailBanner v-if="needsEmail" inline :compact="compact" :detail="`Paused for now: ${feature}. Everything else works without it.`" />
  <component :is="compact ? 'span' : 'p'" v-else-if="text" class="notice warn ai-blocked" :class="{ compact }" role="status">
    <UiIcon name="conflicts" :size="compact ? 14 : 16" />
    <span class="text">{{ parts.lead }}<span v-if="parts.tail" class="more"> {{ parts.tail }}</span></span>
    <span v-if="!busy" class="actions">
      <UiButton v-if="w?.guest" size="sm" :to="signup.to">{{ signup.label('Sign up') }}</UiButton>
      <template v-else-if="free">
        <UiButton v-if="owner && free.state !== 'email'" size="sm" to="/settings/plan">Upgrade</UiButton>
      </template>
      <template v-else-if="owner">
        <UiButton v-if="raise" size="sm" to="/settings/plan#extra-ai">Raise limit</UiButton>
        <UiButton v-else-if="w?.plan !== 'team'" size="sm" to="/settings/plan#plans">Upgrade</UiButton>
      </template>
      <UiButton v-else size="sm" to="/settings/plan">See plan</UiButton>
    </span>
  </component>
</template>

<style scoped>
.ai-blocked { align-items: center; margin-bottom: var(--s-4); }
.ai-blocked svg { flex: none; }
.text { flex: 1; min-width: 0; }
.actions { display: flex; gap: var(--s-2); flex: none; }
.compact { display: inline-flex; flex-wrap: wrap; gap: 6px var(--s-2); margin: 0; padding: 4px 8px; font-size: var(--text-xs); }
.compact .text { flex: 0 1 auto; }
@media (max-width: 640px) { .ai-blocked { flex-wrap: wrap; } .ai-blocked:not(.compact) .text { flex-basis: calc(100% - 30px); } }
@media (max-width: 720px) { .more { display: none; } }
</style>
