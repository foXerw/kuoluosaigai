// P3a：设备令牌与 server/data/devices.json 持久化。
//
// 设计钉死（spec §11 / §16.5 Q4、Q8、Q12）：
// - 令牌 = 64 位小写 hex（32 字节随机）；deviceId = sha256(token) 前 16 hex（R30）。
// - 磁盘**只存 sha256(token)**，不存明文；明文只在 daemon 首次 dev-auth 的内存连接里
//   短暂存在，用于 pair-ok 返回给浏览器（§11.6 已披露中继可见控制面）。
// - 这是聊天服务器的**第二处落盘**（第一处是 rooms.log）：设备身份 + 已配对会话。
//   坏文件暂停接受认证和写入，恢复有效版本后自动重新加载。
// - 同步读写 + tmp/rename，与 rooms 注册表同款；写失败向上抛，由 relay 记错误帧，不崩服务。
// - 未知 token / 未知 session 一律由上层回同一错误——本模块只做形状校验。

import fs from 'node:fs'
import { createDeviceLock } from './device-lock.js'
import path from 'node:path'
import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

export const DEVICES_VERSION = 1
export const TOKEN_RE = /^[a-f0-9]{64}$/
const PAIR_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // 剔除 I/O/0/1
const MAX_NAME = 64
const MAX_LABEL = 32
const MAX_SESSION_ID = 64

export function isValidToken(v) {
  return typeof v === 'string' && TOKEN_RE.test(v)
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex')
}

export function deriveDeviceId(token) {
  return hashToken(token).slice(0, 16)
}

export function genSessionId() {
  return crypto.randomBytes(8).toString('hex') // 16 hex
}

/** 浏览器 session 凭证（64 hex）：与 daemon 设备令牌分域，浏览器永远拿不到 daemon token。 */
export function genSessionToken() {
  return crypto.randomBytes(32).toString('hex')
}

