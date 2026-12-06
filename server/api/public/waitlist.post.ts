// The waitlist form (/signup while sign-up is closed, /waitlist): anonymous, outside the project guard. Same answer for every
// valid address; one confirmation mail per address per 10 min; 10 requests per 10 min per IP (server/utils/waitlist.ts).
export default defineEventHandler(event => joinWaitlist(event))
