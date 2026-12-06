// What a person reads when a request failed (app/composables/api.ts errorMessage). A machine code (`statusMessage: 'WEAK_PASSWORD'`,
// h3 copies it into `message` when a route sends no sentence) is a field for the UI and for agents, never the sentence itself.
export const isCodeText = (s: unknown): boolean => typeof s === 'string' && /^[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)*$/.test(s.trim())

/** The API's own sentence, or null when it sent only a code (or nothing). */
export function apiSentence(data: { message?: unknown, statusMessage?: unknown } | undefined): string | null {
  for (const t of [data?.message, data?.statusMessage]) if (typeof t === 'string' && t.trim() && !isCodeText(t)) return t
  return null
}