export function genPairCode() {
  let s = ''
  for (let i = 0; i < 6; i++) s += PAIR_CHARS[crypto.randomInt(0, PAIR_CHARS.length)]
  return s
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function cleanName(v) {
  return typeof v === 'string' ? v.slice(0, MAX_NAME) : ''
}

function cleanCreatedAt(v) {
  return Number.isFinite(v) ? v : 0
}

function cleanSessions(v) {
  const out = {}
  if (!isObject(v)) return out
  for (const [id, s] of Object.entries(v)) {
    if (typeof id !== 'string' || !id || id.length > MAX_SESSION_ID) continue
    if (!isObject(s)) continue
    const createdAt = Number(s.createdAt)
    if (!Number.isFinite(createdAt)) continue
    // P3 安全修：session 必须有独立的 tokenHash；没有凭证的旧形状一律丢弃（fail-closed）。
    if (typeof s.tokenHash !== 'string' || !TOKEN_RE.test(s.tokenHash)) continue
    out[id] = { label: cleanName(s.label).slice(0, MAX_LABEL), createdAt, tokenHash: s.tokenHash }
  }
  return out
}

function cleanRevoked(v) {
  if (!Array.isArray(v)) return []
  const seen = new Set()
  const out = []
  for (const h of v) {
    if (typeof h !== 'string' || !TOKEN_RE.test(h) || seen.has(h)) continue
    seen.add(h)
    out.push(h)
  }
  return out.slice(-50)
}

/** 严格净化（写路径）：tokenHash 非法是编程错误 → TypeError。 */
function sanitizeDevice(deviceId, d) {
  if (!isObject(d) || typeof d.tokenHash !== 'string' || !TOKEN_RE.test(d.tokenHash)) {
    throw new TypeError('devices: invalid tokenHash')
  }
  return {
    deviceId,
    tokenHash: d.tokenHash,
    name: cleanName(d.name),
    createdAt: cleanCreatedAt(d.createdAt),
    sessions: cleanSessions(d.sessions),
  }
}

function emptyDoc() {
  return { version: DEVICES_VERSION, devices: {}, revokedTokens: [] }
}

// A damaged document must never be republished as a cleaned subset. Older
// v1 files may predate revokedTokens, but malformed records require recovery.
function parseDoc(text) {
  const raw = JSON.parse(text)
  if (!isObject(raw) || raw.version !== DEVICES_VERSION || !isObject(raw.devices)) {
    throw new Error('devices: invalid document')
  }
  const doc = emptyDoc()
  if (raw.revokedTokens !== undefined) {
    doc.revokedTokens = cleanRevoked(raw.revokedTokens)
    if (!isDeepStrictEqual(doc.revokedTokens, raw.revokedTokens)) throw new Error('devices: invalid revocations')
  }
  for (const [id, d] of Object.entries(raw.devices)) {
    const clean = sanitizeDevice(id, d)
    if (!id || !isDeepStrictEqual(clean, d)) throw new Error('devices: invalid record')
    doc.devices[id] = clean
  }
  return doc
}

function cloneDevice(d) {
  if (!isObject(d)) return null
  const sessions = {}
  for (const [id, s] of Object.entries(d.sessions)) sessions[id] = { ...s }
  return { ...d, sessions }
}

/**
 * 设备表存储。
 * @param {{ file: string }} options
 * @returns {{ path: string, list: Function, get: Function, findByToken: Function,
 *   upsert: Function, remove: Function }}
 */
export function createDeviceStore({
  file,
  onUnavailable,
  onBlocked,
  writeFileImpl = (tmp, text) => fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' }), // 测试注入：模拟写失败
}) {
  let seenFile = false
  let doc
  let signature = null
  const lock = createDeviceLock(file, onBlocked)

  // State updates from a daemon are frequent. A stat is enough for unchanged
  // snapshots. Every mutation still reads and validates the file under lock.
  function readSnapshot(force) {
    try {
      const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false })
      if (!stat) {
        signature = null
        doc = seenFile ? null : emptyDoc()
        return doc
      }
      seenFile = true
      const key = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
      if (!force && key === signature) return doc
      doc = parseDoc(fs.readFileSync(file, 'utf8'))
      signature = key
    } catch {
      seenFile = true
      signature = null
      doc = null
    }
    return doc
  }

  function refresh(force = false) {
    const previous = doc
    const result = readSnapshot(force)
    if (!result && previous !== null) onUnavailable?.()
    return result
  }
  refresh()

  // Cooperating processes share one short critical section. Never spin in the
  // event loop or steal a lock based on age. Reject stale same-device updates
  // while preserving unrelated changes, including revocations in the other slot.
  function mutate(id, expected, edit) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const writer = lock.acquire()
    try {
      const current = refresh(true)
      if (!current) throw new Error('devices: unreadable file, restore before writing')
      if (!isDeepStrictEqual(current.devices[id] ?? null, expected ?? null)) {
        throw new Error('devices: concurrent change, reload before retry')
      }
      const next = { ...current, devices: { ...current.devices } }
      edit(next)
      persist(next, writer.tmp)
    } finally {
      writer.release()
    }
  }

  function put(next, device) {
    if (next.revokedTokens.includes(device.tokenHash)) throw new Error('devices: revoked token')
    next.devices[device.deviceId] = device
  }

  // Publish a new snapshot before exposing it to live sessions. Every
  // mutation, including pairing and removing a session, follows this rule.
  function persist(next, tmp) {
    let moved = false
    try {
      writeFileImpl(tmp, JSON.stringify(next, null, 2) + '\n')
      fs.renameSync(tmp, file)
      signature = null
      seenFile = true
      doc = next
      moved = true
    } finally {
      if (!moved) {
        try {
          if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
        } catch (e) {
          /* 尽力清理，不掩盖原始异常 */
        }
      }
    }
  }

  return {
    path: file,
    ready() {
      return !!refresh() && lock.ready()
    },
    readable() {
      return !!refresh()
    },
    list() {
      return Object.values(refresh()?.devices ?? {}).map(cloneDevice)
    },
    get(deviceId) {
      return cloneDevice(refresh()?.devices[deviceId])
    },
    findByToken(token) {
      if (!isValidToken(token)) return null
      const h = hashToken(token)
      for (const d of Object.values(refresh()?.devices ?? {})) {
        if (d.tokenHash === h) return cloneDevice(d)
      }
      return null
    },
    isRevoked(hash) {
      return typeof hash === 'string' && (refresh()?.revokedTokens.includes(hash) ?? true)
    },
    hasSessionToken(hash) {
      if (typeof hash !== 'string') return false
      for (const d of Object.values(refresh()?.devices ?? {})) {
        for (const s of Object.values(d.sessions)) if (s.tokenHash === hash) return true
      }
      return false
    },
    listRevoked() {
      return [...(refresh()?.revokedTokens ?? [])]
    },
    /**
     * 原子轮换：删旧设备、加新设备、追加旧令牌墓碑，**一次 persist**。
     * 写成功后才更新内存，调用方不会留下幽灵 newId/丢失 oldId。
     */
    rotate(oldId, newId, device, revokeHash = null, expected = doc?.devices[oldId]) {
      const replacement = sanitizeDevice(newId, device)
      mutate(oldId, expected, next => {
        if (!next.devices[oldId] || next.devices[newId]) throw new Error('devices: invalid rotation')
        delete next.devices[oldId]
        if (revokeHash) next.revokedTokens = cleanRevoked([...next.revokedTokens, revokeHash])
        put(next, replacement)
      })
      return cloneDevice(doc.devices[newId])
    },
    upsert(deviceId, device, expected = doc?.devices[deviceId]) {
      if (typeof deviceId !== 'string' || !deviceId) throw new TypeError('devices: invalid deviceId')
      const replacement = sanitizeDevice(deviceId, device)
      mutate(deviceId, expected, next => put(next, replacement))
      return cloneDevice(doc.devices[deviceId])
    },
    remove(deviceId) {
      const previous = doc?.devices[deviceId]
      if (!previous) return false
      mutate(deviceId, previous, next => { delete next.devices[deviceId] })
      return true
    },
  }
}
