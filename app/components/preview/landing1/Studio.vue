<script setup lang="ts">
// Studios and teams, set as a journal's masthead: who does what, agents listed last as contributors who only propose.
const ROLES = [
  { role: 'Owners', does: 'run the studio and its plan. A studio always keeps one.' },
  { role: 'Admins', does: 'manage the team and load sample worlds.' },
  { role: 'Editors', does: 'import, write and decide what becomes canon.' },
  { role: 'Viewers', does: 'read everything, ask questions and join the team’s conversations.' },
]
</script>

<template>
  <section class="leaf" aria-labelledby="ed-team">
    <div class="grid">
      <div>
        <h2 id="ed-team" class="leaf-title">One canon for the whole studio</h2>
        <p class="leaf-lead">
          A studio holds your team and its projects, each with its own data. Everyone reads the same canon, and every decision
          carries the name of the person who made it. Invite people with a link: a role, an expiry, single use, revocable.
        </p>
      </div>

      <div class="masthead" aria-label="Roles in a studio">
        <p class="mh-title sc">The masthead</p>
        <dl>
          <div v-for="r in ROLES" :key="r.role">
            <dt class="sc">{{ r.role }}</dt>
            <dd>{{ r.does }}</dd>
          </div>
        </dl>
        <div class="contrib">
          <p class="sc">Contributing agents</p>
          <p>
            Connect Claude Code, Cursor or any MCP client with a token. Agents read canon, check facts and propose; no token,
            at any level, can accept, reject or apply anything. Their work is in the audit log, marked “via agent”.
          </p>
        </div>
      </div>

      <figure class="map">
        <img class="engraving" src="/preview/landing-1/map-640.webp" srcset="/preview/landing-1/map-640.webp 640w, /preview/landing-1/map-960.webp 960w" sizes="(max-width: 900px) 90vw, 640px" width="960" height="640" alt="An engraved map of an invented island chain with dotted sea routes." loading="lazy" decoding="async">
      </figure>
    </div>
  </section>
</template>

<style scoped>
/* The paragraph and the masthead centred against each other; the map closes the section under both. */
.grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 26rem); gap: clamp(40px, 7vw, 112px); align-items: center; }
.map { grid-column: 1 / -1; justify-self: center; margin: 0; width: 60%; max-width: 640px; }
.map img { display: block; width: 100%; height: auto; }
/* Centred like the masthead page of a literary journal, between two heavy rules. */
.masthead { text-align: center; padding: 28px 8px 32px; border-top: 3px double var(--ink); border-bottom: 3px double var(--ink); }
.mh-title { margin: 0 0 24px !important; font-size: 1.35rem; font-weight: 700; letter-spacing: 0.08em; }
dl { margin: 0; display: grid; gap: 18px; }
dt { font-weight: 700; letter-spacing: 0.08em; }
dd { margin: 2px 0 0; font-style: italic; color: var(--ink-2); }
.contrib { margin-top: 28px; padding-top: 22px; border-top: 1px solid var(--rule); }
.contrib p { margin: 0; }
.contrib .sc { font-weight: 700; letter-spacing: 0.08em; margin-bottom: 6px; color: var(--pencil); }
.contrib p:last-child { font-size: 1.0625rem; color: var(--ink-2); }
@media (max-width: 900px) {
  .grid { grid-template-columns: minmax(0, 1fr); }
  .map { width: 90%; }
  .masthead { max-width: 30rem; }
}
</style>
