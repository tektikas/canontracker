import { attributeAnswer, attributeOf, readAnswer } from './attributes.ts'

// A fact in plain language, for every screen (c184): never a predicate arrow ("Thomas → age_is → 27").
// - an attribute: "Thomas's age at D3: 27", "Thomas's status: dead", "Leya's location at D1 08:00: Harbor";
// - a claim: "Thomas says: The anomaly isn't a black hole." (the statement as the speaker's words; no speaker = the statement);
// - a sentence, and every other fact: its statement, which is already one plain sentence.
// `time` turns a stored story-time label ("D3", "D1 08:00") into what the screen shows (the story calendar: calendarText); the
// raw label otherwise. An attribute with no answer reads as its statement.
// `language` is the project's (projects.language: a code or a name typed under Other; null = not known yet, read as English). The
// attribute template is English words around the answer, so it is used only in an English project; in any other the attribute
// reads as its statement, which the AI wrote in the project's language (c191f: "Thomas’s full name: Dr. Thomas Brandt" beside
// Turkish facts, while the queue row said "Thomas'ın tam adı Dr. Thomas Brandt'tır."). A claim's speaker then reads "Thomas: …",
// no English "says".
export interface FactTextInput {
  kind?: string | null, subject: string, predicate: string, object: string | null, value?: string | null, statement: string
  time_label?: string | null, speaker?: string | null
}
// Always ’s, also after an s (“Thomas’s age”, “Holmes’s status”), as the card's own example reads.
export const possessive = (name: string) => `${name}’s`

export const englishProject = (language: string | null | undefined) => !language?.trim() || /^(en|english)$/i.test(language.trim())

export function factText(f: FactTextInput, opts: { time?: (label: string) => string, language?: string | null } = {}): string {
  const statement = f.statement.trim()
  const english = englishProject(opts.language)
  if (f.kind === 'claim') return f.speaker?.trim() ? `${f.speaker.trim()}${english ? ' says' : ''}: ${statement}` : statement
  const a = attributeOf(f)
  const answer = a ? attributeAnswer(f) : null
  if (!a || !answer || !english) return statement
  const when = f.time_label?.trim() ? ` at ${opts.time ? opts.time(f.time_label.trim()) : f.time_label.trim()}` : ''
  return `${possessive(f.subject.trim())} ${a.label}${when}: ${readAnswer(a.key, answer)}`
}
