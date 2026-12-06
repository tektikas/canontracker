<script setup lang="ts">
definePageMeta({ layout: 'marketing' })
useMarketingSeo({ title: 'About', description: 'CanonTracker is made by TekTık, an independent software studio. It is a Nuxt app with a SQLite database, open source under AGPL-3.0.', path: '/about' })
</script>

<template>
  <div>
    <MarketingHero title="About CanonTracker" lead="A canon tracker for anyone building a story world, whether it ships as a game, a series, a book or all three: the AI does the reading and people keep the say." art="story-world" art-alt="A small painted world: a lighthouse on a rocky islet and a mountain pass with a bronze bell tower." />
    <div class="about">
      <section>
        <h2>Why it exists</h2>
        <p>Every long story ends up with a “bible”: the document that says who is who, where things are and what the rules of the world are. It is usually out of date, and nobody can say where a fact in it came from.</p>
        <p>CanonTracker builds that bible from the story itself. The AI reads your documents and proposes facts with the sentence they came from; a person decides; the bible stays tied to its sources, finds its own contradictions and shows what a change will touch.</p>
      </section>
      <section>
        <h2>Who makes it</h2>
        <p>CanonTracker is made by TekTık, an independent software studio. Which AI model does what is on the <NuxtLink to="/agents">AI agents</NuxtLink> page.</p>
        <p>It is a Nuxt app with a SQLite database, and it is <a :href="GITHUB">open source on GitHub</a> under <a :href="LICENSE_URL">AGPL-3.0</a>. Every change is in the <NuxtLink to="/changelog">changelog</NuxtLink>, and what comes next is on the <NuxtLink to="/roadmap">roadmap</NuxtLink>.</p>
      </section>
      <section>
        <h2>The sample stories</h2>
        <p>Broken Tide, Lantern Row and The Ashbell Pass are original, synthetic stories written for CanonTracker, with contradictions planted on purpose so you can see the checks work. They are not based on any published work.</p>
      </section>
      <section>
        <h2>Pricing and contact</h2>
        <p>Self-hosting is free. The hosted version starts free, with paid plans for more AI use and bigger teams. Questions? <a :href="CONTACT">Write to info@tektik.ai</a>. <NuxtLink to="/pricing">See pricing</NuxtLink>.</p>
      </section>
    </div>
    <MarketingCta />
  </div>
</template>

<style scoped>
.about { max-width: var(--mk-max); margin: 0 auto; padding: var(--mk-section) var(--mk-pad) 0; background: var(--mk-rule); display: grid; gap: var(--s-7); }
.about section { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); gap: var(--s-5) var(--s-6); }
.about h2 { font-size: var(--mk-h2); font-weight: 700; line-height: 1.12; letter-spacing: -0.02em; margin: 0; grid-row: span 3; text-wrap: balance; }
.about p { grid-column: 2; margin: 0; max-width: 62ch; line-height: 1.7; font-size: var(--mk-body); color: var(--muted); }
@media (max-width: 900px) {
  .about section { grid-template-columns: minmax(0, 1fr); gap: var(--s-3); }
  .about p { grid-column: 1; }
  .about h2 { grid-row: auto; }
}
</style>
