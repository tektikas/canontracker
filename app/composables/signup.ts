// Every sign-up entry ("Start free", "Sign up", "Create an account", plan buttons) goes through this (card c125). While sign-up is
// open it leads to /signup with the entry's own label; while it is closed (NUXT_SIGNUP_OPEN=false) it leads to the waitlist form
// and reads "Join the waitlist". The switch comes from plugins/signup.server.ts (every server render); unknown counts as closed:
// never a link to a form the server would refuse.
export const WAITLIST_LABEL = 'Join the waitlist'

export function useSignup() {
  const state = useState<boolean | null>('signup-open', () => null)
  const open = computed(() => state.value === true)
  return reactive({
    open,
    to: computed(() => (open.value ? '/signup' : '/waitlist')),
    label: (openLabel: string) => (open.value ? openLabel : WAITLIST_LABEL),
  })
}
