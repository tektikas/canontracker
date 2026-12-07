// Sending a c169 proposal to Review is retired (c182): entity generation makes its candidates itself. Dismiss stays; nothing
// is stored here.
export default defineEventHandler(() => {
  throw createError({ statusCode: 410, statusMessage: 'USE_ENTITY_GENERATION', message: 'This proposal can no longer be sent to Review. Run Create entity on the document again.', data: { code: 'USE_ENTITY_GENERATION' } })
})
