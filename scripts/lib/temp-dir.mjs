// Temp folders that a check or probe removes on every exit: success, a thrown error, process.exit(n) anywhere, SIGINT and SIGTERM.
// `exit` handlers can't await, so removal is synchronous. A signal re-exits with its conventional code (SIGINT 130, SIGTERM 143),
// which runs the same `exit` removal, unless the script has its own listener for that signal: then that listener decides (its exit
// still removes the folders). SIGKILL can't be caught; nothing can clean up after it.
// A folder the script made read-only (chmod) is made writable again before removal is retried once.
// Child servers registered with killOnExit() are killed (SIGKILL by default, by the PID this process holds) before their folders go.
import { chmodSync, lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dirs = new Set()
const children = new Map() // child → the signal it gets
let armed = false

function cleanup() {
  for (const [child, signal] of children) if (child.exitCode === null && child.signalCode === null) try { child.kill(signal) } catch {}
  children.clear()
  for (const dir of dirs) try { remove(dir) } catch (error) { console.error(`could not remove ${dir}: ${error.message}`) }
  dirs.clear()
}

// maxRetries: a child killed a moment ago may still be closing files in the folder (ENOTEMPTY/EBUSY).
const rm = dir => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
function remove(dir) {
  // Any error, not only EACCES/EPERM: on macOS a read-only subfolder fails as ENOTEMPTY.
  try { rm(dir) } catch {
    writable(dir)
    rm(dir)
  }
}
// chmod -R u+rwx on the folders (deleting an entry needs write on its folder, listing it read and search).
function writable(dir) {
  try { chmodSync(dir, lstatSync(dir).mode | 0o700) } catch {}
  let names = []
  try { names = readdirSync(dir, { withFileTypes: true }) } catch {}
  for (const e of names) if (e.isDirectory()) writable(join(dir, e.name))
}

function arm() {
  if (armed) return
  armed = true
  process.on('exit', cleanup)
  // The script's own listener (added before or after this one) decides; ours only exits when it is the only one.
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(signal, () => { if (process.listenerCount(signal) === 1) process.exit(code) })
}

/** A new folder under the OS temp dir, removed when this process exits however it exits. */
export function tempDir(prefix) {
  arm()
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.add(dir)
  return dir
}

/** Remove a tempDir() folder now (a script that makes many). */
export function removeTempDir(dir) {
  remove(dir)
  dirs.delete(dir)
}

/** Kill this child process (if still running) before the temp folders are removed at exit. Returns the child.
 *  SIGTERM instead of SIGKILL for a child that cleans up after itself (another script using this helper). */
export function killOnExit(child, signal = 'SIGKILL') {
  arm()
  children.set(child, signal)
  child.once('exit', () => children.delete(child))
  return child
}
