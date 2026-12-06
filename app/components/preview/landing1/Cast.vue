<script setup lang="ts">
// The AI review loop as a play: a cast list, then one short scene from the Broken Tide sample (S02, the figurative
// "sister"; the recorded critic marks it figurative), ending on the question canon can't answer.
const CAST = [
  { who: 'The extractor', does: 'reads each document you import and proposes facts, each with its quote. A quote it can’t find in the source is blocked and can’t be accepted.' },
  { who: 'The critic', does: 'gives a second opinion on every verified candidate: keep, reject or needs edit, with a one-line reason. Advice only; it never changes a fact.' },
  { who: 'Connected agents', does: 'read canon, check facts and propose through MCP. Their proposals wait in Review like any other.' },
  { who: 'A person on your team', does: 'accepts, edits or rejects. Nothing becomes canon without them, and their name stays on the decision.' },
]
</script>

<template>
  <section class="leaf" aria-labelledby="ed-loop">
    <h2 id="ed-loop" class="leaf-title">The AI proposes. A person decides.</h2>
    <p class="leaf-lead">The AI does the reading; your team keeps the pen. Every decision is recorded in an audit log nobody can rewrite.</p>
    <div class="grid">
      <div class="left">
        <h3 class="dp sc">The persons of the review</h3>
        <dl class="cast">
          <div v-for="c in CAST" :key="c.who">
            <dt class="sc">{{ c.who }}</dt>
            <dd>{{ c.does }}</dd>
          </div>
        </dl>
      </div>

      <figure class="vignette">
        <img class="engraving" src="/preview/landing-1/bell-560.webp" srcset="/preview/landing-1/bell-560.webp 560w, /preview/landing-1/bell-900.webp 900w" sizes="(max-width: 900px) 80vw, 440px" width="900" height="600" alt="A wood engraving of a bell hanging in a stone arch over a mountain pass." loading="lazy" decoding="async">
        <figcaption>The bell of the pass. Engraving made for this page.</figcaption>
      </figure>

      <div class="right">
        <div class="scene" role="group" aria-label="A scene from review, in the Broken Tide sample">
          <p class="heading sc">Review. Broken Tide, scene two.</p>
          <p class="direction">The source reads:</p>
          <blockquote>“You’re my sister in all but blood,” Mara says, and Leya laughs.</blockquote>
          <p class="speaker sc">The extractor</p>
          <p class="line">Mara and Leya are sisters.</p>
          <p class="speaker sc">The critic</p>
          <p class="line">Reject: figurative.</p>
          <p class="speaker sc">You</p>
          <p class="line">Decide. Accept, edit or reject; it waits until you do.</p>
          <p class="direction end">A question canon holds no evidence for. Ask answers “unknown”, and never invents a source or a quote.</p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* Cast list (then the bell) on the left, the scene on the right; both columns start on the same line. */
.grid {
  margin-top: 40px; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 30rem);
  grid-template-areas: 'cast scene' 'bell scene'; grid-template-rows: auto 1fr;
  gap: 40px clamp(40px, 7vw, 112px); align-items: start;
}
.left { grid-area: cast; }
.right { grid-area: scene; }
.vignette { grid-area: bell; }
.dp { margin: 0 0 16px; font-size: 1.05rem; font-weight: 500; color: var(--ink-2); letter-spacing: 0.06em; }
.cast { margin: 0; display: grid; gap: 22px; max-width: 36rem; }
.cast div { display: block; }
.cast dt { display: inline; font-weight: 700; font-size: 1.08em; }
/* The colon after a role, set in the text face, not in the bold small caps. */
.cast dt::after { content: ":"; font-family: var(--serif); font-weight: 400; letter-spacing: 0; }
.cast dd { display: inline; margin: 0 0 0 0.3em; }
.vignette { margin: 0; max-width: 440px; }
.vignette img { display: block; width: 100%; height: auto; }
.vignette figcaption { margin-top: 8px; text-align: center; font-style: italic; font-size: 0.9375rem; color: var(--ink-2); }
/* Set like a play's page: centred speakers, stage directions in italics. */
.scene { padding: 28px clamp(16px, 3vw, 32px); border-top: 1px solid var(--ink); border-bottom: 1px solid var(--ink); }
.scene p { margin: 0; }
.heading { text-align: center; font-weight: 700; margin-bottom: 18px !important; letter-spacing: 0.06em; }
.direction { font-style: italic; color: var(--ink-2); }
blockquote { margin: 6px 0 20px; padding: 0 0 0 16px; border-left: 1px solid var(--rule); font-size: 1.05em; }
.speaker { text-align: center; margin-top: 14px !important; letter-spacing: 0.08em; font-size: 0.95rem; }
.line { text-align: center; }
.end { margin-top: 24px !important; text-align: center; }
@media (max-width: 900px) {
  /* Phones: cast, then the scene, then the bell under a rule with its caption. */
  .grid { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'cast' 'scene' 'bell'; grid-template-rows: none; }
  .vignette { justify-self: center; width: 100%; max-width: min(80vw, 440px); padding-top: 32px; border-top: 1px solid var(--rule); }
}
</style>
