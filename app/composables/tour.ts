// The guided demo tour (GuidedTour.vue in the default layout). `step` is null when no tour is running. It survives a reload
// through sessionStorage, keyed per person and project: switching projects (a full reload) never resumes a tour that was
// started in another project.
export function useTour() {
  const me = useMe()
  const key = () => `sb-tour-step:${me.value?.user?.id}:${me.value?.current?.project.id}`
  const step = useState<number | null>('tour-step', () => null)
  const set = (n: number | null) => {
    step.value = n
    try {
      if (n == null) sessionStorage.removeItem(key())
      else sessionStorage.setItem(key(), String(n))
    } catch {}
  }
  const saved = () => {
    try {
      const v = sessionStorage.getItem(key())
      return v == null ? null : Number(v)
    } catch {
      return null
    }
  }
  const resume = () => {
    const v = saved()
    if (v != null && step.value == null) step.value = v
  }
  // The tour opens by itself at most once per person and project; ending it (Skip tour, Esc, Finish) counts too.
  // Taking it again on purpose (Home's "Take the tour") ignores this.
  const seenKey = () => `sb-tour-seen:${me.value?.user?.id}:${me.value?.current?.project.id}`
  const seen = () => {
    try {
      return localStorage.getItem(seenKey()) != null
    } catch {
      return false
    }
  }
  const markSeen = () => {
    try {
      localStorage.setItem(seenKey(), '1')
    } catch {}
  }
  return { step, set, saved, resume, seen, markSeen, start: () => set(0), stop: () => { markSeen(); set(null) } }
}

// What the person just did, so the tour can move on by itself: Review sets it after a decision (`did: 'rejected'` with the
// candidate id, `did: 'bulk'` after accepting the verified ones), Conflicts after a scan and Changes after an analysis.
export const useTourSignal = () => useState<{ did: string, id?: string } | null>('tour-signal', () => null)
