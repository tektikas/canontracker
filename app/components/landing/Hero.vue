<script setup lang="ts">
// Hero: one big promise in the writer's words, two buttons, and a painted story world with a real cited fact pinned to it
// (the Ashbell rule from server/assets/ashbell-pass/docs/lore-the-ashbell.md, word for word).
const signup = useSignup()
const me = useMe()
</script>

<template>
  <section class="hero" aria-labelledby="lw-title">
    <div class="hero-copy">
      <h1 id="lw-title">Keep your story straight.</h1>
      <p class="hero-sub">
        CanonTracker reads your chapters, scripts and notes, keeps every fact with the line it came from, and tells you
        when chapter 30 disagrees with chapter 3. You decide what’s true.
      </p>
      <div class="lw-cta">
        <NuxtLink v-if="me?.user" to="/" class="lw-btn primary">Open the app</NuxtLink>
        <template v-else>
          <NuxtLink :to="signup.to" class="lw-btn primary">{{ signup.label('Start free') }}</NuxtLink>
          <TryDemoButton />
        </template>
      </div>
      <p class="hero-note">The demo opens three sample stories. No account needed.</p>
    </div>

    <figure class="hero-art">
      <img
        src="/landing/story-world-1200.webp"
        srcset="/landing/story-world-720.webp 720w, /landing/story-world-1200.webp 1200w"
        sizes="(min-width: 900px) 54vw, 100vw"
        width="1200" height="800" alt="" fetchpriority="high"
      >
      <figcaption class="pin">
        <span class="pin-line"><span class="pin-hi">“Whoever rings the Ashbell loses their voice until the next sunrise.”</span></span>
        <span class="pin-src">Kept as a fact, with its source: <cite>The Ashbell</cite>, a lore page in a sample game story.</span>
      </figcaption>
    </figure>
  </section>
</template>

<style scoped>
.hero {
  max-width: var(--site-max); margin: 0 auto; padding: clamp(24px, 5vw, 72px) var(--site-gutter) clamp(48px, 7vw, 96px);
  display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: clamp(32px, 5vw, 72px); align-items: center;
}
h1 {
  font-size: clamp(3.1rem, 1.2rem + 5.6vw, 6.25rem); font-weight: 800; line-height: 0.96; letter-spacing: -0.035em;
  font-variation-settings: 'opsz' 72; text-wrap: balance;
}
.hero-sub { margin: 28px 0 32px; max-width: 32rem; font-size: clamp(1.125rem, 1.05rem + 0.35vw, 1.3rem); line-height: 1.55; color: var(--muted); }
.hero-note { margin: 14px 0 0; font-size: 1rem; color: var(--muted); }

.hero-art { position: relative; margin: 0; }
.hero-art img {
  display: block; width: 100%; height: auto; aspect-ratio: 3 / 2; object-fit: cover;
  border-radius: 28px; box-shadow: var(--mk-lift-art);
  animation: settle 1.6s cubic-bezier(.2, .7, .2, 1) both;
}
/* The cited fact as a note pinned to the painting, in the book face with a marigold highlight. */
.pin {
  position: absolute; left: clamp(-40px, -3vw, -12px); bottom: clamp(-36px, -3vw, -16px); max-width: min(25rem, 86%);
  padding: 16px 18px 14px; background: var(--raised); border-radius: 6px; transform: rotate(-1.5deg);
  box-shadow: var(--mk-lift-note);
  animation: pin-in 0.7s 0.9s cubic-bezier(.2, .8, .2, 1) both;
}
.pin-line {
  display: block; font-family: var(--font-heading); font-style: italic; font-size: 1.12rem; line-height: 1.45;
}
/* Highlighter on every line of the quote, not on the block. */
.pin-hi { background: linear-gradient(transparent 55%, var(--mk-hi) 55%); box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.pin-src { display: block; margin-top: 8px; font-size: 0.92rem; line-height: 1.4; color: var(--muted); }
.pin-src cite { font-style: italic; }

@keyframes settle { from { transform: scale(1.04); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes pin-in { from { transform: translateY(16px) rotate(-1.5deg); opacity: 0; } to { transform: rotate(-1.5deg); opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .hero-art img, .pin { animation: none; }
}

/* Stacked below 1100px: two columns squeezed the headline and the art at 1024. */
@media (max-width: 1100px) {
  .hero { grid-template-columns: minmax(0, 1fr); }
  h1 { max-width: 16ch; }
  .hero-art { width: 100%; max-width: 640px; justify-self: center; margin-bottom: 40px; }
  .pin { left: 12px; bottom: -40px; }
}
@media (max-width: 480px) {
  .hero-art { margin-bottom: 0; }
  .pin { position: relative; left: auto; bottom: auto; max-width: none; margin: -28px 12px 0; }
}
</style>
