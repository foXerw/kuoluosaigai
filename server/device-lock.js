import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

// ESRCH is meaningful only on the same boot and in the same PID namespace.
// Unknown owners (including legacy empty locks) always require manual review.
function processScope() {
  try {
    return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() +
      '/' + fs.readlinkSync('/proc/self/ns/pid')
  } catch {
    return null
  }
}
const scope = processScope()
const STUCK_MS = 30000

export function createDeviceLock(file, onBlocked) {
  const dir = file + '.lock'
  let warned = false

  function recover() {
    try {
      if (!scope || !fs.lstatSync(dir).isDirectory()) return false
      const entries = fs.readdirSync(dir)
      if (entries.length !== 1) return false
      const match = /^([1-9]\d{0,8})-([a-f0-9-]{36})$/.exec(entries[0])
      if (!match) return false
      const marker = path.join(dir, entries[0])
      if (fs.readFileSync(marker, 'utf8') !== scope) return false
      try {
        process.kill(Number(match[1]), 0)
        return false
      } catch (err) {
        if (err.code !== 'ESRCH') return false
      }
      // Unlink this exact nonce first. Only the winner can remove the
      // directory, even if another process has already acquired a new lock.
      fs.unlinkSync(marker)
      fs.rmdirSync(dir)
      try { fs.unlinkSync(file + '.' + match[2] + '.tmp') } catch { /* already published or absent */ }
      return true
    } catch {
      return false
    }
  }

  function ready() {
    let blocked
    try {
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
      blocked = !!stat && Date.now() - stat.mtimeMs >= STUCK_MS && !recover()
    } catch {
      blocked = true
    }
    if (blocked && !warned) onBlocked?.()
    warned = blocked
    return !blocked
  }

  function acquire() {
    const nonce = randomUUID()
    const marker = path.join(dir, process.pid + '-' + nonce)
    try {
      fs.mkdirSync(dir, { mode: 0o700 })
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      if (!recover()) {
        ready()
        throw err
      }
      fs.mkdirSync(dir, { mode: 0o700 })
    }
    function release() {
      fs.rmSync(marker, { force: true })
      fs.rmdirSync(dir)
    }
    try {
      fs.writeFileSync(marker, scope || 'unknown', { mode: 0o600, flag: 'wx' })
    } catch (err) {
      release()
      throw err
    }
    return { tmp: file + '.' + nonce + '.tmp', release }
  }

  return { acquire, ready }
}
