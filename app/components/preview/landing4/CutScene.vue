<script setup lang="ts">
// "What it does" as one scene in three beats: a cited fact, a contradiction that cuts in, a change traced two steps deep.
// Every line is real content from The Ashbell Pass sample (codex-characters.md line 35, S12, lore-the-ashbell.md and the
// gold-set bell-rule change). Wide screens with motion allowed scrub the beats with scroll (sticky stage); everything else,
// and the server render, shows all three beats stacked.
const BEATS = [
  { word: 'Sourced.', text: 'Every canon fact cites the passage it came from, word for word. A quote that isn’t in the source can’t become canon.' },
  { word: 'Caught.', text: 'Rules check accepted canon for two places at once, a trip faster than the road, a relationship after it ended and one detail with two answers. Each hit waits for a person to judge.' },
  { word: 'Traced.', text: 'Propose a change and see the scenes and facts it may touch, up to two steps away, before anyone builds on it.' },
]

const root = ref<HTMLElement>()
const scrub = ref(false)
const beat = ref(0)
const cutting = ref(false)
let raf = 0
let mq: MediaQueryList | undefined
let io: IntersectionObserver | undefined
let cutTimer: ReturnType<typeof setTimeout> | undefined

function measure() {
  raf = 0
  const el = root.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const span = r.height - window.innerHeight
  const p = span > 0 ? Math.min(1, Math.max(0, -r.top / span)) : 0
  el.style.setProperty('--p', p.toFixed(3))
  const next = p < 0.34 ? 0 : p < 0.68 ? 1 : 2
  if (next !== beat.value) {
    if (next === 1 && beat.value === 0) {
      cutting.value = true
      clearTimeout(cutTimer)
      cutTimer = setTimeout(() => { cutting.value = false }, 520)
    }
    beat.value = next
  }
}
const onScroll = () => { if (!raf) raf = requestAnimationFrame(measure) }
function setMode() {
  scrub.value = !!mq?.matches
  if (scrub.value) measure()
}

onMounted(() => {
  mq = window.matchMedia('(min-width: 900px) and (min-height: 740px) and (prefers-reduced-motion: no-preference)')
  mq.addEventListener('change', setMode)
  setMode()
  // Listen to scroll only while the scene is on screen.
  io = new IntersectionObserver(([e]) => {
    if (e?.isIntersecting) { window.addEventListener('scroll', onScroll, { passive: true }); onScroll() }
    else window.removeEventListener('scroll', onScroll)
  })
  if (root.value) io.observe(root.value)
})
onBeforeUnmount(() => {
  mq?.removeEventListener('change', setMode)
  io?.disconnect()
  window.removeEventListener('scroll', onScroll)
  if (raf) cancelAnimationFrame(raf)
  clearTimeout(cutTimer)
})
</script>

<template>
  <section ref="root" class="cut" :class="{ scrub, cutting }" :data-beat="beat" aria-labelledby="l4-cut-title">
    <div class="stage">
      <div class="copy">
        <p class="slug">EXT. BELL GATE STAIRS – DAY 4, 08:00</p>
        <h2 id="l4-cut-title">Canon you can trust, before anyone builds on it</h2>
        <ol class="beats">
          <li v-for="(b, i) in BEATS" :key="b.word" :class="{ on: !scrub || beat >= i, now: scrub && beat === i }">
            <h3>{{ b.word }}</h3>
            <p>{{ b.text }}</p>
          </li>
        </ol>
      </div>

      <div class="screen" aria-label="Example from The Ashbell Pass sample">
        <div class="layer conflict">
          <article class="src a">
            <header><span>Source A</span><span>Characters codex, line 35</span></header>
            <p class="fact">Ysolde and Corin were sworn partners until 18:00 on Day 2.</p>
            <blockquote>Ysolde and Corin were sworn partners until 18:00 on Day 2, when Ysolde broke the oath in front of the Bell Gate.</blockquote>
            <footer><span class="ok">Verbatim match</span><span>until D2 18:00</span></footer>
          </article>
          <div class="hit">
            <article class="src b">
              <header><span>Source B</span><span>S12 The Broken Oath</span></header>
              <p class="fact">Corin is Ysolde’s sworn partner at 08:00 on Day 4.</p>
              <blockquote>At 08:00 on Day 4, Ysolde’s sworn partner, Corin, meets her at the foot of the Bell Gate stairs.</blockquote>
              <footer><span class="ok">Verbatim match</span><span>D4 08:00</span></footer>
            </article>
            <p class="flag"><b>Hard: relationship used after it ended.</b> “sworn_to” between Ysolde and Corin ended at D2 18:00, but is used as active at D4 08:00.</p>
          </div>
        </div>

        <article class="layer change">
          <header><span>Change proposal</span><span>World rule</span></header>
          <p class="was"><del>Whoever rings the Ashbell loses their voice until the next sunrise.</del></p>
          <p class="now"><ins>Whoever rings the Ashbell loses their voice for one hour.</ins></p>
          <p class="reach"><b>Possible review impact:</b> 4 scenes and 6 related facts, at most two steps away.</p>
          <ul>
            <li>S02 Dusk at the Bell Gate</li>
            <li>S05 The Silent Bell</li>
            <li>S11 The Dawn Bell</li>
            <li>S13 Voiceless</li>
          </ul>
        </article>
        <span class="flash" aria-hidden="true" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.cut { position: relative; padding: 120px var(--l4-pad) 96px; }
