// Site admins: studios' AI wallets. ?q= finds studios by id, name or an owner's e-mail (20 at most, with balances); ?studio=<id>
// opens one studio's wallet and ledger. Always lists the newest manual adjustments across studios (who, when, how much, why).
export default defineEventHandler(async (event) => {
  await requireSiteAdmin(event)
  const db = useDb()
  const q = getQuery(event)
  const text = typeof q.q === 'string' ? q.q.trim().slice(0, 200) : ''
  const like = `%${text.toLowerCase().replace(/[%_\\]/g, c => `\\${c}`)}%`
  const found = text
    ? db.prepare(`select distinct s.id, s.name, s.created_at from studios s
        left join memberships m on m.studio_id = s.id and m.role = 'owner' left join users u on u.id = m.user_id
        where (s.id = ? or lower(s.name) like ? escape '\\' or lower(u.email) like ? escape '\\')
          and s.id not in (select m2.studio_id from memberships m2 join users u2 on u2.id = m2.user_id where u2.guest = 1 or u2.email like 'template-%@demo.invalid')
        order by s.created_at desc limit 20`).all(text, like, like) as { id: string, name: string, created_at: string }[]
    : []
  const owners = (id: string) => (db.prepare(`select u.email from memberships m join users u on u.id = m.user_id where m.studio_id = ? and m.role = 'owner' order by m.created_at`).all(id) as { email: string }[]).map(o => o.email)
  const studios = found.map((s) => {
    const w = walletState(s.id)
    return { ...s, owners: owners(s.id), plan: w.plan, credits_usd: w.credits_usd, allowance_left_usd: w.allowance_left_usd, spendable_usd: w.spendable_usd }
  })
  const studioId = typeof q.studio === 'string' ? q.studio : ''
  const studio = studioId ? db.prepare('select id, name, created_at from studios where id = ?').get(studioId) as { id: string, name: string, created_at: string } | undefined : undefined
  if (studioId && !studio) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'No studio with that id.' })
  const adjustments = db.prepare(`select e.id, e.studio_id, s.name studio_name, e.amount_usd, e.note, e.actor_email, e.created_at from wallet_entries e
    join studios s on s.id = e.studio_id where e.kind = 'admin_adjust' order by e.rowid desc limit 50`).all() as { id: string, studio_id: string, studio_name: string, amount_usd: number, note: string, actor_email: string, created_at: string }[]
  return {
    studios,
    studio: studio ? { ...studio, owners: owners(studio.id), wallet: walletState(studio.id), history: walletHistory(studio.id, 200) } : null,
    adjustments,
  }
})
