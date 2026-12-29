import { ref, computed, onBeforeUnmount } from 'vue'
import { mergeHistory, collectHistoryResponse, historyReply } from 'kuoluosaigai-bot-core'
import { createRoomCache } from '../chat/roomCache'
import { loadRooms, addRoom, removeRoom as removeStoredRoom } from '../chat/roomList'

const BACKOFF = [1000, 2000, 5000]
const NICK_KEY = 'kuoluosaigai:nick'
const NICK_RE = /^ANON-[A-HJ-NP-Z2-9]{4}$/ // 与服务端 NICK_CHARS 一致（剔除 O/I/0/1）
const HISTORY_WINDOW_MS = 2000 // spec §7：history-res 收集窗口
const ROOM_ACK_MS = 10000
const COUNT_BATCH = 50
const NOTICE_MS = 5000 // joinNotice 自动清除
// 每房本会话系统行封顶（丢最旧）：对应服务端切房成功节流 switchLimit=20/60s——
// 高频 ping-pong 切房时两房的 join/leave/presence/rate 会持续灌入 sysByRoom，无界增长会冻死标签页
const SYS_PER_ROOM_MAX = 200

function readStoredNick() {
  try {
    const v = sessionStorage.getItem(NICK_KEY)
    return NICK_RE.test(v) ? v : null
  } catch {
    return null // 隐私模式/无 sessionStorage
  }
}

function storeNick(n) {
  try {
    sessionStorage.setItem(NICK_KEY, n)
  } catch {
    // 隐私模式：忽略
  }
}

