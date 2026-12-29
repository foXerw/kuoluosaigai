import http from 'node:http'
import { createReceipts } from './receipts.js'
import { assetsReady, serveStatic } from './static.js'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { createRegistry, genRoomId } from './rooms.js'
import { createDeviceStore } from './devices.js'
import { createRelay } from './relay.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const NICK_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // 剔除 O/I/0/1
const MAX_LEN = 280
const RATE_LIMIT = 10
const RATE_WINDOW = 60_000
const HISTORY_WINDOW = 2000 // 客户端合并窗口，同时也是未响应转发的占用上限
const HEARTBEAT_MS = 30_000 // 保活 ping 间隔；低于多数 NAT/代理的空闲超时

function genNick() {
  let s = 'ANON-'
  for (let i = 0; i < 4; i++) {
    s += NICK_CHARS[crypto.randomInt(0, NICK_CHARS.length)]
  }
  return s
}

const NICK_RE = /^ANON-[A-HJ-NP-Z2-9]{4}$/ // 与 NICK_CHARS 字符集一致（剔除 O/I/0/1）

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'

// 消息 id 的进程级随机前缀（4 位 [a-z0-9]）：防服务器重启后新旧消息 id 相撞
function genBootToken() {
  let s = ''
  for (let i = 0; i < 4; i++) {
    s += ID_CHARS[crypto.randomInt(0, ID_CHARS.length)]
  }
  return s
}
function isValidNick(n) {
  return typeof n === 'string' && NICK_RE.test(n)
}

function now() {
  return Date.now()
}

// 不可信字段只接受字符串：`String({toString: 123})` 会抛 TypeError，
// 未认证帧 × 一个恶意对象就能打崩整个进程。非字符串一律当空值/非法值。
function asStr(v, max = Infinity) {
  if (typeof v !== 'string') return ''
  return Number.isFinite(max) ? v.slice(0, max) : v
}

/** P3：设备路径与参与者路径在同一端口上分流；不新增端口/证书。 */
function isDevicePath(req) {
  try {
    return new URL(req.url, 'http://localhost').pathname === '/device'
  } catch (e) {
    return false
  }
}

/**
 * 配对限速键（Q8）：CF Tunnel 后面源站看到的 remoteAddress 永远是 cloudflared，
 * 故优先 CF-Connecting-IP。**前提是源站端口不对公网开放**（见部署文档）；否则该头可伪造。
 */
function clientIp(req) {
  const raw = req.headers['cf-connecting-ip']
  const v = Array.isArray(raw) ? raw[0] : raw
  if (typeof v === 'string' && v) return v.slice(0, 64)
  const addr = req.socket && req.socket.remoteAddress
  return typeof addr === 'string' && addr ? addr.slice(0, 64) : 'unknown'
}

function noop() {}

// 心跳扫描纯函数：isAlive=false 的连接判为死链终止；其余置 false 并 ping（客户端自动回 pong 重置 isAlive）
export function sweepClients(clients) {
  for (const ws of clients) {
    if (ws.isAlive === false) {
      ws.terminate()
      continue
    }
    ws.isAlive = false
    ws.ping(noop)
  }
}

