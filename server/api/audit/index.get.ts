export default defineEventHandler(async event => listAudit('desc', await isSiteAdmin(event)))
