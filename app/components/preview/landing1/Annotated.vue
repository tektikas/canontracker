<script setup lang="ts">
// What it does, shown as an annotated manuscript: real passages from the bundled samples, canon facts as margin notes,
// a conflict as the editor's blue-pencil mark, a change as a proofreader's strike and insertion.
// Sherlock Holmes: gold set W1 (both quotes verbatim in server/assets/sherlock-holmes/docs). The Ashbell Pass: the bell
// rule in lore-the-ashbell.md and the R1 change with the impact the app lists for it (as on the current landing).
const root = ref<HTMLElement>()
const inked = ref(false)
onMounted(() => {
  const el = root.value
  if (!el) return
  // The one motion on the page: the underlines and the blue pencil draw once, when the manuscript comes into view.
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) { inked.value = true; return }
  el.classList.add('will-ink')
  const io = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) { inked.value = true; io.disconnect() }
  }, { threshold: 0.25 })
  io.observe(el)
})
</script>

<template>
  <section class="leaf" aria-labelledby="ed-what">
    <div class="opening">
      <h2 id="ed-what" class="leaf-title">Every fact keeps the line it came from</h2>
      <p class="intro">
        CanonTracker reads your story the way a careful editor would. Each canon fact is cited to the passage that says it,
        word for word.<a href="#ed-n1" class="ref" aria-label="Note 1">1</a>
        Two facts that can’t both be true are marked side by side.<a href="#ed-n2" class="ref" aria-label="Note 2">2</a>
        And a change to canon shows the scenes and facts it may touch before you build on it.<a href="#ed-n3" class="ref" aria-label="Note 3">3</a>
      </p>
    </div>

    <div ref="root" class="ms" :class="{ inked }">
      <p class="ms-source sc">From the Sherlock Holmes sample, two novels apart</p>

      <div class="pair">
        <div class="psg p1">
          <p class="where"><cite>A Study in Scarlet</cite>, Part I, Chapter 1</p>
          <p>
            I was removed from my brigade and attached to the Berkshires, with whom I served at the fatal battle of Maiwand.
            <mark>There I was struck on the shoulder by a Jezail bullet, which shattered the bone and grazed the subclavian artery.</mark>
          </p>
        </div>
        <aside id="ed-n1" class="note n1">
          <span class="num">1</span>
          <p class="fact">Watson’s wound is on his shoulder.</p>
          <p class="cite">Canon fact. The quote matches the passage word for word.</p>
        </aside>

        <div class="psg p2">
          <p class="where"><cite>The Sign of the Four</cite>, Chapter 1</p>
          <p>
            <mark>I made no remark, however, but sat nursing my wounded leg.</mark>
            I had a Jezail bullet through it some time before, and, though it did not prevent me from walking, it ached wearily
            at every change of the weather.
          </p>
        </div>
        <aside class="note n2">
          <p class="fact">Watson’s wound is in his leg.</p>
          <p class="cite">Canon fact. The quote matches the passage word for word.</p>
        </aside>

        <div id="ed-n2" class="pencil">
          <svg class="brace" viewBox="0 0 24 400" preserveAspectRatio="none" aria-hidden="true">
            <path d="M4 2 C16 4 12 60 12 120 C12 170 14 192 22 200 C14 208 12 230 12 280 C12 340 16 396 4 398" pathLength="1" />
          </svg>
          <p class="pencil-note">
            <span class="num">2</span>
            <span class="mark-title">Shoulder, or leg?</span>
            Same detail, two answers. A rule found it; both quotes stand side by side until a person decides.
          </p>
        </div>
      </div>

      <p class="ms-source sc second">From The Ashbell Pass, a 28-document game sample</p>
      <div class="pair single">
        <div class="psg p3">
          <p class="where">Lore, <cite>The Ashbell</cite></p>
          <p>
            Every Bellwarden learns the rule of the bell before the first rope is pulled. Whoever rings the <i>Ashbell</i> loses
            their voice <span class="edit"><del>until the next sunrise</del><ins><span class="caret" aria-hidden="true">‸</span>for one hour</ins></span>.
          </p>
        </div>
        <aside id="ed-n3" class="note n3">
          <span class="num">3</span>
          <p class="fact">A proposed change, not yet canon.</p>
          <p class="cite">Possible review impact: four scenes and six related facts, at most two steps away.</p>
          <ul class="scenes">
            <li>S02 Dusk at the Bell Gate</li>
            <li>S05 The Silent Bell</li>
            <li>S11 The Dawn Bell</li>
            <li>S13 Voiceless</li>
          </ul>
        </aside>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* Heading on the left, the opening paragraph on the right: the spread is used edge to edge. */
.opening { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 34rem); gap: 24px clamp(32px, 6vw, 96px); align-items: end; margin-bottom: clamp(40px, 6vw, 72px); }
.opening .leaf-title { margin: 0; }
.intro { margin: 0; max-width: var(--measure); }
/* A drop cap two lines deep, set flush against the word it starts. */
.intro::first-letter { float: left; font-size: 3.4em; line-height: 0.84; margin: 0.05em 5px 0 0; padding: 0; font-weight: 500; color: var(--ink); }
.ref { font-size: 0.68em; vertical-align: super; line-height: 0; margin-left: 1px; padding: 0 2px; font-variant-numeric: lining-nums; text-decoration: none; color: var(--pencil); font-weight: 700; }
.ref:hover { text-decoration: underline; }