export function createServer(opts = {}) {
  const {
    // 默认路径按 __dirname 解析（不随进程 cwd 漂移），KUO_ROOMS_FILE 可覆盖
    roomsFile = process.env.KUO_ROOMS_FILE ?? path.resolve(__dirname, 'data', 'rooms.log'),
    // P3：设备身份/配对会话的第二处落盘；KUO_DEVICES_FILE 可覆盖（测试必用临时文件）
    devicesFile = process.env.KUO_DEVICES_FILE ?? path.resolve(__dirname, 'data', 'devices.json'),
    relayOpts = {}, // 测试接缝：限速/上限可调
    roomCap = 100,
    historyRespMax = 200,
    historyReplyCap = 3, // history-req 最多投给几个同房成员（P2P 合并只需 ≥2 佐证）
    historyResLimit = 30, // 每连接 60s 内最多中继 30 份 history-res（防同房灌帧）
    joinFailLimit = 10,
    createLimit = 5,
    globalCreateLimit = 30, // 服务端级：所有连接合计 30 次/60s（防分布式刷注册表）
    countsBatchMax = 50,
    switchLimit = 20, // 切房成功节流：每连接 60s 窗内「换房成功的 join」封顶（首次落地计入；幂等重进与失败帧不计）
  } = opts

  let ready = false
  const httpServer = http.createServer(async (req, res) => {
    if (req.url.split('?')[0] !== '/readyz') return serveStatic(req, res)
    const available = await assetsReady() && ready && httpServer.listening && deviceStore.ready()
    res.writeHead(available ? 204 : 503, { 'cache-control': 'no-store' })
    res.end()
  })
  // maxPayload=256KiB（R8）：入站帧字节帽必须容下协议自身合法最坏帧——
  // historyRespMax 200 × MAX_LEN 280 的 CJK history-res 上线 ≈184KB（UTF-8）再含信封；
  // 同时把 ws 默认 100MiB 的杀伤面（单条超大帧强制 ~100MiB 接收缓冲 + JSON.parse）收紧 400 倍。
  // 浏览器和内置机器人通过 historyReply 额外按 UTF-8 字节限制实际响应帧。
  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: 256 * 1024,
    verifyClient: (_info, accept) => accept(ready, 503, 'Server draining'),
  })
  const registry = createRegistry(roomsFile)
  // P3 设备通道：/device 路径专用；与参与者协议完全隔离（不占房、不计在线、不进历史）。
  const deviceStore = createDeviceStore({
    file: devicesFile,
    onBlocked: () => console.error('设备表写锁持续占用或不可读。请核对 KUO_DEVICES_FILE.lock 的持有者，停写前不要删除锁。'),
    onUnavailable: () => console.error('设备表不可用，已暂停写入。请检查 KUO_DEVICES_FILE 的权限，或从备份恢复有效的 v1 文件。'),
  })
  const relay = createRelay({
    store: deviceStore,
    send: (ws, frame) => {
      try {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame))
      } catch (e) {
        /* 单连接发送失败不拖垮中继 */
      }
    },
    ...relayOpts,
  })
  const clients = new Map() // ws -> { connId, nick, roomId, times, joinFails, creates, switches }
  const rooms = new Map() // roomId -> Set<ws>
  const byConnId = new Map() // selfId(connId) -> ws：history-res 点对点路由用，入房登记、断连删除
  // Only request digests and expiry times are retained. An acknowledgement lost during a
  // reconnect can be retried without broadcasting the same text a second time.
  const receipts = createReceipts(roomsFile + '.receipts', now)
  const globalCreates = [] // 服务端级建房滑窗（跨连接）
  let connSeq = 0
  let msgSeq = 0
  const bootToken = genBootToken()

  function send(ws, frame) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame))
  }

  function sendToRoom(roomId, frame, except = null) {
    const members = rooms.get(roomId)
    if (!members) return
    const data = JSON.stringify(frame)
    for (const ws of members) {
      if (ws === except || ws.readyState !== ws.OPEN) continue
      ws.send(data)
    }
  }

  // Count broadcasts, never their contents. A peer who saw the last 200
  // messages has as much live history to offer as an older member.
  const broadcasts = new WeakMap()
  // Resolve references within the live room. No message text is retained.
  const speakers = new WeakMap()
  function requestHistory(roomId, from, except) {
    const members = rooms.get(roomId)
    if (!members) return
    const max = historyReplyCap === 0 || !Number.isFinite(historyReplyCap)
      ? members.size
      : Math.max(1, Math.floor(historyReplyCap))
    const t = now()
    const total = broadcasts.get(members) || 0
    const oldest = total - historyRespMax
    const peers = []
    for (const ws of members) {
      if (ws === except || ws.readyState !== ws.OPEN) continue
      const peer = clients.get(ws)
      if (!peer) continue
      const pending = peer.historyPending
      for (const [id, until] of pending) {
        if (until > t) break // insertion order is deadline order
        pending.delete(id)
      }
      const recent = peer.historyRes
      while (recent.length && recent[0] <= t - RATE_WINDOW) recent.shift()
      const load = recent.length + pending.size
      if (load >= historyResLimit) continue
      peers.push({ ws, peer, load, since: Math.max(oldest, peer.joinedAfter) })
    }
    // Two overlapping witnesses let the client retain more corroborated
    // history. Distribute the remaining slots across peers with live messages.
    const byLoad = (a, b) => a.load - b.load || a.peer.historyAsked - b.peer.historyAsked
    const balanced = (a, b) => (a.since === total) - (b.since === total) || byLoad(a, b)
    peers.sort((a, b) => a.since - b.since || balanced(a, b))
    const selected = peers.splice(0, Math.min(2, max))
    if (selected.length < max) {
      // Preserve the next overlapping pair for a later request. A third
      // vote with a shorter live window can corroborate recent messages
      // without spending the only two remaining long histories.
      const reserve = peers.length >= 3 && peers[1].since < peers[2].since
        ? new Set(peers.slice(0, 2)) : null
      const spare = (a, b) => (a.since === total) - (b.since === total) ||
        (reserve && (reserve.has(a) - reserve.has(b))) || byLoad(a, b)
      selected.push(...peers.sort(spare).slice(0, max - selected.length))
    }
    const data = JSON.stringify({ type: 'history-req', roomId, from })
    for (const { ws, peer } of selected) {
      peer.historyPending.delete(from) // a requester may have left and rejoined
      peer.historyPending.set(from, t + HISTORY_WINDOW)
      peer.historyAsked++
      ws.send(data)
    }
  }

  function publish(ws,info,frame,text,requestId,key) {
    const id = bootToken + (++msgSeq).toString(36)
    const members = rooms.get(info.roomId)
    broadcasts.set(members, (broadcasts.get(members) || 0) + 1)
    if (!speakers.has(members)) speakers.set(members, new Map())
    const recent = speakers.get(members)
    const replyNick = recent.get(frame.replyTo)?.nick
    recent.set(id, {nick:info.nick,connId:info.connId})
    if (recent.size > 200) recent.delete(recent.keys().next().value)
    const message = {
      ...(replyNick ? { replyTo: { id: frame.replyTo, nick: replyNick } } : {}),
      type: 'message',
      id,
      ts: now(),
      roomId: info.roomId,
      nick: info.nick,
      // 自报徽章不设上限等于让全房转发任意长串；按码点截，避免劈开 emoji
      badge: Array.from(asStr(frame.badge)).slice(0, 32).join(''),
      text,
    }
    // Only send the private echo to clients that strip its correlation
    // ID before offering history to another member.
    const correlate = (info.bot || frame.privateEcho === true) && requestId
    sendToRoom(info.roomId, message, correlate ? ws : null)
    if (correlate) send(ws, { ...message, requestId })
    if (key) {
      receipts.add(key)
      send(ws, { type: 'sent', requestId })
    }
  }

  function rateLimited(info) {
    const t = now()
    info.times = info.times.filter((x) => t - x < RATE_WINDOW)
    if (info.times.length >= RATE_LIMIT) return true
    info.times.push(t)
    return false
  }

  // 反脚本滑窗判定：60s 内事件（unknown 失败 / 建房）达到 limit 次即饱和；剪枝就地回写
  function windowSaturated(events, limit) {
    const t = now()
    const kept = events.filter((x) => t - x < RATE_WINDOW)
    events.length = 0
    events.push(...kept)
    return kept.length >= limit
  }

  // Self-declared, per membership. Never infer that other connections are human.
  const botCounts = new Map()
  function population(roomId) {
    const bots = botCounts.get(roomId)
    return { online: rooms.get(roomId)?.size || 0, ...(bots ? { bots } : {}) }
  }

  // 离开当前房（若有）：房内其余成员收 leave + presence
  function removeFromRoom(ws, info) {
    const roomId = info.roomId
    if (!roomId) return
    info.roomId = null
    const members = rooms.get(roomId)
    if (!members) return
    members.delete(ws)
    if (info.bot) {
      const left = botCounts.get(roomId) - 1
      if (left) botCounts.set(roomId, left)
      else botCounts.delete(roomId)
      info.bot = false
    }
    if (members.size === 0) {
      rooms.delete(roomId)
      return
    }
    sendToRoom(roomId, { type: 'leave', roomId, nick: info.nick, ts: now() }, ws)
    sendToRoom(roomId, { type: 'presence', roomId, ...population(roomId) }, ws)
  }

  // join 是原子的「离开旧房 + 进入新房」（同 ID 重复 join 视为幂等，只回 joined 回执）
  function joinRoom(ws, info, roomId, bot = false) {
    if (info.roomId === roomId) {
      send(ws, {
        type: 'joined',
        roomId,
        ...population(roomId),
        selfId: info.connId,
      })
      return
    }
    if (!registry.has(roomId)) {
      info.joinFails.push(now()) // 计入滑窗；full 不走此分支、不计入
      send(ws, { type: 'join-error', roomId, reason: 'unknown' })
      return
    }
    let members = rooms.get(roomId)
    if (!members) {
      members = new Set()
      rooms.set(roomId, members)
    }
    if (members.size >= roomCap) {
      send(ws, { type: 'join-error', roomId, reason: 'full' })
      return
    }
    removeFromRoom(ws, info)
    info.roomId = roomId
    members.add(ws)
    info.joinedAfter = broadcasts.get(members) || 0
    info.historyAsked = 0
    info.historyPending = new Map()
    info.historyUntil = 0
    info.typing = null
    info.queued = new Set()
    info.pendingVote=null
    info.bot = bot
    if (bot) botCounts.set(roomId, (botCounts.get(roomId) || 0) + 1)
    info.switches.push(now()) // 成功入房计入切房窗（unknown/full/幂等重进路径都不走到这里）
    byConnId.set(info.connId, ws) // 入房登记，供 history-res 按 selfId 点对点路由
    sendToRoom(roomId, { type: 'join', roomId, nick: info.nick, ts: now() }, ws)
    sendToRoom(roomId, { type: 'presence', roomId, ...population(roomId) }, ws)
    send(ws, { type: 'joined', roomId, ...population(roomId), selfId: info.connId, ...(bot ? {batch:true} : {}) })
  }

  function createRoom(ws, info) {
    info.creates.push(now()) // 滑窗内建房计数（判定在 message 处理器的闸门）
    let roomId
    try {
      do { roomId = genRoomId() } while (!registry.add(roomId))
    } catch {
      // 注册表落盘失败（ENOSPC/EACCES/ENOENT…）：回错误帧、不入幻影房、进程照常服务
      send(ws, { type: 'error', msg: 'registry write failed' })
      return
    }
    send(ws, { type: 'created', roomId })
    joinRoom(ws, info, roomId)
  }

  wss.on('connection', (ws, req) => {
    ws.isAlive = true
    ws.on('pong', () => {
      ws.isAlive = true
    })

    // —— P3 设备通道：/device 不参与参与者协议（不发 assign、不进 clients/rooms） ——
    if (isDevicePath(req)) {
      const ip = clientIp(req)
      ws.on('message', (raw) => {
        let frame
        try {
          frame = JSON.parse(raw.toString())
        } catch (e) {
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: 'error', msg: 'bad frame' }))
          return
        }
        try {
          relay.handle(ws, frame, { ip })
        } catch (e) {
          // 设备帧同样宁可单帧失败，不许打崩进程
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: 'error', msg: 'bad frame' }))
        }
      })
      ws.on('close', () => relay.onClose(ws))
      ws.on('error', () => {
        /* close 负责清理 */
      })
      return
    }

    const requested = new URL(req.url, 'http://localhost').searchParams.get('nick')
    const nick = isValidNick(requested) ? requested : genNick()
    const info = {
      connId: ++connSeq,
      nick,
      roomId: null,
      times: [],
      joinFails: [],
      creates: [],
      historyRes: [], // history-res 中继滑窗（防同房灌帧）
      switches: [], // 切房成功时刻的滑窗（push 见 joinRoom 成功路径）
    }
    clients.set(ws, info)

    send(ws, { type: 'assign', nick })

    ws.on('message', (raw) => {
      let frame
      try {
        frame = JSON.parse(raw.toString())
      } catch {
        send(ws, { type: 'error', msg: 'bad frame' })
        return
      }
      // 任何一帧的畸形字段都不许逸出成进程级异常：单帧失败只回 error。
      try {
      switch (frame.type) {
        case 'join': {
          // 反探测闸门：unknown 失败饱和后，后续 join（哪怕合法 ID）一律 rate、不再查注册表
          if (windowSaturated(info.joinFails, joinFailLimit)) {
            send(ws, { type: 'rate', ts: now() })
            break
          }
          const roomId = asStr(frame.roomId)
          // 切房成功闸门：切房窗饱和后，换房型 join 一律 rate、不执行任何房间变更；
          // 幂等重进当前房不消耗预算（否则饱和后连 joined 回执都拿不到，重连语义被打破）
          if (roomId !== info.roomId && windowSaturated(info.switches, switchLimit)) {
            send(ws, { type: 'rate', ts: now() })
            break
          }
          joinRoom(ws, info, roomId, frame.bot === true)
          break
        }
        case 'create':
          if (windowSaturated(info.creates, createLimit)) {
            send(ws, { type: 'rate', ts: now() })
            break
          }
          // 全局闸：单连接各自 5 次挡不住分布式脚本，注册表是唯一落盘面。
          if (windowSaturated(globalCreates, globalCreateLimit)) {
            send(ws, { type: 'rate', ts: now() })
            break
          }
          globalCreates.push(now())
          createRoom(ws, info)
          break
        case 'stop-reply': {
          const sender=speakers.get(rooms.get(info.roomId))?.get(frame.id)
          const bot=byConnId.get(frame.bot)
          const target=clients.get(bot)
          if (!info.bot && info.roomId && frame.roomId===info.roomId && sender?.connId===info.connId &&
              target?.bot && target.roomId===info.roomId && (target.typing===frame.id || target.queued?.has(frame.id))) {
            send(bot,{type:'stop-reply',roomId:info.roomId,id:frame.id})
          }
          break
        }
        case 'opinion-result': {
          const recipient=byConnId.get(frame.to)
          const author=clients.get(recipient)
          if (!info.bot || !info.roomId || frame.roomId!==info.roomId || author?.roomId!==info.roomId ||
            author.pendingVote?.bot!==info.connId || author.pendingVote.id!==frame.id) break
          const {rating}=author.pendingVote
          author.pendingVote=null
          send(recipient,{type:'opinion-sent',roomId:info.roomId,id:frame.id,
            rating:frame.accepted===true ? rating : 'expired', acknowledged:true})
          break
        }
        case 'responding':
        case 'opinion': {
          // Resolve both ends from the live room, never trust a caller supplied nick.
          if (!info.roomId || frame.roomId !== info.roomId || typeof frame.id !== 'string') break
          const original = speakers.get(rooms.get(info.roomId))?.get(frame.id)
          const recipient = byConnId.get(original?.connId)
          const target = clients.get(recipient)
          if (!target || target.roomId !== info.roomId || recipient === ws) break
          if (frame.type === 'responding') {
            if (!info.bot || target.bot || typeof frame.active !== 'boolean') break
            if (frame.phase==='queued' && frame.active) {
              if (info.queued.size>=4 || info.queued.has(frame.id)) break
              info.queued.add(frame.id)
            } else if (frame.active) {
              if (frame.phase==='draft') {
                if(info.typing!==frame.id || now()-(info.lastPreview??-Infinity)<250) break
                info.lastPreview=now()
              } else if(frame.phase==='waiting') {
                if(info.typing!==frame.id || now()-(info.lastWaiting??-Infinity)<500) break
                info.lastWaiting=now()
              } else if(!info.queued.delete(frame.id) && now()-(info.lastTyping??-Infinity)<500) break
              if(info.typing!==frame.id) info.lastPreview=undefined
              info.lastTyping = now()
              info.typing = frame.id
            } else {
              if (info.typing === frame.id) info.typing = null
              else if(!info.queued.delete(frame.id)) break
            }
            const phase=['draft','queued','failed','limit','waiting','partial','rejected','unconfirmed','cancelled','too-long'].includes(frame.phase) ? frame.phase : undefined
            send(recipient, { type:'responding', roomId:info.roomId, id:frame.id, nick:info.nick,
              bot:info.connId, active:frame.active,phase,
              ...(phase==='draft' && frame.active ? {preview:Array.from(asStr(frame.preview,560)).slice(0,280).join('')} : {}) })
          } else if (!info.bot && target.bot && ['good','bad','clear'].includes(frame.rating) &&
                     now() - (info.lastOpinion ?? -Infinity) >= 400) {
            info.lastOpinion = now()
            info.pendingVote={id:frame.id,bot:target.connId,rating:frame.rating}
            send(recipient,{ type:'opinion',roomId:info.roomId,id:frame.id,from:info.connId,rating:frame.rating })
            send(ws,{type:'opinion-sent',roomId:info.roomId,id:frame.id,rating:frame.rating})
          }
          break
        }
        case 'message-batch': {
          // Validate the entire group against the same connection window. No
          // asynchronous work occurs between admission and the final broadcast.
          if (!ready || !info.bot || !info.roomId || frame.roomId!==info.roomId ||
            !Array.isArray(frame.parts) || frame.parts.length<2 || frame.parts.length>4) break
          const keys = new Set()
          for (const part of frame.parts) {
            if (typeof part?.text!=='string' || !part.text.trim() || part.text.length>MAX_LEN*2 ||
                Array.from(part.text).length>MAX_LEN || typeof part.requestId!=='string' ||
                !/^[a-z0-9-]{1,64}$/i.test(part.requestId)) break
            const key=info.roomId+'/'+part.requestId
            if (receipts.has(key,false)) break
            keys.add(key)
          }
          if (keys.size!==frame.parts.length) break
          const at=now()
          info.times=info.times.filter(t=>at-t<RATE_WINDOW)
          if (info.times.length+keys.size>RATE_LIMIT) {
            send(ws,{type:'rate',ts:at,requestId:frame.parts[0].requestId})
            break
          }
          for(const {text,requestId} of frame.parts) {
            info.times.push(at)
            publish(ws,info,frame,text,requestId,info.roomId+'/'+requestId)
          }
          break
        }
        case 'message': {
          if (!ready) break // the drain snapshot has already been sealed
          const requestId = typeof frame.requestId === 'string' && /^[a-z0-9-]{1,64}$/i.test(frame.requestId)
            ? frame.requestId : null
          const receipt = requestId ? { requestId } : {}
          if (!info.roomId || (requestId && frame.roomId !== info.roomId)) {
            send(ws, { type: 'error', msg: 'not in room', ...receipt })
            break
          }
          const key = requestId && info.roomId + '/' + requestId
          if (key && receipts.has(key, frame.retry === true)) {
            send(ws, { type: 'sent', requestId })
            break
          }
          const text = asStr(frame.text)
          if (text.length > MAX_LEN * 2 || Array.from(text).length > MAX_LEN) {
            send(ws, { type: 'error', msg: 'too long', ...receipt })
            break
          }
          if (rateLimited(info)) {
            send(ws, { type: 'rate', ts: now(), ...receipt })
            break
          }
          publish(ws,info,frame,text,requestId,key)
          break
        }
        case 'history-req': {
          // 只中继给同房其他人（except=ws 让请求者天然不收）；未入房无中继对象，静默丢弃
          if (!info.roomId || info.historyUntil > now()) break
          info.historyUntil = now() + HISTORY_WINDOW
          requestHistory(info.roomId, info.connId, ws)
          break
        }
        case 'history-res': {
          // 防跨房污染：发送者当前房 === 帧 roomId === 目标当前房，任一不符整帧丢弃
          const roomId = asStr(frame.roomId)
          const target = byConnId.get(frame.to)
          const tinfo = target ? clients.get(target) : null
          if (!tinfo || info.roomId !== roomId || tinfo.roomId !== roomId) break
          info.historyPending.delete(frame.to)
          if (windowSaturated(info.historyRes, historyResLimit)) break
          const messages = Array.isArray(frame.messages)
            ? frame.messages.slice(-historyRespMax)
            : []
          info.historyRes.push(now())
          send(target, { type: 'history-res', roomId, from: info.connId, messages })
          break
        }
        case 'counts': {
          // 超批量静默截断；注册表内 ID 给在线数（可 0），未知 ID 键缺席
          const ids = Array.isArray(frame.roomIds)
            ? frame.roomIds.filter((id) => typeof id === 'string').slice(0, countsBatchMax)
            : []
          const counts = {}
          const bots = {}
          for (const id of registry.known(ids)) {
            const members = rooms.get(id)
            counts[id] = members ? members.size : 0
            if (botCounts.has(id)) bots[id] = botCounts.get(id)
          }
          send(ws, {
            type: 'counts', counts,
            ...(roomCap !== 100 ? { roomCap } : {}),
            ...(Object.keys(bots).length ? { bots } : {}),
          })
          break
        }
        default:
          // 未知帧：静默忽略（与 v1 一致）
          break
      }
      } catch (e) {
        send(ws, { type: 'error', msg: 'bad frame' })
      }
    })

    ws.on('close', () => {
      if (!clients.delete(ws)) return
      byConnId.delete(info.connId)
      removeFromRoom(ws, info)
    })

    ws.on('error', () => {
      // swallow; the 'close' handler cleans up the maps and broadcasts leave/presence
    })
  })

  wss.on('close', () => { ready = false })
  wss.on('error', () => {
    ready = false
  })

  // 保活心跳：每 HEARTBEAT_MS 扫描，无 pong 回应的死链被 terminate（触发 close → 清理 clients/rooms）
  const heartbeat = setInterval(() => {
    sweepClients(wss.clients)
    receipts.sweep()
  }, HEARTBEAT_MS)

  // The gateway has switched to the ready slot before retiring this process.
  // Drain both chat and device sockets through their normal close handlers.
  let closing
  function shutdown(drain) {
    if (closing) return closing
    ready = false
    clearInterval(heartbeat)
    if (drain) receipts.publish()
    closing = new Promise(resolve => {
      const sockets = [...wss.clients]
      const batches = drain ? Math.min(8, sockets.length) : 1
      for (let batch = 0; batch < batches; batch++) {
        const retire = () => {
          for (let i = batch; i < sockets.length; i += batches) {
            const ws = sockets[i]
            if (drain) ws.close(1012, 'service restart')
            else ws.close()
          }
        }
        if (batch === 0) retire()
        else setTimeout(retire, batch * 80)
      }
      // A suspended tab must not keep a retired worker alive indefinitely.
      const deadline = setTimeout(() => {
        for (const ws of wss.clients) ws.terminate()
        httpServer.closeAllConnections()
      }, 1200)
      function finish() {
        wss.close(() => {
          httpServer.close(() => {
            clearTimeout(deadline)
            resolve()
          })
        })
      }
      if (drain && sockets.length) setTimeout(finish, batches * 80)
      else finish()
    })
    return closing
  }

  return {
    start(port = 0, host) {
      return new Promise((resolve) => {
        httpServer.listen(port, host, () => {
          ready = true
          resolve(httpServer.address().port)
        })
      })
    },
    drain: () => shutdown(true),
    close: () => shutdown(false),
  }
}