.stage { max-width: var(--l4-max); margin: 0 auto; display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); gap: 64px; align-items: start; }
.slug { margin: 0 0 18px; font: 700 .875rem/1.4 var(--l4-script); color: #f7c35a; }
h2 { margin: 0 0 40px; font: 800 clamp(2.2rem, 1.4rem + 3vw, 3.6rem)/.95 var(--l4-display); letter-spacing: -.005em; color: var(--l4-paper); text-wrap: balance; }
.beats { list-style: none; margin: 0; padding: 0; display: grid; gap: 28px; }
.beats h3 { margin: 0 0 6px; font: 900 clamp(2.6rem, 1.6rem + 3.4vw, 4.4rem)/.9 var(--l4-display); color: var(--l4-paper); }
.beats p { margin: 0; max-width: 46ch; font-size: 1.0625rem; line-height: 1.6; color: var(--l4-steel); }
.beats li:nth-child(2) h3 { color: var(--l4-tally); }
.beats li:nth-child(3) h3 { color: var(--l4-lamp); }

.screen { position: relative; display: grid; gap: 20px; min-width: 0; }
.layer { min-width: 0; }
.conflict { display: grid; gap: 16px; }
.src, .change { padding: 20px 22px; background: var(--l4-deep); border: 1px solid var(--l4-line); border-radius: 4px; }
.src header, .change header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; margin-bottom: 12px; font: 700 .8125rem/1.4 var(--l4-script); color: var(--l4-steel); }
.fact { margin: 0 0 10px; font-size: 1.0625rem; line-height: 1.45; color: var(--l4-paper); font-weight: 500; }
blockquote { margin: 0; padding: 2px 0 2px 14px; border-left: 2px solid var(--l4-lamp); font: 400 1rem/1.55 var(--l4-script); color: #d6d0c3; }
.src footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px 12px; margin-top: 12px; font: 400 .8125rem/1.4 var(--l4-script); color: var(--l4-steel); }
.ok { color: #7fd49b; }
.hit { display: grid; gap: 16px; }
.b blockquote { border-left-color: var(--l4-tally); }
.flag { margin: 0; padding: 14px 18px; background: rgba(255, 75, 58, .12); border: 1px solid rgba(255, 75, 58, .55); border-radius: 4px; font-size: .9375rem; line-height: 1.55; color: #ffd9d4; }
.flag b { display: block; color: #ff8a7c; margin-bottom: 2px; }
.change { border-top: 3px solid var(--l4-lamp); }
.change p { margin: 0; line-height: 1.5; }
.was del { color: #8b97a3; text-decoration-color: var(--l4-tally); }
.now ins { text-decoration: none; color: var(--l4-paper); font-weight: 500; }
.was { margin-bottom: 6px !important; }
.reach { margin: 14px 0 10px !important; color: var(--l4-steel); font-size: .9375rem; }
.reach b { color: var(--l4-paper); }
.change ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.change li { padding: 4px 9px; border: 1px solid rgba(244, 183, 64, .5); border-radius: 3px; font: 700 .8125rem/1.3 var(--l4-script); color: var(--l4-lamp); }
.flash { display: none; }

/* Scrubbed: the stage holds still while the scene's height scrolls past; the beats play in order. Every card stays on
   screen, dimmed until its beat, so a reader who scrolls fast still sees the whole example. */
.cut.scrub { height: 240vh; padding-block: 0; }
.scrub .stage { position: sticky; top: 0; min-height: 100vh; align-items: center; padding-block: 64px 32px; box-sizing: border-box; }
.scrub .beats h3 { opacity: .6; transition: opacity .4s ease; }
.scrub .beats p { color: var(--l4-steel); transition: color .4s ease; }
.scrub .beats li.now h3 { opacity: 1; }
.scrub .beats li.now p { color: var(--l4-paper); }
.scrub .screen { gap: 12px; }
.scrub .conflict, .scrub .hit { gap: 12px; }
.scrub .src, .scrub .change { padding: 14px 18px; }
.scrub .src header, .scrub .change header { margin-bottom: 8px; }
.scrub .fact { margin-bottom: 6px; font-size: 1rem; }
.scrub blockquote { font-size: .9375rem; line-height: 1.5; }
.scrub .src footer { margin-top: 8px; }
.scrub .flag { padding: 10px 16px; font-size: .875rem; }
.scrub .reach { margin: 10px 0 8px !important; }
.scrub .hit, .scrub .change { opacity: .32; transition: opacity .35s ease, transform .45s cubic-bezier(.2, .8, .2, 1); }
.scrub .hit { transform: translateX(3%); }
.scrub[data-beat="1"] .hit, .scrub[data-beat="2"] .hit { opacity: 1; transform: none; }
.scrub[data-beat="2"] .change { opacity: 1; }
.scrub .src.a { transition: opacity .35s ease; }
.scrub[data-beat="2"] .conflict .src, .scrub[data-beat="2"] .conflict .flag { opacity: .6; }
/* The cut: a red frame flash and a one-frame jump, like a hard edit. */
.scrub .flash { display: block; position: absolute; inset: -12px; pointer-events: none; border: 2px solid var(--l4-tally); background: rgba(255, 75, 58, .14); opacity: 0; }
.cutting .flash { animation: flash .52s steps(4, end); }
.cutting .conflict { animation: jump .3s steps(2, end); }
@keyframes flash { 0% { opacity: 1 } 50% { opacity: .2 } 75% { opacity: .7 } 100% { opacity: 0 } }
@keyframes jump { 0% { transform: translateX(-10px) } 100% { transform: none } }

@media (max-width: 899px) {
  .cut { padding-block: 88px 72px; }
  .stage { grid-template-columns: minmax(0, 1fr); gap: 40px; }
}
@media (max-width: 480px) {
  .src, .change { padding: 16px; }
  blockquote { font-size: .9375rem; }
}
</style>
