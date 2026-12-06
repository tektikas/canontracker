<script setup lang="ts">
// Open source, set like a book's copyright page: small, centred, exact. GITHUB and LICENSE_URL from app/utils/marketing.ts.
const repo = GITHUB.replace(/^https:\/\//, '')
</script>

<template>
  <section class="leaf rights" aria-labelledby="ed-open">
    <h2 id="ed-open" class="sc">Open source</h2>
    <p class="free">Free to self-host, with every feature.</p>
    <p class="lic">
      CanonTracker is free software, published under the GNU Affero General Public License, version 3
      (<a :href="LICENSE_URL">AGPL-3.0</a>).
    </p>
    <p>
      Run the whole app on your own server, free, with every feature in it. When you self-host, you connect it to an AI provider
      account of your choice, which bills you for its usage. If you run a modified version as a service for others, you share its
      source.
    </p>
    <p class="repo"><a :href="GITHUB" class="ed-btn primary">Read the code on GitHub</a></p>
    <p class="addr">{{ repo }}</p>
  </section>
</template>

<style scoped>
.rights { max-width: 40rem !important; text-align: center; font-size: 1.0625rem; }
.free { margin-bottom: 18px !important; font-style: italic; font-size: clamp(1.6rem, 1.2rem + 1.4vw, 2.2rem); line-height: 1.2; color: var(--ink) !important; }
h2 { margin: 0 0 20px; font-size: 1.35rem; font-weight: 700; letter-spacing: 0.08em; }
.lic { font-style: italic; font-size: 1.12em; }
p { color: var(--ink-2); }
.lic { color: var(--ink); }
.repo { margin: 28px 0 8px !important; }
.addr { margin: 0 !important; font-size: 0.9rem; font-variant-numeric: lining-nums; }
</style>
