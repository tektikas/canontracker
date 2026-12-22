// Shared confirmation flow for moving published (protected) canon facts to another timeline: Canon, Library, and Project
// settings (TimelinesEditor). Catches 409 PUBLISHED_MOVE_CONFIRM, shows askConfirm with the server's sentence, up to 3
// statements and "and N more", and sends back confirm_published: <count>. If the count changed while the dialog was open,
// the server asks again with the new numbers.
export interface PublishedMoveConfirmData {
  code: 'PUBLISHED_MOVE_CONFIRM'
  count: number
  sources: { document_id: string, title: string }[]
  facts: { id: string, statement: string }[]
  from: string
  to: string
}

export function publishedMovePrompt(e: unknown): { message: string, data: PublishedMoveConfirmData } | null {
  const err = e as { data?: { data?: PublishedMoveConfirmData, message?: string, statusCode?: number }, statusCode?: number, status?: number }
  const status = err?.statusCode ?? err?.status ?? err?.data?.statusCode
  const inner = err?.data?.data
  if (status !== 409 || inner?.code !== 'PUBLISHED_MOVE_CONFIRM' || typeof inner.count !== 'number') return null
  return { message: err?.data?.message || errorMessage(e), data: inner }
}

export async function withPublishedMoveConfirm<T>(
  send: (confirmPublished?: number) => Promise<T>,
): Promise<{ ok: true, result: T } | { ok: false, cancelled: true }> {
  let confirmPublished: number | undefined
  for (let tries = 0; tries < 5; tries++) {
    try {
      return { ok: true, result: await send(confirmPublished) }
    } catch (e) {
      const prompt = publishedMovePrompt(e)
      if (!prompt) throw e
      const { count, facts } = prompt.data
      const items = facts.slice(0, 3).map(f => f.statement)
      const rem = count - items.length
      const ok = await askConfirm({
        title: count === 1 ? 'Move this published fact?' : 'Move published facts?',
        body: prompt.message,
        items,
        more: rem > 0 ? `and ${rem} more` : undefined,
        confirm: 'Move',
        cancel: 'Cancel',
      })
      if (!ok) return { ok: false, cancelled: true }
      confirmPublished = count
    }
  }
  return { ok: false, cancelled: true }
}
