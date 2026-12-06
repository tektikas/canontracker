interface InviteRow { id: string, studio_id: string, role: Role, created_by: string, expires_at: string, accepted_at: string | null, revoked_at: string | null }

export const GUEST_NO_INVITES = 'The demo can’t make invite links. Invites come from a studio on a CanonTracker account.'
export const GUEST_INVITE = 'This invite link was made in the demo, so it can’t create an account. Ask a studio owner or admin for a new link.'

/** 403 for an invite whose creator is a guest (Try the demo): such a link never creates an account. */
export const guestInviteRefused = () => createError({ statusCode: 403, statusMessage: 'INVITE_FROM_GUEST', message: GUEST_INVITE, data: { code: 'INVITE_FROM_GUEST' } })

/** Whether the invite's creator is a guest, read now (sign-up checks it again inside its transaction). */
export const inviteFromGuest = (inviteId: string) => !!(useDb().prepare('select u.guest from invites i join users u on u.id = i.created_by where i.id = ?')
  .get(inviteId) as { guest: number | null } | undefined)?.guest

export function findInvite(token: string) {
  const invite = useDb().prepare(`select i.*, s.name studio_name, u.name created_by_name, u.guest created_by_guest from invites i join studios s on s.id = i.studio_id
    join users u on u.id = i.created_by where i.token = ?`).get(token) as unknown as (InviteRow & { studio_name: string, created_by_name: string, created_by_guest: number | null }) | undefined
  if (!invite) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'This invite link is not valid. Ask for a new one.' })
  const status = invite.revoked_at ? 'revoked' : invite.accepted_at ? 'used' : invite.expires_at <= now() ? 'expired' : 'valid'
  return { ...invite, status }
}
