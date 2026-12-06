<script setup lang="ts">
// The problem, in a writer's words. The famous one is real: Watson's wound in the Sherlock Holmes sample (gold set W1, both
// quotes verbatim in server/assets/sherlock-holmes/docs). The three short slips are the kinds of thing the rules check
// (ATTRIBUTE_MISMATCH, ACTS_AFTER_DEATH, a change made by someone else), not quotes from anyone's book.
const SLIPS = [
  { before: 'Her eyes are grey in chapter 3. In chapter 41 they’re', mark: 'green', after: '.' },
  { before: 'He dies in book one. In book two he’s', mark: 'back in a crowd scene', after: '.' },
  { before: 'Your co-writer moved the wedding to spring. Six scenes', mark: 'still say winter', after: '.' },
]
</script>

<template>
  <section class="slips-band" aria-labelledby="lw-slips">
    <div class="band">
      <div class="slips-grid">
        <div>
          <h2 id="lw-slips" class="band-title slips-title"><span>Long stories slip.</span> <span>Even famous ones.</span></h2>
          <p class="band-lead">
            Arthur Conan Doyle shot Dr Watson in the shoulder. One book later, Watson nurses a wounded leg.
            You can’t hold every detail of a long story in your head. Nobody can.
          </p>
        </div>

        <figure class="page" aria-label="Two passages from the Sherlock Holmes sample">
          <blockquote>
            <p>There I was struck on the <span class="pen">shoulder</span> by a Jezail bullet, which shattered the bone and grazed the subclavian artery.</p>
            <footer><cite>A Study in Scarlet</cite>, Part I, Chapter 1</footer>
          </blockquote>
          <blockquote>
            <p>I made no remark, however, but sat nursing my wounded <span class="pen">leg</span>.</p>
            <footer><cite>The Sign of the Four</cite>, Chapter 1</footer>
          </blockquote>
          <figcaption class="pencil-note">Shoulder or leg? CanonTracker flags it and shows both lines.</figcaption>
        </figure>
      </div>

      <ul class="slips">
        <li v-for="s in SLIPS" :key="s.mark">{{ s.before }} <span class="pen">{{ s.mark }}</span>{{ s.after }}</li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.slips-band { background: var(--mk-band); }
/* One sentence per line at every width: the size is capped so "Long stories slip." fits its column from 360px up. */
.slips-band .slips-title { max-width: none; font-size: clamp(1.9rem, 1rem + 2.6vw, 3.4rem); }
.slips-title span { display: block; white-space: nowrap; }
.slips-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: clamp(32px, 6vw, 96px); align-items: center; }

/* A torn-out page: the two real passages, the editor's red pencil on the words that disagree. */
.page { margin: 0; padding: clamp(24px, 3.5vw, 40px); background: var(--raised); border-radius: 4px; box-shadow: var(--mk-lift-sheet); transform: rotate(0.8deg); }
blockquote { margin: 0 0 22px; font-family: var(--font-heading); font-size: 1.12rem; line-height: 1.6; }
blockquote p { margin: 0 0 6px; }
blockquote footer { font-family: var(--font-ui); font-size: 0.92rem; color: var(--muted); }
blockquote cite { font-style: italic; }
.pen { text-decoration: underline wavy var(--bad); text-decoration-thickness: 2px; text-underline-offset: 5px; text-decoration-skip-ink: none; }
.pencil-note { margin: 0; padding: 12px 0 0 16px; border-left: 3px solid var(--bad); font-family: var(--font-heading); font-style: italic; font-size: 1.12rem; color: var(--bad); }

.slips { list-style: none; margin: clamp(48px, 6vw, 80px) 0 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: clamp(20px, 3vw, 40px); }
.slips li { padding-top: 18px; border-top: 2px solid var(--ink); font-family: var(--font-heading); font-size: clamp(1.2rem, 1.05rem + 0.5vw, 1.45rem); line-height: 1.4; }

@media (max-width: 1100px) {
  .slips { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 900px) {
  .slips-grid { grid-template-columns: minmax(0, 1fr); }
  .page { transform: none; }
}
</style>
