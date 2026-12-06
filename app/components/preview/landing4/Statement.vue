<script setup lang="ts">
// The page's one typographic moment: the human gate, word by word as it scrolls into view. With reduced motion (and on the
// server) every word is already lit.
const props = defineProps<{ text: string, id?: string }>()
const words = computed(() => props.text.split(' '))
const root = ref<HTMLElement>()
const lit = ref(Number.POSITIVE_INFINITY)
let raf = 0
let io: IntersectionObserver | undefined

function measure() {
  raf = 0
  const el = root.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const vh = window.innerHeight
  // All words lit once the line's middle reaches 45% of the viewport; none while it sits below 90%.
  const p = Math.min(1, Math.max(0, (vh * 0.9 - (r.top + r.height / 2)) / (vh * 0.45)))
  lit.value = Math.round(p * words.value.length)
}
const onScroll = () => { if (!raf) raf = requestAnimationFrame(measure) }

onMounted(() => {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  measure()
  io = new IntersectionObserver(([e]) => {
    if (e?.isIntersecting) { window.addEventListener('scroll', onScroll, { passive: true }); onScroll() }
    else window.removeEventListener('scroll', onScroll)
  })
  if (root.value) io.observe(root.value)
})
onBeforeUnmount(() => {
  io?.disconnect()
  window.removeEventListener('scroll', onScroll)
  if (raf) cancelAnimationFrame(raf)
})
</script>

<template>
  <h2 :id="id" ref="root" class="stmt" :aria-label="text">
    <span v-for="(w, i) in words" :key="i" aria-hidden="true" :class="{ on: i < lit }">{{ `${w} ` }}</span>
  </h2>
</template>

<style scoped>
.stmt { margin: 0; font: 900 clamp(3rem, 1.2rem + 7.4vw, 8.5rem)/.86 var(--l4-display); letter-spacing: -.01em; color: var(--l4-paper); text-wrap: balance; }
span { color: #3a4652; transition: color .35s ease; }
span.on { color: var(--l4-paper); }
@media (prefers-reduced-motion: reduce) { span { transition: none; } }
</style>
