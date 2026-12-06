// Team's AI limit add-on (c166, c167): { multiplier: 2 | 5 | null, request_id? } (`level` is the same as `multiplier`) adds,
// switches or cancels it on the studio's Team subscription with one change on Stripe (server/utils/billing.ts changeAddon).
// request_id: the page's id for one click; a known one answers the current state and changes nothing.
// Owner only, signed in on the web (never an agent token, never a guest).
export default defineEventHandler(async event => changeAddon(event, await readObject<{ multiplier?: unknown, level?: unknown, request_id?: unknown }>(event)))
