export default defineEventHandler(() => {
  const rows = useDb().prepare(`select c.*, (select name from users where id = c.decided_by) decided_by_name, (select name from users where id = c.reverted_by) reverted_by_name,
    (select name from api_tokens where id = c.decided_token) decided_via, (select name from api_tokens where id = c.reverted_token) reverted_via
    from changes c where c.project_id = ? order by c.rowid desc`).all(pid()) as unknown as (ChangeRow & { decided_by_name: string | null, reverted_by_name: string | null, decided_via: string | null, reverted_via: string | null })[]
  const readImpact = impactReader()
  return rows.map(c => ({ ...c, impact: readImpact(c.impact),
    impact_stale: c.impact_stale ? JSON.parse(c.impact_stale) as { audit_id: string, from: string, into: string, at: string } : null }))
})
