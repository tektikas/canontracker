<script setup lang="ts">
// "How it works" laid out like an edit timeline: four clips in order and a playhead that scrubs with scroll. Each clip
// lights when the playhead reaches it. Reduced motion (and the server render) shows every clip lit, playhead parked at the end.
const CLIPS = [
  { shot: 'library', title: 'Import', text: 'Bring in the series bible, scripts, chapters, lore and table reads: Markdown, text, Word or audio. Sources stay read-only and every version is kept.', alt: 'The library of The Ashbell Pass sample: scenes, codex pages, dialogue and quests in folders.' },
  { shot: 'review', title: 'AI proposes', text: 'The AI reads every passage and proposes characters, places, events, relationships and rules, each with its exact quote. A quote that isn’t in the source is blocked.', alt: 'The review queue: a candidate whose quote is not in the source is blocked, with the scene open beside it.' },
  { shot: 'canon', title: 'A person accepts', text: 'Accept, edit or reject. Only a person’s decision makes canon, and their name stays on it.', alt: 'The canon list: accepted facts, each linked to the passage it came from.' },
  { shot: 'impact', title: 'Conflicts and impact', text: 'Rules flag contradictions across accepted canon. A proposed change lists the scenes and facts it may touch, each with its path and evidence.', alt: 'A proposed change to the Ashbell rule with its possible review impact: four scenes and six related facts.' },
]

const root = ref<HTMLElement>()
const head = ref(1)
// False on the server and with reduced motion: every clip lit, no playhead.
const live = ref(false)
let raf = 0
let io: IntersectionObserver | undefined

function measure() {
  raf = 0
  const el = root.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const vh = window.innerHeight
  // 0 when the reel's top reaches 75% of the viewport, 1 when its bottom reaches 60%.
  const start = vh * 0.75
  const end = vh * 0.6
  const p = Math.min(1, Math.max(0, (start - r.top) / (r.height - end + start)))
  head.value = p
}
const onScroll = () => { if (!raf) raf = requestAnimationFrame(measure) }

onMounted(() => {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  live.value = true
  head.value = 0
  measure()
  io = new IntersectionObserver(([e]) => {
    if (e?.isIntersecting) { window.addEventListener('scroll', onScroll, { passive: true }); onScroll() }
    else window.removeEventListener('scroll', onScroll)
  })
  if (root.value) io.observe(root.value)
})
onBeforeUnmount(() => {
  io?.disconnect()
  window.removeEventListener('scroll', onScroll)
  if (raf) cancelAnimationFrame(raf)
})
</script>

<template>
  <ol ref="root" class="reel" :class="{ live }" :style="{ '--head': head }">
    <span class="track" aria-hidden="true"><span class="played" /><span v-if="live" class="playhead" /></span>
    <li v-for="(c, i) in CLIPS" :key="c.title" :class="{ lit: !live || head >= i / CLIPS.length + 0.02 }">
      <div class="txt">
        <span class="tc">Step {{ i + 1 }}</span>
        <h3>{{ c.title }}</h3>
        <p>{{ c.text }}</p>
      </div>
      <PreviewLanding4Monitor :name="c.shot" :alt="c.alt" sizes="(max-width: 899px) 92vw, 600px" />
    </li>
  </ol>
</template>

<style scoped>
/* One clip per row along a vertical edit timeline: the words left, the screen right at a readable size. The playhead runs
   down the track as the reel scrolls past; clips it hasn't reached are dimmed, their words stay readable. */
.reel { position: relative; list-style: none; margin: 0; padding: 0 0 0 40px; display: grid; gap: 72px; }
.track { position: absolute; left: 0; top: 0; bottom: 0; width: 12px; background: repeating-linear-gradient(0deg, #26313b 0 1px, transparent 1px 12px), #0d141b; border: 1px solid var(--l4-line); border-radius: 2px; }
.played { position: absolute; inset: 0 0 auto 0; height: calc(var(--head) * 100%); background: rgba(244, 183, 64, .35); }
.playhead { position: absolute; z-index: 2; top: calc(var(--head) * 100%); left: -6px; right: -6px; height: 2px; margin-top: -1px; background: var(--l4-tally); box-shadow: 0 0 12px var(--l4-tally); }
.playhead::before { content: ''; position: absolute; top: -5px; left: -6px; border: 6px solid transparent; border-left-color: var(--l4-tally); }
li { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 600px); gap: 48px; align-items: center; }
.tc { display: block; margin-bottom: 8px; font: 700 .875rem/1.4 var(--l4-script); color: #f7c35a; }
h3 { margin: 0 0 10px; font: 800 clamp(1.8rem, 1.3rem + 1.4vw, 2.6rem)/1 var(--l4-display); color: var(--l4-paper); }
p { margin: 0; max-width: 44ch; font-size: 1.0625rem; line-height: 1.6; color: var(--l4-steel); text-wrap: pretty; }
li :deep(.mon) { transition: opacity .4s ease, transform .5s cubic-bezier(.2, .8, .2, 1); }
.live li:not(.lit) :deep(.mon) { opacity: .4; transform: scale(.97); }
.live li:not(.lit) h3 { opacity: .6; }

@media (max-width: 899px) {
  .reel { padding-left: 32px; gap: 48px; }
  li { grid-template-columns: minmax(0, 1fr); gap: 20px; }
}
@media (prefers-reduced-motion: reduce) { li :deep(.mon) { transition: none; } }
</style>
