// "Resend": mails a fresh confirmation link to the signed-in person's current address. 3 per hour per person (counted from the
// stored tokens, sign-up's message included). Guests have no mailbox.
export default defineEventHandler(async (event) => {
  const { user } = await requireUser(event)
  if (user.email_verified_at) return { status: 'verified' as const }
  const status = await sendVerification(event, user)
  if (status === 'throttled') {
    const retryAt = verifyRetryAt(user.id)
    throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `You can get three e-mails an hour, including the one sent at sign-up. Try again after ${retryAt ? retryAt.slice(11, 16) + ' UTC' : 'a while'}.`, data: { retry_at: retryAt } })
  }
  if (status === 'none') throw createError({ statusCode: 409, statusMessage: 'NO_MAILBOX', message: 'Demo accounts have no e-mail to confirm. Sign up to get your own.' })
  if (status === 'failed') throw createError({ statusCode: 502, statusMessage: 'MAIL_FAILED', message: 'We couldn’t send the e-mail just now. Try again in a minute.' })
  return { status }
})
