import { coordination } from './coordinator.js'
// deck（Task 8 / spec §10 botStore 的宿主无关核心；Task 4 自 src/bots/store.js 一刀
// 切分而来，浏览器适配层留原路径）：宿主注入 reactiveImpl / lease / storage / getOwnerNick，
// 返回值与浏览器 createBotStore 同形。职责——
// 1) 配置持久化：键 kuoluosaigai:bots:v1，载荷 {version, providers, bots(剥 rt), lifetime}；
//    坏 JSON/version≠1 → 丢弃重建为空不抛（B15）；写失败 → storageDegraded 仅内存（B17）。
// 2) runner 注册表：runner 实例存非响应式 Map（reactive 只放配置 + rt 视图）；
//    startBot 每次新建 runner（旧实例先停），stop 后保留实例供 getBuffer 观战读取。
// 3) 跨标签租约互斥（B20）：startBot 先 acquire，败者 rt.otherTab=true；
//    acquire 是 await——resolve 后复查启动意图与 bot 存续（窗口期 remove/stop/dispose
//    插队则归还已取得租约并放弃，审查轮 1 #3 防幽灵 runner）；
//    运行期由全局 15s interval 驱动 lease.heartbeat；stop/fatal-stop 释放租约。
//    租约实例由宿主经 opts.lease 注入（浏览器 createTabLease / daemon createNullLease），
//    core 不造租约（Task 4 起）。
// 4) 家族闲置调度：每房一个 createIdleScheduler，全局 interval（终审 M4：以 timing.js
//    单点定义的 HEARTBEAT_MS=15s 为权威周期，idle 检查搭同一班车）遍历运行中 bot 按房分组 tick；candidates 是真门禁+真骰子的代理——
//    canInitiateIdle → runner.idleEligible()（transport && rhythm B21 门禁），
//    rollIdle → runner.idleRoll()（rhythm 权威掷骰，含 chattiness 系数，恰 1 次 rng）；
//    调度器据此洗牌轮掷、首个通过者中签，winner 以 pokeIdle({preRolled:true}) 直发
//    （不再二次掷，防概率平方化）；全员未过 → 调度器按 afterChat 短窗重开（审查轮 1 #1）。
//    房内无运行 bot → 该房调度器回收。runner onEvent('activity') → 对应房
//    notifyActivity(payload.family===true 透传，终审 #7：家族消息不腰斩 idle 长窗)。
//    Q7 观测端口：runner onEvent('error'|'warn') → 宿主汇 deps.onEvent(type,
//    {botId,...payload})（daemon logger 消费）；不注入即静默，浏览器侧零行为变化。
// 5) 用量累计：onState.session 绝对值与基线差分增量写 lifetime；持久化节流至多每 10s
//    一次（trailing 合并，内存即时更新）。
// 6) schedule 刹车（P1 Task 2+3 / Q9+§12）：宿主经 opts.schedule 注入静默窗
//    （quietHours 本机墙钟窗 + startupQuietMs 刚上线窗）与全局小时预算
//    （globalHourlyMessages 跨 bot 单实例 hourAccountor），deck 建 createGate 并：
//    onGlobalTick 闲置发起前置问 gate.allowSpeak(false)（静默窗或闸满整体跳过，心跳/
//    簿记照常）、gate 经 makeRunnerOpts 透传给 runner 拦非点名回复与直调 pokeIdle；
//    handleEvent 对发送侧自报（family===true 且 sent===true，审查 R12 判别位）
//    hourAccountor.inc()——观察回声不重复入账；sent 不参与调度决策（终审 #7 的
//    max 语义字节不变）。合流顺序（Q9/Step 4 钉死）：点名越过静默窗、
//    越不过全局闸。schedule 未配置 → 不建 gate/accountor、runner opts 连 gate 键都
//    不出现（浏览器零变化）；计数读面 = store.globalHourCount getter
//    （Task 7 status 快照的 meta.globalHourCount，未配置 → null）。
//    配置故障自我 announce（审查轮 1 #1）：quietHours 坏端点（fail-closed 已生效）或
//    schedule 未知键 → 构造期一次性 deps.onEvent('warn', {reason})（无 botId 键）。
// B18（Task 4 后拓扑）：core 内只 import ./rhythm ./runner ./schedule ./timing；不 import vue、
//    不碰浏览器全局（reactive/lease/storage/主人昵称读取全由宿主注入）；
//    不碰 useChat/roomCache/roomList。

import { createIdleScheduler, RHYTHM_DEFAULTS } from './rhythm.js'
import { createSpending } from './spending.js'
import { reconciliation } from './reconciliation.js'
import { createSharedBudget, validSharedBudget } from './sharedBudget.js'
import { restartState } from './budget.js'
import { createBotRunner } from './runner.js'
import { createGate, createHourAccountor, parseClock } from './schedule.js'
import { HEARTBEAT_MS } from './timing.js'

