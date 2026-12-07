// Create entity from a document (c169) is retired: entity generation (c182) is the one door, POST /api/documents/<id>/entities
// (names step) then …/entities/extract. Nothing is read or stored here.
export default defineEventHandler(() => {
  throw createError({ statusCode: 410, statusMessage: 'USE_ENTITY_GENERATION', message: 'Create entity works differently now. Open Create entity again on this document.', data: { code: 'USE_ENTITY_GENERATION' } })
})
