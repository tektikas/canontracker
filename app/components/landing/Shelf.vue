<script setup lang="ts">
// Story covers, the way a reading app shows its shelves. The first row is our real sample worlds (server/assets/<set>,
// AGENTS.md "Samples"): Broken Tide, The Ashbell Pass and Sherlock Holmes are ready in the guest demo; Oz and Alice are
// added from Settings → Projects inside it. The second row is plainly "yours": genres, not invented books. Titles are HTML, never in the art.
const signup = useSignup()
const me = useMe()
const SAMPLES = [
  { art: 'cover-broken-tide', title: 'Broken Tide', by: 'Sample game story', size: '13 files', where: 'Ready in the demo' },
  { art: 'cover-ashbell-pass', title: 'The Ashbell Pass', by: 'Sample game story', size: '28 files', where: 'Ready in the demo' },
  { art: 'cover-sherlock-holmes', title: 'Sherlock Holmes', by: 'Arthur Conan Doyle', size: '2 novels, 5 stories', where: 'Ready in the demo' },
  { art: 'cover-oz', title: 'The Wizard of Oz', by: 'L. Frank Baum', size: '3 books', where: 'Add it inside the demo' },
  { art: 'cover-alice', title: 'Alice', by: 'Lewis Carroll', size: '2 books', where: 'Add it inside the demo' },
]
const YOURS = [
  { art: 'genre-fantasy', title: 'Your fantasy saga' },
  { art: 'genre-space', title: 'Your space opera' },
  { art: 'genre-crime', title: 'Your crime series' },
  { art: 'genre-game', title: 'Your game world' },
]
const src = (art: string) => ({
  src: `/landing/${art}-540.webp`,
  srcset: `/landing/${art}-360.webp 360w, /landing/${art}-540.webp 540w`,
})
</script>

<template>
  <section class="shelf" aria-labelledby="lw-shelf">
    <div class="shelf-head">
      <h2 id="lw-shelf" class="band-title">Open a story world</h2>
      <p class="band-lead">
        Sample stories the AI has already read. Open one in the demo and see what it found.
      </p>
    </div>

    <p class="swipe" aria-hidden="true">Swipe for more</p>
    <ul class="shelf-row" aria-label="Sample stories">
      <li v-for="s in SAMPLES" :key="s.art" class="book">
        <div class="cover">
          <img v-bind="src(s.art)" sizes="(min-width: 840px) 220px, 44vw" width="540" height="810" alt="" loading="lazy" decoding="async">
          <span class="cover-title">{{ s.title }}</span>
          <span class="cover-by">{{ s.by }}</span>
          <span class="tag">Sample</span>
        </div>
        <p class="book-meta"><b>{{ s.where }}</b><br>{{ s.size }}</p>
      </li>
    </ul>
    <div class="lw-cta shelf-cta">
      <TryDemoButton v-if="!me?.user" />
      <span class="shelf-hint">Three sample stories, ready in a few seconds.</span>
    </div>

    <h3 class="yours-title">Or bring the one you’re writing</h3>
    <p class="swipe" aria-hidden="true">Swipe for more</p>
    <ul class="shelf-row yours" aria-label="Your story">
      <li v-for="y in YOURS" :key="y.art" class="book">
        <div class="cover">
          <img v-bind="src(y.art)" sizes="(min-width: 840px) 220px, 44vw" width="540" height="810" alt="" loading="lazy" decoding="async">
          <span class="cover-title">{{ y.title }}</span>
        </div>
      </li>
      <li class="book">
        <NuxtLink :to="me?.user ? '/' : signup.to" class="cover blank">
          <span class="plus" aria-hidden="true">+</span>
          <span class="blank-title">Your story</span>
          <span class="blank-sub">Novel, series, script or game</span>
        </NuxtLink>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.shelf { max-width: var(--site-max); margin: 0 auto; padding: clamp(40px, 6vw, 80px) var(--site-gutter) clamp(64px, 9vw, 120px); }