export const CONFIG_KEY = 'kuoluosaigai:bots:v1'
export const SCHEMA_VERSION = 1
export const MAX_BOTS = 5
// bot 拟人参数的唯一权威缺省（裁定 R16，G2/A8）：normalizeCfg 从这里取，daemon 配置层
// 缺省回填也经 index.js 从这里 import——此前是散落字面量，终审 M1 记录过 temperature 曾
// 误 0.7 的漂移。rhythm.js / llm.js 签名里同值同名的参数缺省与本组**同值域不同角色**：
// 那是 core 直接消费者绕过 deck 时的模块边界兜底，deck 路径永远显式透传归一化值
// （runner.js 对 createRhythm/chatCompletion 都显式传参），故权威无分叉、R16-4 裁定不
// 强行合并（合并需新建常量模块，rhythm/llm 反向 import deck 会成环）。
export const DEFAULT_CHATTINESS = 50
export const DEFAULT_TEMPERATURE = 0.9
export const PROVIDER_PRESETS = [
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com' },
  { name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
]

const LIFETIME_PERSIST_MS = 10000 // lifetime 增量持久化节流窗口
// hourlyBudget（裁定 R24，Task 3b 接通）：可选「每 bot 小时预算」，随快照进 persist 与
// makeRunnerOpts；消费端在 runner（Number.isFinite 分支决定是否给 createRhythm 传
// params.hourlyCap）。缺省=不限配=RHYTHM_DEFAULTS.hourlyCap 30；0=合法语义「点名外一条不发」。
// ⚠️ R17 陷阱：pick 把「未配」映射成 null——normalizeCfg 因此对未配**不设键**，null 也按
// 未配处理（Number(null)===0 的 JS 隐式转换会把「缺省 30」错变成「永不发言」）。
const BOT_CFG_KEYS = ['id', 'name', 'persona', 'chattiness', 'providerId', 'model', 'temperature', 'rawPrompt', 'roomId', 'nick', 'hourlyBudget', 'budget', 'generation']
const PROVIDER_KEYS = ['id', 'name', 'baseUrl', 'apiKey']
const RT_MERGE_KEYS = ['status', 'error', 'nick', 'roomId', 'hourCount', 'rev']

function pick(obj, keys) {
  const out = {}
  for (const k of keys) out[k] = obj && obj[k] !== undefined ? obj[k] : null
  return out
}

// createNullLease（Task 3 建立的 lease 端口）：daemon 侧「恒真」实现，也是 createDeck
// 的 opts.lease 默认值。浏览器宿主注入 createTabLease、daemon 用本实现——deck 只认
// 端口、不认实现；租约的构造归宿主适配层，core 内不造租约。
//
// lease 端口契约（与 src/bots/lease.js 的 createTabLease 返回值同名同形）：
//   acquire(botId) → Promise<boolean>
//   release(botId) → void
//   releaseAll()   → void
//   heartbeat(botId) → void
//   isHeldElsewhere(botId) → boolean
//   degraded → boolean
// deck 只依赖这六个成员，多出来的一律不依赖。

/**
 * daemon 侧的 lease 实现：没有跨标签竞争，永远授权。语义与浏览器侧一致，
 * 只是所有判断恒真/恒无降级，供 createDeck 注入同一个端口对象时无需分支。
 * @returns {{
 *   acquire: (botId: string) => Promise<true>,
 *   release: (botId: string) => void,
 *   releaseAll: () => void,
 *   heartbeat: (botId: string) => void,
 *   isHeldElsewhere: (botId: string) => false,
 *   degraded: false,
 * }}
 */
export function createNullLease() {
  return {
    acquire: async () => true,
    release: () => {},
    releaseAll: () => {},
    heartbeat: () => {},
    isHeldElsewhere: () => false,
    degraded: false,
  }
}

/**
 * 创建宿主无关的牌桌 store（浏览器 createBotStore 适配层与 P1 daemon 的共同入口；
 * Task 4 切分：即原 createBotStore 的逻辑主体，返回值与其同形）。
 * @param {{
 *   storage: { getItem: (k: string) => string | null, setItem: (k: string, v: string) => void, removeItem: (k: string) => void },
 *   lease?: { acquire: Function, release: Function, releaseAll: Function, heartbeat: Function, owns?: Function, isHeldElsewhere: Function, degraded: boolean },
 *   reactiveImpl?: (o: object) => object,
 *   getOwnerNick?: () => string | null,
 *   wsUrl?: string,
 *   rng?: () => number,
 *   now?: () => number,
 *   schedule?: {
 *     quietHours?: { from: string, to: string }, // 本机墙钟静默窗 'HH:MM'（跨零点正确；from===to 全时段）
 *     startupQuietMs?: number,                   // 刚上线静默窗（startedAt = deck 构造时刻）
 *     globalHourlyMessages?: number,             // Task 3 生效：配了才建跨 bot 单实例 hourAccountor（0=全时段闭嘴；坏值=未配置但构造期一次性 warn / R14）
 *   }, // Q9/§12 刹车：未配置 → 不建 gate，行为逐字节如现状（浏览器默认不启用）
 *   humanize?: boolean, // P4：默认 true（真实宿主受益）；runner 直连仍默认 false（旧行为）
 *   deps?: {
 *     createRunner?: Function, createScheduler?: Function,
 *     sleep?: Function, WebSocketImpl?: Function,
 *     humanizeRng?: Function, // P4：独立拟人随机流（测试注入；缺省 runner 用 Math.random）
 *     onEvent?: (type: 'error'|'warn', payload: object) => void, // Q7 宿主汇（daemon logger）
 *     // 载荷形状：runner 转发 = {botId, ...payload}；deck 级 schedule 配置告警（审查轮 1 #1）
 *     // = {reason} 且**省略 botId 键**（配置故障无主，缺席 ≠ null）——消费方不得假设键恒在。
 *   },
 * }} [opts] storage 必需：缺失 → TypeError（core 纯度红线，不静默摸浏览器全局）
 * @returns {object} 经 reactiveImpl 包装的 store（providers/bots/lifetime/storageDegraded/leaseDegraded + 方法）
 */
export function createDeck({
  storage,
  lease = createNullLease(),
  reactiveImpl = (o) => o,
  getOwnerNick = () => null,
  wsUrl = '',
  rng = Math.random,
  now = Date.now,
  schedule,
  sharedBudget = null,
  humanize = true, // P4：真实宿主（浏览器 BOT DECK / daemon）默认开启
  deps = {},
} = {}) {
  // storage 无默认值：缺失即抛（Task 4 替换表第 4 条——core 不摸浏览器全局）
  if (!storage) throw new TypeError('deck: storage required')

  const createRunner = deps.createRunner || createBotRunner
  const createScheduler = deps.createScheduler || createIdleScheduler

  // Q9/§12 schedule 刹车（P1 Task 2 + Task 3）：宿主显式传 schedule 才建 gate——不传即
  // gate=null，runner opts 连 gate 键都不出现，浏览器路径逐字节不变。startedAt 取
  // deck 构造时刻（daemon 冷启动即建 deck，「刚上线」语义天然对齐）；
  // globalHourlyMessages（Task 3 + 审查 R14）配了才建 hourAccountor 并注入 gate——
  // 跨 bot 单实例共享同一小时预算；缺席即不做全局拦截（R1 缺省语义保持）。
  // 在场但坏值（非有限数/负数，如 '10'、-1）视同未配置——行为缺省不变，但**不静默**：
  // 装错了的刹车必须自我 announce（与坏 quietHours 端点同一教条，审查轮 1 #1 的外溢），
  // 构造期一次性 warn（无 botId 键）。分工照旧：Task 4 validateConfig 在门外拒坏
  // literals（R9），这里是直连 bot-core 消费者的纵深，两者互不替代。
  let gate = null
  let hourAccountor = null
  if (schedule && typeof schedule === 'object') {
    const ghm = schedule.globalHourlyMessages
    // 审查轮 1 Important #1：配置故障必须自我 announce——坏端点的 fail-closed「全时段
    // 静默」已生效但和合法的全天静默无从区分，24/7 daemon 无人盯屏时唯一外向信号是缺席，
    // 所以构造期一次性 warn 上宿主汇。形状契约：deck 级配置告警没有 botId——载荷
    // 省略该键（不是 null），消费方按 'botId' in payload 区分「无主配置事件」。
    // 缺席不 warn：schedule/quietHours 没传是合法的「没装刹车」（浏览器与 opt-out 宿主），
    // 不是故障；坏键/坏端点才是。Task 4 validateConfig（裁定 R9）在门外拦截，这里是纵深。
    if (typeof deps.onEvent === 'function') {
      const qh = schedule.quietHours
      if (qh && (!parseClock(qh.from) || !parseClock(qh.to))) {
        deps.onEvent('warn', { reason: 'schedule.quietHours unparseable -> quiet all day' })
      }
      // R14：闸在场但配坏 = 装错了的刹车——缺席/显式 null（null-as-absent 惯例）与
      // 合法值（有限数 ≥0，含 0 的显式杀闸）都静默；其余一次性 announce。
      if (ghm !== undefined && ghm !== null && !(Number.isFinite(ghm) && ghm >= 0)) {
        deps.onEvent('warn', { reason: 'schedule.globalHourlyMessages invalid -> global hourly gate not armed' })
      }
      const unknownKeys = Object.keys(schedule)
        .filter((k) => !['quietHours', 'startupQuietMs', 'globalHourlyMessages'].includes(k))
        .sort()
      for (const k of unknownKeys) {
        deps.onEvent('warn', { reason: `schedule: unknown key ignored: ${k}` })
      }
    }
    if (Number.isFinite(ghm) && ghm >= 0) {
      hourAccountor = createHourAccountor({ now, cap: ghm })
    }
    gate = createGate({
      now,
      quietHours: schedule.quietHours,
      startupQuietMs: schedule.startupQuietMs,
      startedAt: now(),
      hourAccountor,
    })
  }

  // First eligible local bot takes the floor for this incoming message.
  // No message bodies or speaker identifiers are retained in this table.
  const turns = new Map()
  const offer = coordination(now)
  function claim(frame) {
    if (!frame?.id) return true
    const key = frame.roomId + '/' + frame.id
    const time = now()
    if (turns.has(key) && turns.get(key) > time) return false
    turns.set(key, time + 60000)
    if (turns.size > 256) turns.delete(turns.keys().next().value)
    return true
  }
  const runners = new Map() // 非响应式：botId → runner 实例
  const schedulers = new Map() // roomId → idle scheduler
  const sessionBaselines = new Map() // botId → 本 runner 上次上报的绝对 session 用量
  const running = new Set() // store 视角「运行中」的 botId（含 connecting/cooling）
  const intent = new Map() // botId → 最新 startBot 尝试的 token（审查轮 1 #3：await 窗口竞态作废）
  let startSeq = 0
  let tickTimer = null
  let lifetimeTimer = null
  let lastPersistAt = -Infinity
  let disposed = false
  let botSeq = 0
  let provSeq = 0

  const pool = createSharedBudget({
    storage, now, settings: () => store.sharedBudget,
    changed: () => store.refreshSharedBudget(),
  })
  const store = reactiveImpl({
    audit: storage.withAuditLock && reconciliation({
      storage, now,
      idle: id => (id === '_shared' || !!findBot(id)) && !running.size &&
        !store.bots.some(b => lease.isHeldElsewhere(b.id) || b.rt.status === 'connecting'),
      refresh(id) {
        const bot = findBot(id)
        if (bot) {
          bot.rt.spending = storage.readSpending(id)
          bot.rt.reasonCode = null
        }
        store.refreshSharedBudget()
      },
    }),
    sharedBudget,
    sharedStatus: null,
    refreshSharedBudget() { store.sharedStatus = pool.inspect() },
    setSharedBudget(value) {
      if (value !== null && !validSharedBudget(value)) return false
      store.sharedBudget = value ? { ...value } : null
      store.refreshSharedBudget()
      persist()
      return true
    },
    providers: [],
    bots: [], // 每项 = reactive({ ...cfg, rt: {...}, bufferFrames() })
    lifetime: {}, // botId → {promptTokens, completionTokens}（跨重启累计）
    storageDegraded: !!storage.memoryOnly,
    storageConflict: false,
    saving: false,
    serverUrl: wsUrl,
    whenSaved: () => storage.whenSaved?.(),
    canExport: () => !store.storageConflict && !store.saving && (storage.canExport?.() ?? true),
    requestStop(id) {
      const item = findBot(id)
      if (!item || running.has(id)) return false
      item.rt.stopRequested = !!lease.requestStop?.(id)
      return item.rt.stopRequested
    },
    get leaseDegraded() {
      return !!lease.degraded
    },

    // Task 7 读面（本任务的接口裁定，钉死于 botDeckCore.test.js）：daemon status 快照的
    // meta.globalHourCount 直读本 getter——属性而非方法（沿 leaseDegraded 先例，
    // reactiveImpl 透传 getter 语义，恒等包装与 vue reactive 包装读到的同值）。
    // 语义 = 本滚动小时内入账的家族消息条数（惰性滚动：count() 内先 settle，读数恒新鲜、
    // 与 rhythm.status() 的惰性结算同例）；globalHourlyMessages 未配置 → null——
    // 「没装这道闸」（浏览器/opt-out）与「装了但本小时没花」（0）必须可区分，
    // null-as-absent 是本仓惯例。不进 persist 载荷（那是配置+lifetime 的盘上形状，勿动）。
    get globalHourCount() {
      return hourAccountor ? hourAccountor.count() : null
    },

    // —— providers ——
    addProvider(cfg = {}) {
      const p = normalizeProvider(cfg, `provider-${provSeq++}`)
      store.providers.push(p)
      persist()
      return { ok: true, provider: p }
    },
    updateProvider(id, patch = {}) {
      const p = store.providers.find((x) => x.id === id)
      if (!p) return false
      if (['apiKey', 'baseUrl'].some(k => k in patch && patch[k] !== p[k])) {
        for (const bot of store.bots) {
          if (![bot.providerId, bot.generation?.advancedProvider, bot.generation?.fallbackProvider].includes(id)) continue
          if (storage.isPresent) stopBotInternal(bot.id)
          // Never put keys or fingerprints in runtime diagnostics. Once a
          // credential snapshot is invalidated, only a new runner can use it.
          else if (running.has(bot.id)) bot.rt.providerChanged = true
        }
      }
      for (const k of ['name', 'baseUrl', 'apiKey']) {
        if (k in patch) p[k] = String(patch[k] ?? '')
      }
      persist()
      return true
    },
    removeProvider(id) {
      if (storage.isPresent && (store.bots.some(bot => [bot.providerId,bot.generation?.advancedProvider,bot.generation?.fallbackProvider].includes(id)) || lease.providerInUse?.(id))) return false
      const i = store.providers.findIndex((x) => x.id === id)
      if (i === -1) return false
      store.providers.splice(i, 1)
      persist()
      return true
    },

    // —— bots 配置 ——
    addBot(cfg = {}) {
      if (store.bots.length >= MAX_BOTS) return { error: 'MAX_BOTS' }
      const item = makeBotItem(normalizeCfg(cfg, `bot-${botSeq++}`))
      store.bots.push(item)
      persist()
      return { ok: true }
    },
    updateBot(id, patch = {}) {
      const item = findBot(id)
      if (!item) return false
      // Browser provider changes invalidate both the credential snapshot and
      // any pending acquisition. Daemon reload has a separate restart policy.
      if (storage.isPresent && 'providerId' in patch && item.providerId !== patch.providerId) stopBotInternal(id)
      for (const k of BOT_CFG_KEYS) {
        if (k === 'id' || !(k in patch)) continue
        let v = patch[k]
        if (k === 'name') v = String(v ?? '').slice(0, 12) // 全局约束：人格名 ≤12
        if (k === 'nick') v = typeof v === 'string' && v ? v : null
        item[k] = v
      }
      if ('roomId' in patch && !running.has(id)) item.rt.roomId = item.roomId || null
      persist()
      return true
    },
    removeBot(id) {
      const idx = store.bots.findIndex((b) => b.id === id)
      if (idx === -1) return false
      if (lease.isHeldElsewhere(id)) {
        store.bots[idx].rt.otherTab = true
        return false
      }
      if (running.has(id)) {
        stopBotInternal(id) // 运行中先 stop（含释放租约/调度回收）
      } else {
        const r = runners.get(id) // 遗留的已停实例：幂等停一下再丢
        if (r) {
          try { r.stop() } catch (e) { /* noop */ }
        }
      }
      runners.delete(id)
      running.delete(id)
      intent.delete(id)
      lease.release(id)
      sessionBaselines.delete(id)
      delete store.lifetime[id]
      storage.removePins?.(id)
      store.bots.splice(idx, 1)
      pruneSchedulers()
      maybeStopTick()
      persist()
      return true
    },

    // —— 生命周期 ——
    async startBot(id) {
      if (disposed) return false
      const item = findBot(id)
      if (!item) return false
      if (running.has(id)) return true
      const token = ++startSeq
      intent.set(id, token)
      const rt = item.rt
      if (store.saving) {
        await storage.whenSaved()
        if (disposed || intent.get(id) !== token || !findBot(id)) return false
      }
      // Check before replacing a stale lease as well as after the wait.
      if (storage.canStart && !storage.canStart(id)) {
        rt.error = '配置已在其他页面更改，请刷新后启动'
        return false
      }
      rt.otherTab = false
      rt.error = null // null-as-absent 只作用于 runner patch 合并；store 主动复位
      rt.status = 'connecting' // 终审 #3 双保险：acquire 窗口期即禁用启动钮，失败路径回滚
      const ok = await lease.acquire(id, item.providerId)
      // acquire 的 await 窗口内 removeBot/stopBot/dispose 插队 → 意图作废；
      // 已取得的租约必须归还，否则本 bot 被幽灵持有着 60s 谁都起不来（审查轮 1 #3）。
      // 终审 #3：区分「被顶掉」与「被撤销」——intent 槽仍挂着更新 token 说明胜出尝试
      // 本就在为这条租约条目奔波，旧尝试 release 会误删胜出者刚写好的条目，且 heartbeat
      // 不重建消失条目 → 跨 tab 互斥静默失效；被顶掉一律静默退场。
      if (disposed || intent.get(id) !== token || !findBot(id)) {
        if (intent.get(id) === undefined) {
          // 撤销（stop/remove/dispose 清空意图）：无人认领已取得的租约，归还 + 回滚占位状态
          if (ok) lease.release(id)
          if (rt.status === 'connecting') rt.status = 'stopped'
        }
        return false
      }
      if (!ok) {
        if (lease.owns && !lease.isHeldElsewhere(id)) {
          lease.release(id)
          rt.otherTab = false
        } else rt.otherTab = true
        rt.status = 'stopped' // 终审 #3：失败回滚，别永挂 CONNECTING
        return false
      }
      if (storage.canStart && !storage.canStart(id)) {
        lease.release(id)
        rt.status = 'stopped'
        rt.error = '配置已在其他页面更改，请刷新后启动'
        return false
      }
      const stale = runners.get(id) // 上次运行的实例（缓冲/终态遗留）：让位新 runner
      if (stale) {
        try { stale.stop() } catch (e) { /* noop */ }
      }
      sessionBaselines.set(id, { promptTokens: 0, completionTokens: 0 })
      let runner
      try {
        const options = makeRunnerOpts(item)
        runner = createRunner(options)
        const usage = options.spending?.inspect()
        rt.spending = usage?.totals ?? null
        rt.spendingError = !!usage?.reason && !usage.totals
      } catch (e) {
        lease.release(id)
        rt.status = 'error'
        rt.error = '启动失败'
        return false
      }
      rt.session = { promptTokens: 0, completionTokens: 0, messages: 0 }
      rt.hourCount = 0
      rt.rev = 0
      rt.providerChanged = false
      rt.activeProviderId = item.providerId
      rt.activeModel = item.model
      rt.activeGeneration = { ...item.generation }
      Object.assign(rt, { generating: false, deliveryError: null, advanced: false, references: 0, queued: 0, generatedChars: 0, partial: '', fallback: false,
        retryAfter: null, contextSize: 0, noteCount: 0, turnCount: 0 })
      rt.activeBudget = item.budget ? { ...item.budget } : null
      rt.activeHourlyCap = item.hourlyBudget ?? RHYTHM_DEFAULTS.hourlyCap
      rt.attempts = 0
      rt.lastLatencyMs = null
      rt.lastSuccessAt = null
      rt.consecutiveFailures = 0
      rt.lastErrorKind = null
      rt.reasonCode = null
      rt.resumeAt = null
      runners.set(id, runner)
      running.add(id)
      // rt.status 已在 acquire 前置为 connecting（终审 #3 双保险），胜者直接续用
      const room = rt.roomId || item.roomId
      if (room) ensureScheduler(room)
      ensureTick()
      try {
        runner.start() // runner 自带 provider 配置校验：缺失→onState error，不连接
      } catch (e) {
        /* 分级处置在 runner 内部；此处兜底不让 store 炸 */
      }
      return true
    },

    stopBot(id) {
      stopBotInternal(id)
    },

    switchBotRoom(id, roomId) {
      const item = findBot(id)
      if (!item || typeof roomId !== 'string' || !roomId) return false
      item.roomId = roomId
      if (running.has(id)) {
        const r = runners.get(id)
        if (r) {
          try { r.switchRoom(roomId) } catch (e) { /* noop */ }
        }
      }
      item.rt.roomId = roomId
      pruneSchedulers()
      persist()
      return true
    },

    tools(id) { return runners.get(id)?.tools },
    cancelGeneration(id) {
      runners.get(id)?.cancelGeneration?.()
    },
    clearBotBuffer(id) {
      const r = runners.get(id)
      if (r) r.clearBuffer()
    },

    /**
     * 租约状态重查（审查轮 1 Finding #1）：消费方（Task 9 面板）收到 window 'storage'
     * 事件（LEASE_KEY）后调本方法——租约结构/新鲜度/tabId 排除只此一份权威判定
     * （lease.isHeldElsewhere），组件不得复刻解析器。
     * 运行中发现租约易主时立即停止，包括在途请求和排队回复。
     */
    refreshLeases() {
      for (const item of store.bots) {
        if (running.has(item.id) && checkOwnership(item.id)) continue
        item.rt.otherTab = lease.isHeldElsewhere(item.id)
        item.rt.leaseSeconds = Math.ceil((lease.remaining?.(item.id) || 0) / 1000)
        if (!item.rt.otherTab) item.rt.stopRequested = false
      }
    },

    // getBuffer 是权威缓冲入口（裁定 F3）；bot.bufferFrames() 只是委托糖
    getBuffer(id) {
      const r = runners.get(id)
      return r ? r.getBuffer() : []
    },

    load() {
      loadInto()
    },
    persist() {
      persist()
    },
    dispose() {
      if (disposed) return
      disposed = true
      const dirtyUsage = !!lifetimeTimer
      if (tickTimer) {
        clearInterval(tickTimer)
        tickTimer = null
      }
      if (lifetimeTimer) {
        clearTimeout(lifetimeTimer)
        lifetimeTimer = null
      }
      for (const id of [...running]) {
        const r = runners.get(id)
        if (r) {
          try { r.stop() } catch (e) { /* noop */ }
        }
      }
      running.clear()
      intent.clear()
      lease.releaseAll()
      schedulers.clear()
      if (dirtyUsage || !storage.remember) persist()
      storage.flush?.()
    },
  })

  // —— 内部实现（闭包区，函数声明提升供上面方法体引用）——

  function findBot(id) {
    return store.bots.find((b) => b.id === id) || null
  }

  function makeBotItem(cfg) {
    return {
      ...cfg,
      rt: {
        status: 'stopped',
        error: null,
        nick: cfg.nick || null,
        roomId: cfg.roomId || null,
        session: { promptTokens: 0, completionTokens: 0, messages: 0 },
        hourCount: 0,
        otherTab: false,
        rev: 0,
      },
      bufferFrames: () => store.getBuffer(cfg.id), // 委托糖（裁定 F3：getBuffer 是权威入口）
    }
  }

  function checkOwnership(id) {
    if (disposed || !running.has(id)) return false
    if ((!lease.owns || lease.owns(id)) && (!storage.isPresent || storage.isPresent(id))) return true
    stopBotInternal(id)
    const item = findBot(id)
    if (item) item.rt.otherTab = lease.isHeldElsewhere(id)
    return false
  }

  function stopBotInternal(id) {
    intent.delete(id) // 作废在途 startBot 尝试（审查轮 1 #3）
    const was = running.delete(id)
    const r = runners.get(id)
    if (r) {
      try { r.stop() } catch (e) { /* noop */ }
    }
    if (was) {
      lease.release(id)
    }
    const item = findBot(id)
    if (item) {
      item.rt.status = 'stopped'
      item.rt.error = null
      item.rt.reasonCode = null
      item.rt.resumeAt = null
      item.rt.otherTab = false
    }
    pruneSchedulers()
    maybeStopTick()
  }

  function normalizeCfg(c, fallbackId) {
    const chattiness = Number(c.chattiness)
    const temperature = Number(c.temperature)
    const cfg = {
      id: typeof c.id === 'string' && c.id ? c.id : String(fallbackId || ''),
      name: String(c.name ?? '').slice(0, 12),
      persona: String(c.persona ?? ''),
      chattiness: Number.isFinite(chattiness) ? chattiness : DEFAULT_CHATTINESS,
      providerId: c.providerId ?? null,
      model: String(c.model ?? ''),
      temperature: Number.isFinite(temperature) ? temperature : DEFAULT_TEMPERATURE, // spec §7 钉死默认（终审 M1，曾误 0.7——现收口为文件头权威常量）
      rawPrompt: String(c.rawPrompt ?? ''),
      roomId: typeof c.roomId === 'string' ? c.roomId : '',
      nick: typeof c.nick === 'string' && c.nick ? c.nick : null,
    }
    // R24：hourlyBudget 语义=「配了才存在」。缺失/非有限（含 null——persist 对未配写盘的
    // 形状，见 pick 的 undefined→null；Number(null) 是 0，绝不许走 Number 强转）→
    // **不设键**，与显式 0（「点名外一条不发」）区分开；runner 按 Number.isFinite 分流。
    if (c.generation != null) cfg.generation = c.generation
    if (c.budget != null) cfg.budget = c.budget
    if (Number.isFinite(c.hourlyBudget)) cfg.hourlyBudget = c.hourlyBudget
    return cfg
  }

  function normalizeProvider(p, fallbackId) {
    return {
      id: typeof p.id === 'string' && p.id ? p.id : String(fallbackId || ''),
      name: String(p.name ?? ''),
      baseUrl: String(p.baseUrl ?? ''),
      apiKey: String(p.apiKey ?? ''),
    }
  }

  function resetState() {
    store.providers.splice(0)
    store.bots.splice(0)
    for (const k of Object.keys(store.lifetime)) delete store.lifetime[k]
  }

  function loadInto() {
    store.sharedBudget = sharedBudget
    readStoredDeck()
    store.refreshSharedBudget()
    storage.remember?.(JSON.parse(serialize()))
  }

  function readStoredDeck() {
    let raw
    try {
      raw = storage.getItem(CONFIG_KEY)
    } catch (e) {
      store.storageDegraded = true
      resetState()
      return
    }
    if (raw == null) {
      resetState()
      return
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (e) {
      resetState() // B15：坏 JSON → 丢弃重建，不抛
      return
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== SCHEMA_VERSION ||
      !Array.isArray(parsed.providers) ||
      !Array.isArray(parsed.bots)
    ) {
      resetState() // B15：version≠1 / 结构异常 → 同上
      return
    }
    resetState()
    // 终审 #2：载荷内重复 id 去重保首个（历史污染数据防御——重复 id 会让
    // findBot 恒中第一个、runners/lease 同键互踩、UI 删不净）
    if (storage.isPresent && parsed.sharedBudget != null) store.sharedBudget = parsed.sharedBudget
    const seenProvider = new Set()
    for (const p of parsed.providers) {
      if (p && typeof p === 'object' && typeof p.id === 'string' && !seenProvider.has(p.id)) {
        seenProvider.add(p.id)
        store.providers.push(normalizeProvider(p, p.id))
      }
    }
    const seenBot = new Set()
    for (const c of parsed.bots) {
      if (!c || typeof c !== 'object') continue
      const cfg = normalizeCfg(c, '')
      if (cfg.id && !seenBot.has(cfg.id)) {
        seenBot.add(cfg.id)
        store.bots.push(makeBotItem(cfg))
      }
    }
    // 终审 #2：id 计数器对账——扫已载入的自造 id 回填 botSeq/provSeq 到 max+1，
    // 否则「刷新后新建」从 0 重放必撞号（本会话后续 persist 会永久污染载荷）
    for (const b of store.bots) {
      const m = /^bot-(\d+)$/.exec(b.id)
      if (m) botSeq = Math.max(botSeq, Number(m[1]) + 1)
    }
    for (const p of store.providers) {
      const m = /^provider-(\d+)$/.exec(p.id)
      if (m) provSeq = Math.max(provSeq, Number(m[1]) + 1)
    }
    const lt = parsed.lifetime
    if (lt && typeof lt === 'object' && !Array.isArray(lt)) {
      for (const [k, v] of Object.entries(lt)) {
        if (v && typeof v === 'object') {
          store.lifetime[k] = { promptTokens: Number(v.promptTokens) || 0, completionTokens: Number(v.completionTokens) || 0 }
        }
      }
    }
  }

  function serialize() {
    const payload = {
      version: SCHEMA_VERSION,
      ...(store.sharedBudget != null && storage.isPresent ? { sharedBudget: store.sharedBudget } : {}),
      providers: store.providers.map((p) => pick(p, PROVIDER_KEYS)),
      bots: store.bots.map((b) => pick(b, BOT_CFG_KEYS)), // 剥 rt 与方法
      lifetime: {},
    }
    for (const [k, v] of Object.entries(store.lifetime)) {
      payload.lifetime[k] = { promptTokens: v.promptTokens || 0, completionTokens: v.completionTokens || 0 }
    }
    return JSON.stringify(payload)
  }

  function persist() {
    try {
      storage.setItem(CONFIG_KEY, serialize())
      lastPersistAt = now()
    } catch (e) {
      store.storageDegraded = true // B17：写失败 → 仅内存，不抛
    }
  }

  function familyNicks() {
    const set = new Set()
    for (const id of running) {
      const item = findBot(id)
      if (item && item.rt.nick) set.add(item.rt.nick)
    }
    return [...set]
  }

  function makeRunnerOpts(item) {
    const budget = item.budget ? { ...item.budget } : null
    const provider = store.providers.find((p) => p.id === item.providerId) || {}
    return {
      bot: pick(item, BOT_CFG_KEYS), // 纯配置快照（rt 不进 runner）
      provider: pick(provider, PROVIDER_KEYS),
      resolveProvider: deps.resolveProvider || (id => store.providers.find(p=>p.id===id)),
      wsUrl,
      getOwnerNick,
      getFamilyNicks: familyNicks,
      rng,
      now,
      WebSocketImpl: deps.WebSocketImpl,
      sleep: deps.sleep,
      canRun: () => checkOwnership(item.id),
      providerCurrent: () => !restartState(item).providerPending,
      canResume: () => {
        const { pending, providerPending } = restartState(item)
        return !pending && !providerPending && (!storage.canStart || storage.canStart(item.id))
      },
      claim, offer, sharedBudget: pool,
      roster: room => store.bots.filter(b => running.has(b.id) && b.rt.roomId === room).map(b => b.name),
      readPins: room => storage.readPins?.(item.id, room) || [],
      savePins: (room, values) => storage.savePins?.(item.id, room, values),
      spending: storage.readSpending ? createSpending(storage, item.id, budget, now) : null,
      onDiagnostic: patch => {
        Object.assign(item.rt, patch)
        if (patch.generating !== undefined || patch.queued !== undefined || patch.fallback === true) deps.onGeneration?.()
      },
      // 一个 runner 对应一次启动。迟到响应不再向当前会话发布状态。
      onLateUsage: ({ promptTokens, completionTokens }) => {
        if (!disposed && findBot(item.id) === item) addLifetime(item.id, promptTokens, completionTokens)
      },
      onState: (patch) => mergeState(item.id, patch),
      onEvent: (type, payload) => handleEvent(item.id, type, payload),
      // P4：拟人管道默认开；独立 humanizeRng 只在宿主显式注入时下传（否则 runner 用
      // Math.random），绝不复用上面的 rng——rhythm 的逐值 rng 断言依赖那条流不变。
      humanize: humanize !== false,
      ...(typeof deps.humanizeRng === 'function' ? { humanizeRng: deps.humanizeRng } : {}),
      // Q9/§12：gate 仅在宿主传了 schedule 时出现；不传连键都不加（runner opts
      // 形状与既往逐字节一致，浏览器零变化的另一半保证）。
      ...(gate ? { gate } : {}),
    }
  }

  /** onState patch 合并进 rt；null-as-absent（runner 非致命 stop 显式带 error:null，不误清） */
  function mergeState(id, patch) {
    const item = findBot(id)
    if (!item || !patch || typeof patch !== 'object') return
    const rt = item.rt
    for (const key of RT_MERGE_KEYS) {
      if (key in patch && patch[key] !== null && patch[key] !== undefined) rt[key] = patch[key]
    }
    if (patch.session && typeof patch.session === 'object') {
      rt.session = {
        promptTokens: Number(patch.session.promptTokens) || 0,
        completionTokens: Number(patch.session.completionTokens) || 0,
        messages: Number(patch.session.messages) || 0,
      }
      applySessionDelta(id, rt.session)
    }
  }

  function applySessionDelta(id, s) {
    const base = sessionBaselines.get(id) || { promptTokens: 0, completionTokens: 0 }
    const dP = s.promptTokens - base.promptTokens
    const dC = s.completionTokens - base.completionTokens
    sessionBaselines.set(id, { promptTokens: s.promptTokens, completionTokens: s.completionTokens })
    addLifetime(id, dP, dC)
  }

  function addLifetime(id, dP, dC) {
    if (dP <= 0 && dC <= 0) return
    if (!store.lifetime[id]) store.lifetime[id] = { promptTokens: 0, completionTokens: 0 }
    const lt = store.lifetime[id]
    lt.promptTokens += Math.max(0, dP)
    lt.completionTokens += Math.max(0, dC)
    scheduleLifetimePersist()
  }

  /** 节流：距上次落盘 ≥10s 立即写；窗口内合并到一个 trailing 定时（至多每 10s 一次）。 */
  function scheduleLifetimePersist() {
    if (disposed || lifetimeTimer) return
    const elapsed = now() - lastPersistAt
    if (elapsed >= LIFETIME_PERSIST_MS) {
      persist()
      return
    }
    lifetimeTimer = setTimeout(() => {
      lifetimeTimer = null
      if (!disposed) persist()
    }, Math.max(0, LIFETIME_PERSIST_MS - elapsed))
  }

  function handleEvent(id, type, payload) {
    if (type === 'activity') {
      // §12 全局小时闸计数来源（P1 Task 3 + 审查 R12）：只认发送侧自报
      // family===true && sent===true（runner runJob 尾部的唯一判别位）。观察路径
      // （handleMessage 的 fam.has 回声）family=true 但不带 sent——若也入账，同房
      // N 个 bot 时一条真实发送计 N 条、globalHourCount 最高虚报 MAX_BOTS=5 倍，
      // 「本 deck 发出条数」的口径就废了（Task 7 状态快照直接吃这个数）。
      // sent 不参与调度决策：notifyActivity 仍照旧逐条透传 family（终审 #7 语义
      // 字节不变）。hourAccountor 为 null（未配 schedule/闸）时本行空操作，浏览器
      // 逐字节不变；真人消息（family≠true / 不带 sent）恒不入账。
      if (hourAccountor && payload && payload.family === true && payload.sent === true) hourAccountor.inc()
      // 终审 #7：转发 runner 的 family 标志——家族活动走调度器 max 语义保 idle 长窗，
      // 真人活动完全重置
      const room = payload && payload.roomId
      if (room && running.has(id)) ensureScheduler(room).notifyActivity(payload.family === true)
    } else if (type === 'nick') {
      const item = findBot(id)
      if (item && payload && payload.nick) {
        item.nick = payload.nick // 身份跨刷新延续：写回配置并持久化
        persist()
      }
    } else if (type === 'stopped') {
      // runner 致命 stop（SLOW DOWN / TOKEN 失效 / 配置缺失 / 重试耗尽）：本 tab 不再驱动
      if (!running.delete(id)) return
      lease.release(id)
      pruneSchedulers()
      maybeStopTick()
    } else if (type === 'error' || type === 'warn') {
      // Q7 观测端口：error/warn 是「发给了无人消费」的外向事件——deck 内部零处置，
      // 仅在宿主经 deps.onEvent 接线时透传（附 botId，payload 对象展开）。
      // activity/nick/stopped 不进此汇：它们是 deck 自家记账（调度/持久化/租约），
      // 且 stopped 的 payload 是字符串，`{botId, ...payload}` 展开会把字符铺成索引键。
      // 浏览器 store 不传 deps.onEvent → 本分支对浏览器侧完全无感（行为逐字节不变）。
      if (typeof deps.onEvent === 'function') deps.onEvent(type, { botId: id, ...payload })
    }
  }

  function ensureScheduler(room) {
    let s = schedulers.get(room)
    if (!s) {
      s = createScheduler({ rng, now })
      schedulers.set(room, s)
    }
    return s
  }

  function currentRooms() {
    const rooms = new Set()
    for (const id of running) {
      const item = findBot(id)
      if (!item) continue
      const room = item.rt.roomId || item.roomId
      if (room) rooms.add(room)
    }
    return rooms
  }

  /** bot 全部停止的房间 → 调度器回收 */
  function pruneSchedulers() {
    const live = currentRooms()
    for (const room of [...schedulers.keys()]) {
      if (!live.has(room)) schedulers.delete(room)
    }
  }

  function onGlobalTick() {
    if (disposed) return
    for (const id of running) {
      if (checkOwnership(id)) lease.heartbeat(id)
    }
    const rooms = currentRooms()
    for (const room of [...schedulers.keys()]) {
      if (!rooms.has(room)) schedulers.delete(room)
    }
    // Q9/§12 刹车前置判定（P1 Task 2）：静默窗内闲置发起整体跳过——调度器不 tick
    // 即不洗牌不掷骰（rng 零消耗），窗状态原地冻结；出窗后下一班车自然恢复发起。
    // 心跳、调度回收、maybeStopTick 等簿记不受牵连；gate=null（未配置 schedule）恒放行。
    if (gate && !gate.allowSpeak(false)) {
      maybeStopTick()
      return
    }
    for (const room of rooms) {
      const sched = ensureScheduler(room)
      const candidates = []
      for (const id of running) {
        const item = findBot(id)
        if (!item) continue
        const r = item.rt.roomId || item.roomId
        if (r !== room) continue
        const botId = item.id
        candidates.push({
          id: botId,
          // 真门禁+真骰子代理（审查轮 1 #1）：idleEligible 含 transport 与 rhythm B21
          // 全部门禁；idleRoll 消耗恰 1 次 rng（rhythm 权威掷骰，含 chattiness 系数）。
          // 调度器据此「依次轮掷直到首个通过」，全员未过走 afterChat 短窗重开。
          canInitiateIdle: () => {
            const runner = runners.get(botId)
            return runner ? runner.idleEligible() === true : false
          },
          rollIdle: () => {
            const runner = runners.get(botId)
            return runner ? runner.idleRoll() === true : false
          },
        })
      }
      const winner = sched.tick(candidates)
      if (winner) {
        const runner = runners.get(winner)
        // candidates 已问过 eligible+roll → preRolled 直发，避免 runner 二次掷平方化概率
        if (runner) runner.pokeIdle({ preRolled: true })
      }
    }
    maybeStopTick()
  }

  function ensureTick() {
    if (disposed || tickTimer) return
    // 终审 M4：全局 tick 以租约心跳周期为权威常量（HEARTBEAT_MS，Task 3 R3 起单点
    // 定义在 timing.js），不再借用 RHYTHM_DEFAULTS.idleCheckMs——两个 15000 曾是巧合同值
    tickTimer = setInterval(onGlobalTick, HEARTBEAT_MS)
  }

  function maybeStopTick() {
    if (tickTimer && running.size === 0 && schedulers.size === 0) {
      clearInterval(tickTimer)
      tickTimer = null
    }
  }

  loadInto()

  return store
}
