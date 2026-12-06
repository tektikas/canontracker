<script setup lang="ts">
// A real product screenshot shown as an object in the world: pinned to the wall like a map, or laid flat like a
// ledger page. It is the key area of /shots/<shot>-light-1280.webp cropped at native size
// (public/preview/landing-3/shot-<shot>.webp), so the app's text stays readable; it is never shown above 1.15×.
// On a small screen a tap opens the crop at full size. The caption is real text under it.
const props = withDefaults(defineProps<{ shot: string, alt: string, w: number, h: number, caption?: string, tilt?: number, kind?: 'pinned' | 'ledger' }>(),
  { tilt: 0, kind: 'pinned' })
const src = computed(() => `/preview/landing-3/shot-${props.shot}.webp`)
</script>

<template>
  <figure class="artefact" :class="kind" :style="{ '--tilt': `${tilt}deg`, '--max': `${Math.round(w * 1.15)}px` }">
    <div class="mat">
      <span v-if="kind === 'pinned'" class="pin" aria-hidden="true" />
      <a :href="src" target="_blank" rel="noopener" class="full">
        <img :src="src" :alt="alt" :width="w" :height="h" loading="lazy" decoding="async">
        <span class="sr">(opens the full-size image)</span>
      </a>
    </div>
    <figcaption v-if="caption">{{ caption }}</figcaption>
  </figure>
</template>

<style scoped>
.artefact { margin: 0; min-width: 0; width: 100%; max-width: var(--max); }
.mat {
  position: relative; padding: 10px; background: #fbf8ef; border-radius: 3px;
  box-shadow: 0 1px 0 rgb(23 42 47 / .08), 0 14px 30px -12px rgb(23 42 47 / .45);
  rotate: var(--tilt);
}
.ledger .mat { padding: 14px 14px 18px; background: linear-gradient(90deg, #ebe2cc 0 6px, #fbf8ef 6px); border-left: 1px solid #c9b993; }
.full { display: block; cursor: zoom-in; }
.mat img { display: block; width: 100%; height: auto; border: 1px solid #d8d2c0; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
/* A brass pin: head, highlight and a short shadow. */
.pin {
  position: absolute; top: -9px; left: 50%; width: 20px; height: 20px; margin-left: -10px; border-radius: 50%; z-index: 1;
  background: radial-gradient(circle at 35% 30%, #fff3c4 0 2px, #e0ad4a 3px, #9a6a17 9px);
  box-shadow: 2px 4px 4px rgb(23 42 47 / .35);
}
figcaption { margin: 14px 4px 0; font-family: 'Alegreya', Georgia, serif; font-style: italic; font-size: 1.0625rem; line-height: 1.45; color: var(--l3-ink-soft, #44585c); max-width: 60ch; }
</style>
