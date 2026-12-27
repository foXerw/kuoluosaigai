import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

// 预置公共房间：注册表文件缺行时在构造阶段补写（append-only 账本的种子）
export const PUBLIC_ROOM_IDS = ['setsubun', 'nebula', 'magenta', 'amber']

const CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
const ID_LEN = 6

// 6 字符 [a-z0-9] 房间 ID；rng 可注入以便测试。默认用 crypto.randomInt：
// 房间 ID 是事实上的访问凭证，不能用可预测的 Math.random。
export function genRoomId(rng = null) {
  let id = ''
  for (let i = 0; i < ID_LEN; i++) {
    id += rng
      ? CHARS[Math.floor(rng() * CHARS.length)]
      : CHARS[crypto.randomInt(0, CHARS.length)]
  }
  return id
}

// append-only 房间注册表：文件每行一个 ID，是全部历史房间的唯一落盘账本。
// 已知 ID 走内存。建房或查询未知 ID 时增量读取，建房只追加一行。
export function createRegistry(file, { seed = PUBLIC_ROOM_IDS } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const ids = new Set()
  let offset = 0
  let needsSeparator = false
  // Both slots may be alive during a rollout. On misses, consume only the
  // newly appended bytes. Never advance past a concurrent writer's record.
  function refresh(writing = false) {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat || stat.size < offset) {
      if (writing && offset) throw new Error('Room ledger missing or truncated')
      return
    }
    if (offset === stat.size) return
    const fd = fs.openSync(file, 'r')
    try {
      const tail = Buffer.alloc(stat.size - offset)
      let read = 0
      while (read < tail.length) {
        const bytes = fs.readSync(fd, tail, read, tail.length - read, offset + read)
        if (!bytes) throw new Error('Short read on room ledger')
        read += bytes
      }
      for (const line of tail.toString().split('\n')) {
        const id = line.trim()
        if (id) ids.add(id)
      }
      needsSeparator = tail.at(-1) !== 10
      offset += read
    } finally {
      fs.closeSync(fd)
    }
  }

  function append(id) {
    fs.appendFileSync(file, (needsSeparator ? '\n' : '') + id + '\n')
    ids.add(id)
    needsSeparator = false
    // Keep offset at the end of the last read. The next refresh will
    // include our line as well as writes from the other slot.
  }
  refresh()
  for (const id of seed) if (!ids.has(id)) append(id)
  refresh()

  return {
    has(id) {
      if (!ids.has(id)) refresh()
      return ids.has(id)
    },
    known(batch) {
      if (batch.some(id => !ids.has(id))) refresh()
      return batch.filter(id => ids.has(id))
    },
    add(id) {
      refresh(true)
      if (ids.has(id)) return false
      append(id)
      return true
    },
  }
}
