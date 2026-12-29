export const CONFIG_KEY = 'kuoluosaigai:bots:v1'
export const SCHEMA_VERSION = 1
// bot 拟人参数的唯一权威缺省（裁定 R16，G2/A8）：normalizeCfg 从这里取，daemon 配置层
// 缺省回填也经 index.js 从这里 import——此前是散落字面量，终审 M1 记录过 temperature 曾
// 误 0.7 的漂移。rhythm.js / llm.js 签名里同值同名的参数缺省与本组**同值域不同角色**：
// 那是 core 直接消费者绕过 deck 时的模块边界兜底，deck 路径永远显式透传归一化值
// （runner.js 对 createRhythm/chatCompletion 都显式传参），故权威无分叉、R16-4 裁定不
// 强行合并（合并需新建常量模块，rhythm/llm 反向 import deck 会成环）。
export const DEFAULT_CHATTINESS = 50
export const DEFAULT_TEMPERATURE = 0.9

// hourlyBudget（裁定 R24，Task 3b 接通）：可选「每 bot 小时预算」，随快照进 persist 与
// makeRunnerOpts；消费端在 runner（Number.isFinite 分支决定是否给 createRhythm 传
// params.hourlyCap）。缺省=不限配=RHYTHM_DEFAULTS.hourlyCap 30；0=合法语义「点名外一条不发」。
// ⚠️ R17 陷阱：pick 把「未配」映射成 null——normalizeCfg 因此对未配**不设键**，null 也按
// 未配处理（Number(null)===0 的 JS 隐式转换会把「缺省 30」错变成「永不发言」）。
export const BOT_CFG_KEYS = ['id', 'name', 'persona', 'chattiness', 'providerId', 'model', 'temperature', 'rawPrompt', 'roomId', 'nick', 'hourlyBudget', 'budget', 'generation']
export const PROVIDER_KEYS = ['id', 'name', 'baseUrl', 'apiKey']

export function pick(obj, keys) {
  const out = {}
  for (const k of keys) out[k] = obj && obj[k] !== undefined ? obj[k] : null
  return out
}

export function normalizeCfg(c, fallbackId) {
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

export function normalizeProvider(p, fallbackId) {
  return {
    id: typeof p.id === 'string' && p.id ? p.id : String(fallbackId || ''),
    name: String(p.name ?? ''),
    baseUrl: String(p.baseUrl ?? ''),
    apiKey: String(p.apiKey ?? ''),
  }
}

export function readStoredDeck(store,storage,makeBotItem,ids) {
  function resetState() {
    store.providers.splice(0)
    store.bots.splice(0)
    for (const k of Object.keys(store.lifetime)) delete store.lifetime[k]
  }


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
  // 终审 #2：id 计数器对账——扫已载入的自造 id 回填 ids.botSeq/ids.provSeq 到 max+1，
  // 否则「刷新后新建」从 0 重放必撞号（本会话后续 persist 会永久污染载荷）
  for (const b of store.bots) {
    const m = /^bot-(\d+)$/.exec(b.id)
    if (m) ids.botSeq = Math.max(ids.botSeq, Number(m[1]) + 1)
  }
  for (const p of store.providers) {
    const m = /^provider-(\d+)$/.exec(p.id)
    if (m) ids.provSeq = Math.max(ids.provSeq, Number(m[1]) + 1)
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

export function serializeDeck(store,storage) {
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