.shelf-head { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px 48px; align-items: end; margin-bottom: clamp(28px, 4vw, 48px); }
.shelf-head .band-lead { margin: 0; }

/* A shelf of books: five across on a wide screen, a swipeable row on a phone (the row scrolls, never the page). */
.shelf-row { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: clamp(14px, 2vw, 28px); }
.book { min-width: 0; }
.cover {
  position: relative; display: grid; align-content: start; aspect-ratio: 2 / 3; overflow: hidden; isolation: isolate;
  border-radius: 4px 10px 10px 4px; color: #fff; text-decoration: none;
  box-shadow: var(--mk-lift-book);
}
.cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: -2; }
/* A soft shade under the title so the white type reads on any painting. */
.cover::before { content: ''; position: absolute; inset: 0 0 38% 0; z-index: -1; background: linear-gradient(#000000c4, #0000); }
.cover-title {
  padding: 16px 14px 0; font-family: var(--font-heading); font-weight: 700; font-size: clamp(1.15rem, 0.9rem + 0.8vw, 1.5rem);
  line-height: 1.08; letter-spacing: -0.01em; text-wrap: balance; text-shadow: 0 1px 12px #0008;
}
.cover-by { padding: 6px 14px 0; font-size: 0.92rem; line-height: 1.3; font-weight: 600; text-shadow: 0 1px 8px #000a; }
.tag { position: absolute; right: 10px; bottom: 10px; padding: 3px 10px; border-radius: 999px; background: var(--mk-night); color: var(--mk-night-head); font-size: 0.78rem; font-weight: 700; }
.book-meta { margin: 12px 0 0; font-size: 0.95rem; line-height: 1.4; color: var(--muted); }
.book-meta b { color: var(--ink); }

.shelf-cta { margin-top: clamp(24px, 3vw, 36px); }
.shelf-hint { color: var(--muted); font-size: 1rem; }

.swipe { display: none; }
.yours-title { margin: clamp(48px, 6vw, 80px) 0 20px; font-size: clamp(1.4rem, 1.1rem + 1vw, 1.9rem); font-weight: 700; letter-spacing: -0.01em; }

.blank {
  align-content: center; justify-items: center; gap: 4px; padding: 12px; text-align: center; color: var(--ink);
  background: var(--raised); border: 2px dashed var(--muted); box-shadow: none; transition: background-color 0.15s;
}
.blank::before { display: none; }
.blank:hover { background: var(--mk-band); }
.plus { display: grid; place-items: center; width: 52px; height: 52px; margin-bottom: 8px; border-radius: 50%; background: var(--action); color: var(--action-ink); font-size: 2rem; font-weight: 700; line-height: 1; }
.blank-title { font-family: var(--font-heading); font-weight: 700; font-size: 1.35rem; }
.blank-sub { font-size: 0.92rem; color: var(--muted); }

@media (max-width: 840px) {
  .shelf-head { grid-template-columns: minmax(0, 1fr); }
}
/* The carousel only where five covers would be too small; with a visible cue that the row goes on. */
@media (max-width: 759px) {
  .swipe { display: block; margin: -12px 0 10px; font-size: 0.95rem; font-weight: 600; color: var(--muted); }
  .shelf-row, .yours {
    display: flex; gap: 14px; overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding-inline: var(--site-gutter);
    margin-inline: calc(-1 * var(--site-gutter)); padding: 4px var(--site-gutter) 20px; scrollbar-width: thin; scrollbar-color: var(--muted) var(--line);
  }
  .shelf-row::-webkit-scrollbar { height: 6px; }
  .shelf-row::-webkit-scrollbar-thumb { background: var(--muted); border-radius: 3px; }
  .shelf-row::-webkit-scrollbar-track { background: var(--line); }
  .book { flex: 0 0 clamp(150px, 40vw, 210px); scroll-snap-align: start; }
}
</style>
