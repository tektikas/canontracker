// Re-phrase pending candidates in the project's language (server/utils/language.ts rephrasePending): the AI rewrites only the
// statement of candidates whose wording isn't in it, up to REWORD_MAX a run. Editors and up, in the web app only (never an
// agent token). A live AI run like extraction: metered, paid from the studio's wallet, recorded in model_calls;
// each changed candidate is audited. The body names the project the page showed ({ expect_project }): 409 PROJECT_CHANGED if
// another tab switched the session since. Candidates stay pending; their critic opinions read as earlier (the wording changed).
export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  requireExpectedProject(await readObject<{ expect_project?: unknown }>(event))
  return rephrasePending()
})