export function useChat(url, { badge = '', onReceipt, onMessage } = {}) {
  const status = ref('closed')
  const nick = ref(null)
  const error = ref(null) // 最近一次连接失败的简短原因（如 close 1006），供 UI 与控制台提示
  // Keep the selected room (and its draft) through reconnects. A new socket
  // has no membership until it receives its own joined acknowledgement.
  const currentRoom = ref(null)
  const joined = ref(false)
  const roomError = ref('')
  const joining = ref(false)
  const canSend = computed(() => status.value === 'open' && joined.value && !joining.value)
  const responding = ref(null), opinions = ref({})
  let typingTimer
  function clearSignals() {
    clearTimeout(typingTimer)
    responding.value = null
    opinions.value = {}
  }
  function stopReply() {
    const reply=responding.value
    if(canSend.value && reply?.active) sendFrame({type:'stop-reply',roomId:currentRoom.value,id:reply.id,bot:reply.bot})
  }
  function vote(id, rating) {
    if (canSend.value) sendFrame({type:'opinion',roomId:currentRoom.value,id,rating})
  }
  function resetMembership() {
    clearSignals()
    joined.value = false
    finishRoomAction()
    roomError.value = ''
    online.value = 0
    botsHere.value = 0
    selfId.value = null
    closeHistoryWindow()
  }
  const selfId = ref(null)
  const online = ref(0) // 当前房在线数
  const rooms = ref(loadRooms())
  const counts = ref({})
  const botCounts = ref({})
  const botsHere = ref(0)
  const roomCap = ref(100)
  const expiries = new Map()
  function clearCounts() {
    for (const timer of expiries.values()) clearTimeout(timer)
    expiries.clear()
    counts.value = {}
    botCounts.value = {}
  }
  function updateCounts(frame) {
    if (Number.isSafeInteger(frame.roomCap) && frame.roomCap > 0) roomCap.value = frame.roomCap
    for (const [id, count] of Object.entries(frame.counts)) {
      if (!Number.isSafeInteger(count) || count < 0) continue
      counts.value[id] = count
      botCounts.value[id] = frame.bots?.[id] || 0
      clearTimeout(expiries.get(id))
      expiries.set(id, setTimeout(() => {
        delete counts.value[id]
        delete botCounts.value[id]
        expiries.delete(id)
      }, 30000))
    }
  }
  const joinNotice = ref('') // '' | 'NO SUCH ROOM' | 'ROOM FULL' | 'SLOW DOWN'
  // cache 与 sysByRoom 都是非响应式容器（Map/内部数组）：每次写入 +1，
  // 作为 messages computed 的重算信号（Map 变异本身不触发 Vue 依赖）
  const cacheRev = ref(0)

  const cache = createRoomCache() // 默认 20 房 × 500 条（spec §7），只存用户消息帧
  // 本会话瞬时系统帧（join/leave/消息限速 rate）按房分桶，不进缓存：
  // spec §5.2 历史 = 消息，系统行不属于 P2P 历史，随会话生灭
  const sysByRoom = createRoomCache({ maxPerRoom: SYS_PER_ROOM_MAX }) // 同样只留最近 20 房

  let ws = null
  let retries = 0
  let retryTimer = null
  let closedByUser = false
  let landingRoom = null // connect(landingRoomId) 记录；重连时仅在从未入过房时兜底
  let pendingRoomAction = null // 'join' | 'create'：区分 rate 帧语境（房动作节流 vs 消息限速）
  let histWindow = null // { roomId, responses, timer }
  const historyNotice = ref('')
  let noticeTimer = null
  let roomTimer = null

  function finishRoomAction() {
    clearTimeout(roomTimer)
    roomTimer = null
    joining.value = false
    pendingRoomAction = null
  }

  // A lost join acknowledgement leaves server membership uncertain. Retire
  // the socket before allowing sends and rejoin the last confirmed room.
  // Never repeat a create automatically or send a queued draft.
  function requestRoom(frame) {
    if (joining.value || !sendFrame(frame)) return false
    const socket = ws
    joining.value = true
    roomError.value = ''
    joinNotice.value = ''
    pendingRoomAction = frame.type
    watchSocket(socket, '入房确认超时，正在重新连接')
    return true
  }

  // Handshake and join have distinct deadlines. Retire the socket first
  // so even synchronous close events cannot schedule a second retry.
  function watchSocket(socket, message) {
    clearTimeout(roomTimer)
    roomTimer = setTimeout(() => {
      if (ws !== socket) return
      ws = null
      resetMembership()
      clearCounts()
      status.value = 'closed'
      error.value = message
      try { socket.close() } catch { /* stale socket events are ignored */ }
      scheduleRetry()
    }, ROOM_ACK_MS)
  }

  function scheduleRetry(restarting = false) {
    clearTimeout(retryTimer)
    const delay = restarting && !retries
      ? 180 + Math.floor(Math.random() * 420)
      : BACKOFF[Math.min(retries, BACKOFF.length - 1)]
    retries += 1
    retryTimer = setTimeout(openSocket, delay)
  }

  // 当前房视图 = 消息缓存 ∪ 本会话该系统帧，ts 升序。
  // 永远返回新数组：cache.get 返回的是内部活数组，不得作为长命视图外泄；
  // 且 computed 值若引用不变（Object.is 相同）订阅者不会收到通知。
  const messages = computed(() => {
    cacheRev.value // 依赖收集：非响应式写入靠版本信号
    const room = currentRoom.value
    if (!room) return []
    const cached = cache.get(room)
    const sys = sysByRoom.get(room)
    return [...cached, ...sys].sort((a, b) => (a.ts || 0) - (b.ts || 0))
  })

  function sendFrame(frame) {
    // readyState 可能在 close 事件派发前先进入 CLOSING，届时 send 会静默丢弃。
    if (status.value !== 'open' || ws?.readyState !== 1) return false
    try {
      ws.send(JSON.stringify(frame))
      return true
    } catch {
      return false
    }
  }

  function setNotice(text) {
    finishRoomAction()
    if (!joined.value) roomError.value = text
    joinNotice.value = text
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => {
      joinNotice.value = ''
      noticeTimer = null
    }, NOTICE_MS)
  }

  function pushSys(roomId, frame) {
    sysByRoom.append(roomId, frame)
    cacheRev.value += 1
  }

  function closeHistoryWindow() {
    historyNotice.value = ''
    if (!histWindow) return
    clearTimeout(histWindow.timer)
    histWindow = null
  }

  function openHistoryWindow(roomId) {
    closeHistoryWindow()
    historyNotice.value = '正在向在场设备请求历史消息…'
    const responses = []
    const timer = setTimeout(() => {
      histWindow = null
      if (!responses.length) {
        historyNotice.value = '在场设备没有返回历史消息'
        return
      }
      // 到点按开窗时的房间合并；responses 里的帧只读（mergeHistory 只取 .messages）。
      // 每房上限不在这里重复定义：mergeHistory 与 roomCache.replace 的默认 500 即唯一护栏常量（计划 Global Constraints）
      const existing = cache.get(roomId)
      const known = new Set(existing.map(row => row.id))
      const merged = mergeHistory(existing, responses)
      const added = merged.filter(row => !known.has(row.id)).length
      historyNotice.value = added ? '已补充 ' + added + ' 条历史消息，仅来自在场设备，可能不完整' : '未发现可补充的历史消息'
      cache.replace(roomId, merged)
      cacheRev.value += 1
    }, HISTORY_WINDOW_MS)
    histWindow = { roomId, responses, timer }
  }

  function handleJoined(frame) {
    const duplicate = joined.value && currentRoom.value === frame.roomId && selfId.value === frame.selfId
    if (!duplicate) clearSignals()
    joined.value = true
    finishRoomAction()
    roomError.value = ''
    retries = 0
    // 入房成功即清提示：NO SUCH ROOM/ROOM FULL/SLOW DOWN 的假报错不得存活到 joined 之后；
    // 5s 定时器一并取消（定时器同一性）——防止陈旧到期回调把之后的新提示提前清掉
    if (noticeTimer) {
      clearTimeout(noticeTimer)
      noticeTimer = null
    }
    joinNotice.value = ''
    currentRoom.value = frame.roomId
    selfId.value = frame.selfId
    online.value = frame.online
    botsHere.value = frame.bots || 0
    // 同一连接的重复确认只更新人数，保留正在收集的历史响应。
    if (duplicate) return
    cache.touch(frame.roomId)
    sysByRoom.touch(frame.roomId)
    rooms.value = addRoom(frame.roomId) // 持久化尽力而为：以返回列表为准（配额失败也不丢会话内列表）
    // 切房/重进一律取消旧窗口（已收集的响应作废——重进该房会重新请求）
    closeHistoryWindow()
    if (frame.online > 1) {
      // spec §5.2.1：房内还有别人才值得要历史；重连回房同样走此流程（§5.2.4）
      sendFrame({ type: 'history-req' })
      openHistoryWindow(frame.roomId)
    }
  }

  function handleHistoryReq(frame) {
    const to = frame.from
    // 协议红线：绝不回 to === 自己 selfId 的 history-res（服务器会原路回显成环）
    if (to == null || to === selfId.value) return
    // 服务器已保证请求者与我同房；客户端再校验一次（Review Focus #1 同理的双保险）
    if (frame.roomId !== currentRoom.value) return
    const msgs = cache.get(frame.roomId)
    if (!msgs.length) return // 没有就不回（spec §5.2.3）
    const reply = historyReply(frame.roomId, to, msgs)
    if (reply) sendFrame(reply)
  }

  function handleHistoryRes(frame) {
    if (!histWindow) return
    // Review Focus #1 客户端半：逐帧校验 roomId === 当前房，防秒切房间的跨房污染；
    // 迟到（窗口已关）的响应同样被 !histWindow 挡下
    if (frame.roomId !== currentRoom.value) return
    if (frame.roomId !== histWindow.roomId) return
    collectHistoryResponse(histWindow.responses, frame, selfId.value)
  }

  function handleRate(frame) {
    if (pendingRoomAction) {
      // join/create 挂起期间的 rate = 房动作节流（join 失败饱和 / create 超速）→ 抽屉提示
      pendingRoomAction = null
      setNotice('SLOW DOWN')
      return
    }
    // 消息限速 rate：沿用 v1 行为，落当前房视图的系统行（ChatRoom sysText 渲染）
    if (currentRoom.value) pushSys(currentRoom.value, frame)
  }

  function handleFrame(frame) {
    if (frame.requestId && ['sent', 'rate', 'error'].includes(frame.type)) {
      onReceipt?.(frame)
      if (frame.type !== 'rate') return
      if (currentRoom.value) pushSys(currentRoom.value, frame)
      return
    }
    switch (frame.type) {
      case 'assign':
        nick.value = frame.nick
        storeNick(frame.nick)
        break
      case 'joined':
        handleJoined(frame)
        break
      case 'join-error':
        if (frame.reason === 'full' || frame.reason === 'unknown') {
          // An occupancy snapshot can go stale between rendering and click.
          clearTimeout(expiries.get(frame.roomId))
          expiries.delete(frame.roomId)
          delete counts.value[frame.roomId]
          delete botCounts.value[frame.roomId]
        }
        if (frame.reason === 'unknown') setNotice('NO SUCH ROOM')
        else if (frame.reason === 'full') setNotice('ROOM FULL')
        else setNotice('JOIN FAILED')
        break
      case 'created':
        // 建房回执：ID 立即落「我的房间」（防 created↔joined 之间断线把 ID 弄丢）；
        // 选房/在线数/selfId 等一律由随后的 joined 统一处理
        if (typeof frame.roomId === 'string' && frame.roomId !== '') {
          rooms.value = addRoom(frame.roomId)
        }
        break
      case 'responding':
        if (joined.value && frame.roomId === currentRoom.value && (frame.active ||
          (responding.value?.id === frame.id && responding.value?.nick === frame.nick))) {
          clearTimeout(typingTimer)
          responding.value = frame.active || frame.phase ?
            {id:frame.id,nick:frame.nick,bot:frame.bot,phase:frame.phase,active:frame.active,preview:frame.preview} : null
          typingTimer = setTimeout(()=>{responding.value=null},['queued','waiting'].includes(frame.phase)?70000:frame.active?35000:6500)
        }
        break
      case 'opinion-sent':
        if (frame.roomId === currentRoom.value && typeof frame.id === 'string') {
          opinions.value = Object.fromEntries([...Object.entries(opinions.value).filter(([id])=>id!==frame.id).slice(-99),[frame.id,(frame.acknowledged?'':'送达中-')+frame.rating]])
        }
        break
      case 'presence':
        if (frame.roomId === currentRoom.value) {
          online.value = frame.online
          botsHere.value = frame.bots || 0
        }
        break
      case 'join':
      case 'leave':
        if (frame.type === 'leave' && frame.roomId === currentRoom.value && frame.nick === responding.value?.nick) responding.value = null
        if (frame.roomId === currentRoom.value) pushSys(frame.roomId, frame)
        break
      case 'message':
        // 仅当前房入缓存（服务器只发同房消息，这里是防御性双保险）
        if (frame.roomId === currentRoom.value) {
          if (frame.nick !== nick.value) onMessage?.()
          // A private self echo proves acceptance even if the following
          // 'sent' frame is lost. Never retain the ID in forwarded history.
          if (frame.requestId) {
            const { requestId, ...message } = frame
            if (frame.nick === nick.value) onReceipt?.({ type: 'sent', requestId })
            cache.append(frame.roomId, message)
          } else cache.append(frame.roomId, frame)
          cacheRev.value += 1
        }
        break
      case 'history-req':
        handleHistoryReq(frame)
        break
      case 'history-res':
        handleHistoryRes(frame)
        break
      case 'counts':
        if (frame.counts && typeof frame.counts === 'object') {
          updateCounts(frame)
        }
        break
      case 'rate':
        handleRate(frame)
        break
      case 'error':
        if (pendingRoomAction) {
          pendingRoomAction = null
          setNotice('TRY AGAIN')
        }
        break
    }
  }

  function openSocket() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return
    closedByUser = false
    status.value = 'connecting'
    error.value = null
    const stored = readStoredNick()
    const fullUrl = stored ? `${url}${url.includes('?') ? '&' : '?'}nick=${encodeURIComponent(stored)}` : url
    // The endpoint may include a temporary token and a nickname. Keep both out of logs.
    console.info('[ws] connecting')
    try {
      ws = new WebSocket(fullUrl)
    } catch {
      ws = null
      status.value = 'closed'
      error.value = '无法建立连接'
      scheduleRetry()
      return
    }
    watchSocket(ws, '连接超时')
    // socket 同一性守卫（与 bot connection 同款）：旧 socket 的 open/close/message
    // 可能在新连接建立后迟到。凡 ws !== sock 一律早退——不清引用、不翻状态、不排重连。
    const sock = ws
    ws.onopen = () => {
      if (ws !== sock) return
      clearTimeout(roomTimer)
      roomTimer = null
      if (!currentRoom.value && !landingRoom) retries = 0
      status.value = 'open'
      // 重连优先回断开前所在房；从未入过房则回落地房（Review Focus #5）
      const target = currentRoom.value || landingRoom
      if (target && !join(target)) watchSocket(sock, '入房请求超时，正在重新连接')
    }
    ws.onmessage = (ev) => {
      if (ws !== sock) return
      let frame
      try {
        frame = JSON.parse(ev.data)
      } catch {
        return
      }
      if (frame && typeof frame.type === 'string') handleFrame(frame)
    }
    ws.onclose = (ev) => {
      if (ws !== sock) return
      resetMembership()
      clearCounts()
      status.value = 'closed'
      ws = null
      if (closedByUser) return
      const code = ev && typeof ev.code === 'number' ? ev.code : null
      error.value = code === 1012 ? '服务切换中，正在重新入房' : code ? `close ${code}` : 'close'
      // 1006=异常断开（代理/防火墙拦截 WebSocket 升级的典型表现）；1005=无状态码
      if (code !== 1012) console.warn(`[ws] closed (${code ?? 'no code'}) — 1006 通常意味着代理/防火墙拦截了升级`)
      scheduleRetry(code === 1012)
    }
    ws.onerror = () => {
      if (ws !== sock) return
      // WebSocket 的 error 事件不带细节；真实原因在随后 close 事件的 code 里
      error.value = error.value || 'error'
    }
  }

  function connect(landingRoomId) {
    if (!url) {
      status.value = 'closed'
      return // v1 离线降级：不建 socket，ChatRoom 显示离线画面
    }
    if (landingRoomId) landingRoom = landingRoomId
    openSocket()
  }

  function join(roomId) {
    if (typeof roomId !== 'string' || roomId === '') return
    if (canSend.value && currentRoom.value === roomId) return true
    return requestRoom({ type: 'join', roomId })
  }

  function create() {
    return requestRoom({ type: 'create' })
  }

  function send(text, requestId, retry = false, replyTo) {
    if (!canSend.value || !currentRoom.value || pendingRoomAction) return false
    if (requestId) {
      return sendFrame({ type: 'message', text, badge, requestId, privateEcho: true, retry, ...(replyTo ? { replyTo } : {}), roomId: currentRoom.value })
    }
    return sendFrame({ type: 'message', text, badge })
  }

  function refreshCounts(ids = rooms.value) {
    if (!Array.isArray(ids)) return
    for (let i = 0; i < ids.length; i += COUNT_BATCH) {
      if (!sendFrame({ type: 'counts', roomIds: ids.slice(i, i + COUNT_BATCH) })) break
    }
  }

  function removeRoom(roomId) {
    const next = removeStoredRoom(roomId) // 公共房 id 原样拒绝（返回列表仍含该 id）
    if (!next.includes(roomId)) {
      if (histWindow?.roomId === roomId) closeHistoryWindow()
      sysByRoom.drop(roomId)
      cache.drop(roomId) // 真的移除了才丢缓存
      cacheRev.value += 1
    }
    rooms.value = next
  }

  function disconnect() {
    clearCounts()
    resetMembership()
    closedByUser = true
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    closeHistoryWindow()
    if (noticeTimer) {
      clearTimeout(noticeTimer)
      noticeTimer = null
    }
    joinNotice.value = ''
    if (ws) {
      try {
        ws.close()
      } catch {
        // already closed
      }
      ws = null
    }
    status.value = 'closed'
  }

  onBeforeUnmount(clearSignals)
  onBeforeUnmount(disconnect)

  return {
    responding, opinions, vote, stopReply,
    status,
    error,
    nick,
    currentRoom,
    selfId,
    messages, // computed：当前房缓存 ∪ 本会话系统帧，ts 升序
    historyNotice,
    online,
    rooms,
    counts,
    botCounts, botsHere, clearCounts,
    joinNotice, joined, joining, roomCap, roomError, canSend,
    retryJoin: () => join(currentRoom.value || landingRoom),
    connect, // connect(landingRoomId)：open 后 join 它；重连优先断开前 currentRoom
    disconnect,
    join,
    create,
    send,
    refreshCounts,
    removeRoom,
    cache, // roomCache 实例：供 Task 10 集成校验（如 removeRoom 后 cache.get 为空）；API 自带防误用护栏
  }
}
