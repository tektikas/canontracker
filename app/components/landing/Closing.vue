<script setup lang="ts">
// Final call to action over the writer's-desk painting: the same two buttons as the hero.
const signup = useSignup()
const me = useMe()
</script>

<template>
  <section class="closing" aria-labelledby="lw-close">
    <img
      class="desk" src="/landing/writers-desk-1536.webp"
      srcset="/landing/writers-desk-800.webp 800w, /landing/writers-desk-1536.webp 1536w"
      sizes="100vw" width="1536" height="1024" alt="" loading="lazy" decoding="async"
    >
    <div class="close-card">
      <h2 id="lw-close" class="close-title">Start with the story you’re writing.</h2>
      <p>Bring one chapter or the whole book. The AI suggests the facts, each with its line. You decide which ones are true.</p>
      <div class="lw-cta">
        <NuxtLink v-if="me?.user" to="/" class="lw-btn primary">Open the app</NuxtLink>
        <template v-else>
          <NuxtLink :to="signup.to" class="lw-btn primary">{{ signup.label('Start free') }}</NuxtLink>
          <TryDemoButton />
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.closing { position: relative; display: grid; align-items: center; min-height: clamp(520px, 62vw, 760px); padding: clamp(32px, 6vw, 80px) var(--site-gutter); isolation: isolate; }
.desk { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: 60% 50%; z-index: -1; filter: var(--mk-art-filter); }
.close-card {
  width: 100%; max-width: 34rem; margin-left: max(0px, calc((100% - var(--site-max)) / 2 + var(--site-gutter)));
  padding: clamp(24px, 4vw, 48px); background: var(--raised); border-radius: 24px; box-shadow: var(--mk-lift-card);
}
.close-title { font-size: clamp(2rem, 1.4rem + 2.4vw, 3.2rem); font-weight: 800; line-height: 1.04; letter-spacing: -0.025em; text-wrap: balance; margin-bottom: 16px; }
.close-card p { color: var(--muted); margin-bottom: 24px; }
/* Phone: the painting as a block above the card, so the desk stays visible; the card overlaps its foot. */
@media (max-width: 640px) {
  .closing { display: block; min-height: 0; padding: 0 0 clamp(32px, 6vw, 80px); }
  .desk { position: static; height: auto; aspect-ratio: 3 / 2; object-position: 60% 70%; }
  .close-card { width: auto; margin: -48px 16px 0; position: relative; }
}
</style>
