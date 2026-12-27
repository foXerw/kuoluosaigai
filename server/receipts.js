import { createHash } from 'node:crypto'
import fs from 'node:fs'

const TTL = 120000
const MAX = 4096
const digest = key => createHash('sha256').update(key).digest('hex')

// A shared rooms volume is sufficient for graceful blue/green retirement.
// Normal messages use memory only. The retiring slot publishes a bounded
// snapshot of opaque hashes, never the room, request ID, author or message.
export function createReceipts(file, now = Date.now) {
  const entries = new Map()
  let loaded
  function remember(hash, expiry) {
    entries.delete(hash)
    if (entries.size >= MAX) entries.delete(entries.keys().next().value)
    entries.set(hash, expiry)
  }
  function refresh() {
    try {
      const stat = fs.statSync(file, { throwIfNoEntry: false })
      if (!stat) return
      const version = stat.ino + '/' + stat.mtimeMs
      if (loaded === version || stat.size > MAX * 96) return
      const rows = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!Array.isArray(rows) || rows.length > MAX) return
      const time = now()
      for (const row of rows) {
        if (!Array.isArray(row)) continue
        const [hash, expiry] = row
        if (typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) &&
            Number.isSafeInteger(expiry) && expiry > time && expiry <= time + TTL &&
            !entries.has(hash)) remember(hash, expiry)
      }
      loaded = version
    } catch { /* A bad handoff must not prevent normal chat. */ }
  }
  return {
    has(key, retry) {
      const hash = digest(key)
      if (retry && !entries.has(hash)) refresh()
      return entries.get(hash) > now()
    },
    add(key) { remember(digest(key), now() + TTL) },
    publish() {
      refresh()
      const rows = [...entries].filter(([, expiry]) => expiry > now())
      if (!rows.length) return
      const tmp = file + '.' + process.pid + '.tmp'
      try {
        fs.writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600 })
        fs.renameSync(tmp, file)
      } catch {
        try { fs.rmSync(tmp, { force: true }) } catch { /* best effort */ }
        console.warn('切流回执未保存，未确认消息重试前请核对聊天记录。')
      }
    },
    sweep() {
      try {
        const stat = fs.statSync(file, { throwIfNoEntry: false })
        if (stat && stat.mtimeMs + TTL < now()) fs.unlinkSync(file)
      } catch { /* Another slot may already have removed it. */ }
    },
  }
}
