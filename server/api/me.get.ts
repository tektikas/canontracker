// Who is signed in, what they can open and where they are. Public: signed-out visitors get { user: null } and the model status.
export default defineEventHandler(async (event) => {
  const model = modelInfo()
  const session = await getUserSession(event)
  const found = session.user && useDb().prepare('select id, name, email, guest, email_verified_at, disabled_at, palette from users where id = ?').get(session.user.id) as { id: string, name: string, email: string, guest: number, email_verified_at: string | null, disabled_at: string | null, palette: string | null } | undefined
  // A disabled account (server/utils/admin-users.ts) reads as signed out, and its cookie is cleared.
  if (found && found.disabled_at) await clearUserSession(event)
  const row = found && !found.disabled_at ? found : undefined
  // signup_open: whether "Start free" creates an account or shows the waitlist (NUXT_SIGNUP_OPEN, server/utils/waitlist.ts).
  const signup_open = signupOpen()
  if (!row) return { user: null, model, signup_open, studios: [], projects: [], current: null }
  // guest: a "Try the demo" account (POST /api/auth/guest); the shell shows a banner offering a real sign-up.
  // site_admin: may open /admin/settings (NUXT_SITE_ADMINS); the account menu shows the link.
  const user = { id: row.id, name: row.name, email: row.email, guest: !!row.guest, site_admin: await isSiteAdmin(event), email_verified: !!row.guest || !!row.email_verified_at, email_verified_at: row.email_verified_at, palette: cleanPalette(row.palette) }

  const studios = useDb().prepare(`select s.id, s.name, m.role from memberships m join studios s on s.id = m.studio_id
    where m.user_id = ? order by s.created_at`).all(user.id) as { id: string, name: string, role: Role }[]
  const projects = projectsFor(user.id)
  let current = projects.find(p => p.id === session.projectId)
  // The project they had open is gone (removed from the studio, or never set): fall back to the first one they can open.
  if (!current && (projects[0] || session.projectId)) {
    current = projects[0]
    await switchProject(event, user.id, current?.id ?? null)
  }
  // After switchProject (it rewrites the cookie from the request's): keep the sign-in going 30 days from today.
  await renewSession(event)
  return {
    user,
    model,
    signup_open,
    studios,
    projects: projects.map(p => ({ id: p.id, name: p.name, studio_id: p.studio_id, studio_name: p.studio_name })),
    current: current ? { project: { id: current.id, name: current.name, medium: mediumOf(current.medium), language: current.language ?? null, calendar: readCalendar(current.calendar), calendar_version: calendarVersion(readCalendar(current.calendar)), timeline_calendars: timelineCalendars(current.id) }, studio: { id: current.studio_id, name: current.studio_name }, role: current.role, billing: { plan: studioPlan(current.studio_id), payment_issue: billingState(current.studio_id).payment_issue } } : null,
  }
})

// Branches with a calendar of their own (server/utils/calendar.ts calendars()): { <timeline id>: { calendar, calendar_version } }.
// Every other timeline (main included) reads in the project calendar. The app formats and parses a fact's times with its
// timeline's entry (useStoryCalendar().forFact) and sends that calendar_version with times it typed.
function timelineCalendars(projectId: string) {
  return Object.fromEntries(calendars(projectId).owned.map(([id, calendar]) => [id, { calendar, calendar_version: calendarVersion(calendar) }]))
}
