<template>
  <!-- The running head of the journal: name on the left, the few places a reader goes next on the right. -->
  <header class="mast">
    <NuxtLink to="/preview/landing-1" class="name sc" aria-label="CanonTracker, home">CanonTracker</NuxtLink>
    <nav aria-label="Site">
      <NuxtLink to="/features" class="wide">Features</NuxtLink>
      <NuxtLink to="/pricing" class="wide">Pricing</NuxtLink>
      <NuxtLink to="/login">Sign in</NuxtLink>
      <NuxtLink to="/signup" class="start sc">Start free</NuxtLink>
    </nav>
  </header>
</template>

<style scoped>
.mast { max-width: 1240px; margin: 0 auto; padding: 0 var(--gutter); display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 64px; border-bottom: 1px solid var(--ink); box-shadow: 0 3px 0 -2px var(--ink); }
.name { display: inline-flex; align-items: center; min-height: 44px; font-size: 1.25rem; font-weight: 700; letter-spacing: 0.06em; text-decoration: none; }
nav { display: flex; align-items: center; gap: clamp(4px, 2vw, 24px); }
nav a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 4px; text-decoration: none; font-size: 1rem; }
nav a:hover { text-decoration: underline; }
.start { padding: 0 12px; border: 1px solid var(--ink); border-radius: 2px; letter-spacing: 0.05em; }
.start:hover { background: var(--ink); color: var(--paper) !important; text-decoration: none; }
@media (max-width: 640px) { .wide { display: none !important; } }
@media (max-width: 370px) { .name { font-size: 1.0625rem; } }
</style>
