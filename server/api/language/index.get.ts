// The open project's language and how much of its AI-written text isn't in it yet: pending candidates and canon facts whose
// statement the detector reads as another language or a mix (other = to_check: the banner's count, the Review filter's list and
// what a rewording run sends), and those it can't tell (unsure, never sent). shared/utils/language.ts statementLanguage, names
// left out. Every member.
export default defineEventHandler(() => {
  const pending = notInLanguage('pending')
  const canon = notInLanguage('canon')
  const total = (status: string) => (useDb().prepare('select count(*) n from facts where project_id = ? and status = ?').get(pid(), status) as { n: number }).n
  return {
    language: pending.language.code, name: pending.language.name, source: pending.language.source, languages: LANGUAGES,
    pending: { total: total('pending'), other: pending.other, to_check: pending.facts.length, unsure: pending.unsure },
    canon: { total: total('canon'), other: canon.other, to_check: canon.facts.length, unsure: canon.unsure },
    live: modelInfo('extract').mode === 'meta', max_per_run: REWORD_MAX,
    // false for a language typed under Other: the detector reads only LANGUAGES, so it can't tell what is already in it.
    detectable: pending.language.code == null || isLanguageCode(pending.language.code),
  }
})
