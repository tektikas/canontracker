<script setup lang="ts">
// How it works in four plain steps, then the product moment on a real sample page: The Ashbell Pass. The rule is verbatim from
// lore-the-ashbell.md, Corin's line verbatim from S02-dusk-at-the-bell-gate.md (gold conflict C5, a world rule broken), and the
// change is the R1 bell-rule proposal with the impact the app lists for it (S02, S05, S11, S13 plus the lore page; ashbell-probe).
const STEPS = [
  { title: 'Bring your story', text: 'Upload chapters, a whole manuscript, scripts or notes: Word, Markdown or plain text. A book is split into chapters for you. Your files are never changed.' },
  { title: 'The AI suggests facts', text: 'Each one comes with the exact line it’s from. If that line isn’t in your text, the suggestion can’t be accepted.' },
  { title: 'You decide what’s true', text: 'Accept, edit or reject. Only what you accept goes into your canon: the record of what is true in your story.' },
  { title: 'Catch slips before readers do', text: 'Facts that can’t both be true are flagged. Before you change something, you see which chapters it touches.' },
]

const root = ref<HTMLElement>()
const inked = ref(false)
onMounted(() => {
  const el = root.value
  if (!el) return
  // The one scroll moment: the highlighter and the red pencil draw once, when the page comes into view.
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) { inked.value = true; return }
  el.classList.add('will-ink')
  const io = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) { inked.value = true; io.disconnect() }
  }, { threshold: 0.3 })
  io.observe(el)
})
</script>

<template>
  <section class="band" aria-labelledby="lw-how">
    <h2 id="lw-how" class="band-title">How it works</h2>
    <ol class="steps">
      <li v-for="(s, i) in STEPS" :key="s.title">
        <span class="n" aria-hidden="true">{{ i + 1 }}</span>
        <h3>{{ s.title }}</h3>
        <p>{{ s.text }}</p>
      </li>
    </ol>

    <div class="moment">
      <p class="moment-head">Here is what that looks like on <cite>The Ashbell Pass</cite>, a sample game story in the demo.</p>
      <div ref="root" class="sheet" :class="{ inked }">
        <div class="psg">
          <p class="where">The Ashbell, a lore page</p>
          <p class="text">
            Every Bellwarden learns the rule of the bell before the first rope is pulled.
            <mark class="hi">Whoever rings the <i>Ashbell</i> loses their voice until the next sunrise.</mark>
          </p>
        </div>
        <aside class="note fact">
          <p class="note-kind">Fact you accepted</p>
          <p class="note-text">Whoever rings the Ashbell loses their voice until the next sunrise.</p>
          <p class="note-src">Quoted word for word from the lore page.</p>
        </aside>

        <div class="psg">
          <p class="where">Scene 2, Dusk at the Bell Gate</p>
          <p class="text">
            At 19:00 on Day 1, Corin rings the Ashbell and the whole valley holds its breath.
            <span class="gap" aria-label="lines left out">[…]</span> <span class="pen">Corin shouts a warning down to the Pass Guard the moment the last note fades.</span>
          </p>
        </div>
        <aside class="note conflict">
          <p class="note-kind">Flagged</p>
          <p class="note-text">He just rang the bell. By your own rule, he has no voice until sunrise.</p>
          <p class="note-src">Both lines stay side by side until you decide.</p>
        </aside>

        <div class="psg change">
          <p class="where">A change you’re thinking about</p>
          <p class="text">
            Whoever rings the Ashbell loses their voice <del>until the next sunrise</del> <ins>for one hour</ins>.
          </p>
        </div>
        <aside class="note impact">
          <p class="note-kind">Before you make it</p>
          <p class="note-text">These would need another look:</p>
          <ul>
            <li>Scene 2 · Dusk at the Bell Gate</li>
            <li>Scene 5 · The Silent Bell</li>
            <li>Scene 11 · The Dawn Bell</li>
            <li>Scene 13 · Voiceless</li>
            <li>The Ashbell, a lore page</li>
          </ul>
        </aside>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* Four steps across; numbered because they are a sequence. */
.steps { list-style: none; margin: clamp(32px, 4vw, 56px) 0 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: clamp(20px, 3vw, 40px); }
.steps li { min-width: 0; }
.n { display: grid; place-items: center; width: 48px; height: 48px; margin-bottom: 16px; border-radius: 50%; background: var(--action); color: var(--action-ink); font-family: var(--font-heading); font-weight: 800; font-size: 1.35rem; }
.steps h3 { font-size: clamp(1.25rem, 1.1rem + 0.5vw, 1.5rem); font-weight: 700; line-height: 1.2; margin-bottom: 8px; }
.steps p { margin: 0; color: var(--muted); }

/* The product moment: a manuscript sheet with margin notes, from direction 1, in full colour. */
.moment { margin-top: clamp(56px, 7vw, 96px); }
.moment-head { font-size: 1.1em; max-width: 40rem; }
.moment-head cite { font-style: italic; font-weight: 600; }
.sheet {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 20rem); gap: 28px clamp(24px, 4vw, 56px);
  padding: clamp(20px, 4vw, 56px); background: var(--raised); border-radius: 6px;
  box-shadow: var(--mk-lift-sheet);
}
.psg { min-width: 0; }
.where { margin: 0 0 6px; font-size: 0.92rem; font-weight: 600; color: var(--muted); }
.text { margin: 0; font-family: var(--font-heading); font-size: clamp(1.1rem, 1.02rem + 0.35vw, 1.3rem); line-height: 1.65; }
.hi {
  color: inherit; padding: 0 2px; border-radius: 3px;
  background: linear-gradient(var(--mk-hi), var(--mk-hi)) left / 100% 100% no-repeat;
  transition: background-size 1.1s cubic-bezier(.6, 0, .2, 1);
  box-decoration-break: clone; -webkit-box-decoration-break: clone;
}
.pen {
  text-decoration: underline wavy var(--bad); text-decoration-thickness: 2px; text-underline-offset: 6px; text-decoration-skip-ink: none;
  transition: text-decoration-color 0.6s 0.9s;
}
del { text-decoration-color: var(--bad); text-decoration-thickness: 2px; color: var(--muted); }
ins { text-decoration: none; font-style: italic; color: var(--bad); }

.note { align-self: start; padding: 2px 0 2px 16px; border-left: 3px solid var(--action); font-size: 1rem; line-height: 1.45; }
.note p { margin: 0; }
.note-kind { font-weight: 700; margin-bottom: 4px !important; }
.note-text { font-family: var(--font-heading); font-style: italic; font-size: 1.08rem; }
.note-src { margin-top: 6px !important; color: var(--muted); font-size: 0.95rem; }
.conflict { border-left-color: var(--bad); }
.conflict .note-kind { color: var(--bad); }
.impact { border-left-color: var(--ink); }
.impact ul { margin: 8px 0 0; padding: 0; list-style: none; display: grid; gap: 2px; font-weight: 600; }
.gap { color: var(--muted); }
.change { padding-top: 24px; border-top: 1px dashed var(--line); }
.impact { margin-top: 24px; }

/* Drawn once in view; without script (or with reduced motion) everything is already drawn. */
.will-ink:not(.inked) .hi { background-size: 0 100%; }
.will-ink:not(.inked) .pen { text-decoration-color: transparent; }

@media (max-width: 1024px) {
  .steps { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 900px) {
  .sheet { grid-template-columns: minmax(0, 1fr); row-gap: 14px; }
  .note { margin: 0 0 22px 4px; }
  .impact { margin-top: 0; }
}
@media (max-width: 760px) {
  .steps { grid-template-columns: minmax(0, 1fr); }
}
</style>
