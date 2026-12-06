// Propose canon wording in the project's language (server/utils/language.ts proposeCanonWording): the AI words each canon fact
// whose statement isn't in it; nothing changes. The person reads the list and confirms (POST /api/language/canon/confirm).
// Editors and up, in the web app only: changing canon wording is a person's decision, never an agent's.
// Body { expect_project }: the project the page showed (409 PROJECT_CHANGED after a switch in another tab).
export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  requireExpectedProject(await readObject<{ expect_project?: unknown }>(event))
  return proposeCanonWording()
})
