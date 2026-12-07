import { mkdirSync, writeFileSync, renameSync, rmSync, existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

// The operation includes COMMIT. Keep backups until it succeeds, so row/commit failure leaves undo retryable.
// Stage is called only after the undo guards pass under the transaction's write lock.
export function withRestoredPortraits<T>(operation: (stage: (portraits: Record<string, string | null>) => void) => T): T {
  const dir = portraitDir()
  const tag = randomUUID()
  const files: { path: string, temp: string, backup: string, bytes: string | null, backedUp: boolean, installed: boolean }[] = []
  let restored = false
  try {
    const result = operation(portraits => {
      files.push(...Object.entries(portraits).map(([id, bytes]) => ({
        path: portraitPath(id), temp: join(dir, `${id}.${tag}.tmp`), backup: join(dir, `${id}.${tag}.bak`), bytes,
        backedUp: false, installed: false,
      })))
      mkdirSync(dir, { recursive: true })
      for (const f of files) if (f.bytes !== null) writeFileSync(f.temp, Buffer.from(f.bytes, 'base64'), { flag: 'wx' })
      for (const f of files) {
        if (existsSync(f.path)) { renameSync(f.path, f.backup); f.backedUp = true }
        if (f.bytes !== null) { renameSync(f.temp, f.path); f.installed = true }
      }
    })
    restored = true
    return result
  } catch (e) {
    for (const f of files.toReversed()) {
      if (f.installed) rmSync(f.path, { force: true })
      if (f.backedUp) renameSync(f.backup, f.path)
    }
    throw e
  } finally {
    for (const f of files) {
      // Cleanup must not turn a successful restore into a failed row transaction. Preserve backups if rollback failed.
      try { rmSync(f.temp, { force: true }) } catch {}
      if (restored) { try { rmSync(f.backup, { force: true }) } catch {} }
    }
  }
}
