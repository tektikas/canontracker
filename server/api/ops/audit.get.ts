// Ops (card c133): admin_audit, newest first. ?limit=&email= (server/utils/admin-users.ts).
export default defineEventHandler((event) => {
  requireOpsToken(event)
  return listAdminAudit(getQuery(event))
})
