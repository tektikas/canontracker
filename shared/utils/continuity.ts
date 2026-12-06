// A continuity report's findings counted by severity (server/utils/continuity.ts groundReport): a structured field the
// (English) UI and agents word themselves, so no fixed sentence is mixed into the AI's text, which is in the project's language.
export interface ContinuityCounts { findings: number, hard: number, soft: number, info: number, new: number }
export const continuityCountsText = (c: ContinuityCounts) => c.findings
  ? `${c.findings} finding${c.findings === 1 ? '' : 's'}: ${[c.hard && `${c.hard} hard`, c.soft && `${c.soft} soft`, c.info && `${c.info} to note`, c.new && `${c.new} not in canon yet`].filter(Boolean).join(', ')}.`
  : 'No finding is backed by canon.'
