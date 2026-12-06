// One Create entity proposal as its preview shows it (every member reads).
export default defineEventHandler(event => readEntityProposal(getRouterParam(event, 'id')!))
