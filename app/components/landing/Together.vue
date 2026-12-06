<script setup lang="ts">
// Co-writers and teams (studios, roles, shared canon, names on decisions) and open source (AGPL-3.0, self-host), side by side.
const ROLES = [
  { role: 'Owners and admins', text: 'run the studio and invite people with a link.' },
  { role: 'Editors', text: 'import, write and decide what goes into the canon.' },
  { role: 'Viewers', text: 'read everything and ask questions.' },
]
</script>

<template>
  <section class="band together" aria-label="Teams and open source">
    <div class="col">
      <h2 class="col-title">Write it together</h2>
      <p>
        Bring co-writers, editors and your narrative team into one studio: the shared space for your team and its projects,
        with one shared canon for every project.
        Each decision keeps the name of the person who made it, so you can always see who changed what.
      </p>
      <ul class="roles">
        <li v-for="r in ROLES" :key="r.role"><b>{{ r.role }}</b> {{ r.text }}</li>
      </ul>
    </div>
    <div class="col oss">
      <h2 class="col-title">Open source</h2>
      <p>
        CanonTracker is open source under <span class="nowrap"><a :href="LICENSE_URL" class="lic">AGPL-3.0</a>.</span> Run it on your own server for free, with every feature, or let us host it
        for you.
      </p>
      <a :href="GITHUB" class="lw-btn">View the code on GitHub</a>
    </div>
  </section>
</template>

<style scoped>
.together { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); gap: clamp(40px, 6vw, 96px); }
.col-title { font-size: clamp(1.8rem, 1.3rem + 1.8vw, 2.6rem); font-weight: 700; letter-spacing: -0.015em; line-height: 1.1; margin-bottom: 16px; }
.col p { max-width: 36rem; color: var(--muted); }
.roles { list-style: none; margin: 20px 0 0; padding: 0; display: grid; gap: 10px; }
.roles li { padding-left: 18px; position: relative; }
.roles li::before { content: ''; position: absolute; left: 0; top: 0.62em; width: 8px; height: 8px; border-radius: 50%; background: var(--action); }
/* A real tap target for the inline licence link; its full stop stays with it (an inline-block lets the line break after it). */
.nowrap { white-space: nowrap; }
.lic { display: inline-block; padding: 10px 0; margin: -10px 0; }
.oss { padding: clamp(24px, 3vw, 40px); background: var(--mk-band); border-radius: 20px; align-self: start; }
.oss p { margin-bottom: 24px; }
@media (max-width: 840px) {
  .together { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 480px) {
  .oss .lw-btn { width: 100%; white-space: normal; text-align: center; }
}
</style>
