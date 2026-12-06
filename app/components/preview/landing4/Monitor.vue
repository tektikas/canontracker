<script setup lang="ts">
// A real dark product screenshot (public/shots, scripts/shots/run.mjs) framed like a monitor in an edit suite.
withDefaults(defineProps<{ name: string, alt: string, label?: string, eager?: boolean, sizes?: string }>(), { sizes: '(max-width: 720px) 100vw, 720px' })
</script>

<template>
  <figure class="mon">
    <div class="bezel">
      <img
        :src="`/shots/${name}-dark-1280.webp`" :srcset="`/shots/${name}-dark-720.webp 720w, /shots/${name}-dark-1280.webp 1280w`" :sizes="sizes"
        :alt="alt" width="1280" height="800" :loading="eager ? 'eager' : 'lazy'" decoding="async"
      >
    </div>
    <figcaption v-if="label"><span class="led" aria-hidden="true" />{{ label }}</figcaption>
  </figure>
</template>

<style scoped>
.mon { margin: 0; min-width: 0; }
.bezel { padding: 10px; background: linear-gradient(#1a2129, #0d1217); border: 1px solid #26313b; border-radius: 6px; box-shadow: 0 30px 80px -30px rgba(0, 0, 0, .9), 0 0 0 1px rgba(0, 0, 0, .6), 0 0 60px -20px rgba(120, 170, 210, .18); }
.bezel img { display: block; width: 100%; height: auto; aspect-ratio: 8 / 5; background: #111214; }
figcaption { display: flex; align-items: center; gap: 8px; margin-top: 10px; font: 400 .8125rem/1.4 var(--l4-script); color: var(--l4-steel); }
.led { width: 7px; height: 7px; border-radius: 50%; background: var(--l4-lamp); box-shadow: 0 0 8px var(--l4-lamp); flex: none; }
</style>
