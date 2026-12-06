// Whether self sign-up is open (NUXT_SIGNUP_OPEN, card c125), read from the server's config while rendering and handed to the
// browser in the payload, so every page knows it, including those that never load /api/me (share links, previews).
export default defineNuxtPlugin(() => {
  useState<boolean>('signup-open', () => signupSwitch(useRuntimeConfig().signupOpen))
})