.ms { position: relative; padding: clamp(24px, 4vw, 48px) 0 0; border-top: 1px solid var(--ink); }
.ms-source { margin: 0 0 24px; font-size: 1rem; color: var(--ink-2); }
.ms-source.second { margin-top: clamp(48px, 7vw, 88px); }

/* Passage, margin note, and (for the conflict) the blue-pencil column. */
.pair { display: grid; grid-template-columns: minmax(0, 34rem) minmax(0, 15rem) minmax(0, 13rem); column-gap: clamp(24px, 3.5vw, 48px); row-gap: 40px; align-items: start; }
.p1 { grid-area: 1 / 1; } .n1 { grid-area: 1 / 2; }
.p2 { grid-area: 2 / 1; } .n2 { grid-area: 2 / 2; }
.pencil { grid-area: 1 / 3 / 3 / 4; align-self: stretch; display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 12px; align-items: center; }
.single .p3 { grid-area: 1 / 1; } .single .n3 { grid-area: 1 / 2 / 2 / 4; max-width: 24rem; }

/* The source sits in the inner margin beside its passage, as a book's side-note. */
.psg { display: grid; grid-template-columns: 7rem minmax(0, 1fr); column-gap: 20px; font-size: 1.06em; }
.psg p:last-child { margin: 0; }
.where { margin: 0.3em 0 0 !important; font-size: 0.8em; line-height: 1.35; color: var(--ink-2); text-align: right; font-variant-numeric: lining-nums; }
.where cite { font-style: italic; }
mark {
  background: linear-gradient(var(--ink), var(--ink)) left bottom / 100% 1.5px no-repeat;
  color: inherit; padding-bottom: 2px;
  transition: background-size 1.1s cubic-bezier(.6, 0, .2, 1);
}

.note { position: relative; padding-left: 16px; border-left: 1px solid var(--ink); font-size: 1.0625rem; line-height: 1.45; }
.note .num, .pencil-note .num { position: absolute; left: -9px; top: -2px; width: 18px; height: 18px; display: grid; place-items: center; border-radius: 50%; background: var(--paper); border: 1px solid currentColor; font-size: 0.72rem; font-weight: 700; font-variant-numeric: lining-nums; }
.note .fact { margin: 0 0 4px; font-style: italic; font-size: 1em; }
.note .cite { margin: 0; color: var(--ink-2); }
.scenes { margin: 10px 0 0; padding: 0; list-style: none; display: grid; gap: 2px; font-family: var(--sc); letter-spacing: 0.02em; }

.brace { width: 22px; height: 100%; min-height: 160px; overflow: visible; }
.brace path { fill: none; stroke: var(--pencil); stroke-width: 2.25; stroke-linecap: round; vector-effect: non-scaling-stroke; stroke-dasharray: 1; stroke-dashoffset: 0; transition: stroke-dashoffset 1.2s .5s cubic-bezier(.6, 0, .2, 1); }
.pencil-note { position: relative; margin: 0; padding-left: 16px; color: var(--pencil); font-style: italic; font-size: 0.98rem; line-height: 1.45; }
.pencil-note .num { left: -9px; top: -24px; color: var(--pencil); font-style: normal; }
.mark-title { display: block; font-size: 1.35rem; font-weight: 500; line-height: 1.2; margin-bottom: 6px; }

.edit del { text-decoration: line-through; text-decoration-color: var(--pencil); text-decoration-thickness: 2px; color: var(--ink-2); }
.edit ins { text-decoration: none; color: var(--pencil); font-style: italic; position: relative; margin-left: 4px; }
.caret { position: absolute; left: -8px; bottom: -0.55em; font-style: normal; font-weight: 700; }

/* The ink reveal, only once the script has armed it (no script: everything is drawn). */
.will-ink:not(.inked) mark { background-size: 0 1.5px; }
.will-ink:not(.inked) .brace path { stroke-dashoffset: 1; }
.will-ink:not(.inked) .pencil-note { opacity: 0; }
.pencil-note { transition: opacity .6s 1.4s; }

@media (max-width: 1100px) {
  .pair { grid-template-columns: minmax(0, 1fr) minmax(0, 15rem); }
  .pencil { grid-area: 3 / 1 / 4 / 3; grid-template-columns: 1fr; }
  .brace { display: none; }
  .pencil-note { padding: 14px 0 14px 20px; border-left: 3px solid var(--pencil); }
  .pencil-note .num { top: 12px; left: -11px; }
  .single .n3 { grid-area: 1 / 2; }
}
@media (max-width: 760px) {
  .opening { grid-template-columns: minmax(0, 1fr); }
  .pair, .single { grid-template-columns: minmax(0, 1fr); row-gap: 16px; }
  .psg { grid-template-columns: minmax(0, 1fr); }
  .where { text-align: left; margin: 0 0 6px !important; }
  .p1, .n1, .p2, .n2, .pencil, .single .p3, .single .n3 { grid-area: auto; }
  .n1, .n2 { margin-bottom: 24px; margin-left: 12px; }
  .single .n3 { margin-left: 12px; }
}
</style>
