<script setup lang="ts">
// How it works: the four steps really are a sequence, so they carry numerals, set as a book's chapter list.
const STEPS = [
  { n: 'I', title: 'Import your lore or manuscript', text: 'Markdown, text, Word, Fountain, Yarn, Ink, or a recorded table read. A whole book splits into chapters on upload. Sources are versioned and never edited.' },
  { n: 'II', title: 'The AI proposes candidates', text: 'Characters, places, relationships, events and world rules, each with the exact quote it came from. The quote is checked against the passage; one that isn’t there is blocked.' },
  { n: 'III', title: 'A person accepts them into canon', text: 'Accept, edit or reject, one at a time or in a batch. Only an explicit human decision makes canon, and the decider’s name stays on it.' },
  { n: 'IV', title: 'Conflicts and impact follow', text: 'Rules flag two places at once, a trip faster than the road, a relationship after it ended, one detail with two answers. Propose a change and see what it reaches, two steps deep, before you apply it.' },
]
</script>

<template>
  <section class="leaf" aria-labelledby="ed-how">
    <div class="head">
      <h2 id="ed-how" class="leaf-title">From a pile of drafts to a canon you can cite</h2>
      <figure class="desk">
        <img src="/preview/landing-1/desk-640.webp" srcset="/preview/landing-1/desk-640.webp 640w, /preview/landing-1/desk-960.webp 960w" sizes="(max-width: 760px) 90vw, 420px" width="960" height="640" class="engraving" alt="An etching of a writer’s desk: stacked pages, index cards joined by thread, an inkwell and a pen." loading="lazy" decoding="async">
      </figure>
    </div>
    <ol class="steps">
      <li v-for="s in STEPS" :key="s.n">
        <span class="n" aria-hidden="true">{{ s.n }}</span>
        <h3>{{ s.title }}</h3>
        <p>{{ s.text }}</p>
      </li>
    </ol>
    <div class="plates">
      <PreviewLanding1Plate name="review" plate="I" title="Review: a candidate whose quote isn’t in the scene is blocked, with the source passage open beside it." alt="The review queue: a blocked candidate with its source passage." />
      <PreviewLanding1Plate name="conflicts" plate="II" title="Conflicts: a relationship used after it ended, both facts and both sources side by side." alt="Conflict candidates in The Ashbell Pass with both cited facts." />
      <PreviewLanding1Plate name="impact" plate="III" title="Impact: a change to the bell rule and the scenes and facts it may touch, each with its path." alt="A proposed change with its possible review impact: four scenes and six related facts." />
      <PreviewLanding1Plate name="graph" plate="IV" title="The canon graph: who is tied to whom, coloured by entity type." alt="The relationship graph of The Ashbell Pass." />
    </div>
  </section>
</template>

<style scoped>
.head { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 420px); gap: 32px clamp(32px, 6vw, 96px); align-items: center; margin-bottom: clamp(32px, 5vw, 64px); }
.head .leaf-title { margin: 0; }
.desk { margin: 0; }
.desk img { display: block; width: 100%; height: auto; }
.steps { list-style: none; margin: 0 0 clamp(56px, 8vw, 104px); padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 40px clamp(32px, 6vw, 96px); }
.steps li { display: grid; grid-template-columns: 3.2rem minmax(0, 1fr); column-gap: 12px; align-content: start; padding-top: 18px; border-top: 1px solid var(--rule); }
.n { grid-row: span 2; font-family: var(--sc); font-size: 1.75rem; line-height: 1; color: var(--pencil); font-weight: 500; }
h3 { margin: 0 0 8px; font-size: 1.3rem; font-weight: 500; line-height: 1.25; }
.steps p { margin: 0; color: var(--ink-2); max-width: 32rem; }
/* One plate per row, wide enough to read the app's text. */
.plates { display: grid; grid-template-columns: minmax(0, 1fr); gap: clamp(48px, 6vw, 88px); }
@media (max-width: 760px) {
  .head, .steps { grid-template-columns: minmax(0, 1fr); }
  .desk { max-width: 420px; }
  .steps li { grid-template-columns: 2.6rem minmax(0, 1fr); }
}
</style>
