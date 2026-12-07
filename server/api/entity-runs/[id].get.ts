// One Create entity run (c182): its instruction, the names offered (with matches and questions), what was ticked and answered,
// and per entity the page and the candidates made with their class and their review status now. Every member reads it.
export default defineEventHandler(event => readEntityRun(getRouterParam(event, 'id')!))
