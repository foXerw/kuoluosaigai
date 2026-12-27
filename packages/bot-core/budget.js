import { sameGeneration } from './generation.js'
import { RHYTHM_DEFAULTS } from './rhythm.js'
import { amount, charge, units } from './money.js'

const budgetFields = ['limit', 'input', 'output', 'requests', 'dailyLimit', 'monthlyLimit', 'autoResume']
export const sameBudget = (a, b) => budgetFields.every(key => a?.[key] === b?.[key])

// Only these stable codes may cross the relay. Never send a provider response.
const reasons = new Map([
  ['daily', '今日费用额度已用完'],
  ['monthly', '本月费用额度已用完'],
  ['unknown-day', '今日有调用缺少用量，请核对账单'],
  ['unknown-month', '本月有调用缺少用量，请核对账单'],
  ['unpriced', '缺少用量，预算保护已暂停调用'],
  ['unsettled', '有未结算的请求，请先核对账单和用量记录'],
  ['storage', '无法读取或保存跨重启用量，已暂停调用'],
  ['session', '本次运行的费用或请求额度已用完，请检查预算'],
  ['config', '配置缺失或已更改，请核对并重新启动'],
  ['auth', '模型认证失败，请检查密钥'],
  ['room', '入房失败，请核对房间和连接'],
  ['rate', '发言连续受限，请稍后重试'],
])
export const reasonText = code => reasons.get(code) || ''


// Per runner, in the same currency as the supplied per-million rates.
export function validBudget(b) {
  return b && Object.keys(b).every(k => budgetFields.includes(k)) &&
    Number.isSafeInteger(b.requests) && b.requests > 0 &&
    ['dailyLimit', 'monthlyLimit'].every(k => !(k in b) || (Number.isFinite(b[k]) && b[k] > 0)) &&
    [b.limit, b.input, b.output].every(n => Number.isFinite(n) && n >= 0) &&
    b.limit > 0 && (b.input > 0 || b.output > 0) &&
    [b.input, b.output].every(n => !n || units(n, 12) > 0n) &&
    [b.limit, b.dailyLimit, b.monthlyLimit].every(n => !n || units(n) > 0n) &&
    (!('autoResume' in b) || (typeof b.autoResume === 'boolean' &&
      (!b.autoResume || !!(b.dailyLimit || b.monthlyLimit))))
}

export function estimatedCost(b, session) {
  if (!validBudget(b) || !Number.isSafeInteger(session?.promptTokens) ||
    !Number.isSafeInteger(session?.completionTokens)) return 0
  if (/^[0-9]{1,330}$/.test(session.costUnits)) return amount(BigInt(session.costUnits))
  return amount(charge(b, session))
}

// Only project the display counters. Never rewrite the ledger or clear a
// pending reservation just because a status client crossed midnight.
export function periodAmounts(spending, now = Date.now()) {
  if (!spending) return null
  const day = new Date(now).toISOString().slice(0, 10)
  const source = spending.day || day // Older remote snapshots are already projected.
  return {
    today: source < day ? 0 : spending.today,
    month: source.slice(0, 7) < day.slice(0, 7) ? 0 : spending.month,
  }
}

export function restartState({ rt, budget, hourlyBudget, providerId, model, generation }) {
  const providerPending = !!rt.providerChanged ||
    ('activeProviderId' in rt && (rt.activeProviderId !== providerId || rt.activeModel !== model ||
      !sameGeneration(rt.activeGeneration, generation)))
  const pending = ('activeHourlyCap' in rt && rt.activeHourlyCap !== (hourlyBudget ?? RHYTHM_DEFAULTS.hourlyCap)) ||
    ('activeBudget' in rt && !sameBudget(rt.activeBudget, budget))
  return { providerPending, pending }
}

// Only validated prices, counters and safe status fields cross the device boundary.
export function budgetStatus(bot, now = Date.now()) {
  const { rt, budget, hourlyBudget } = bot
  const configured = hourlyBudget ?? RHYTHM_DEFAULTS.hourlyCap
  const active = 'activeBudget' in rt ? rt.activeBudget : budget
  const hourlyCap = rt.activeHourlyCap ?? configured
  return {
    hourlyCap,
    budget: validBudget(active) ? { ...active } : null,
    attempts: rt.attempts ?? 0,
    spendingError: !!rt.spendingError,
    reasonCode: reasons.has(rt.reasonCode) ? rt.reasonCode : null,
    resumeAt: Number.isFinite(rt.resumeAt) ? rt.resumeAt : null,
    spending: periodAmounts(rt.spending, now),
    lastErrorKind: ['auth', 'rate', 'server', 'timeout', 'network', 'bad-response'].includes(rt.lastErrorKind)
      ? rt.lastErrorKind : null,
    lastLatencyMs: Number.isFinite(rt.lastLatencyMs) ? rt.lastLatencyMs : null,
    lastSuccessAt: Number.isFinite(rt.lastSuccessAt) ? rt.lastSuccessAt : null,
    consecutiveFailures: Number.isSafeInteger(rt.consecutiveFailures) ? rt.consecutiveFailures : 0,
    advanced: !!rt.advanced,
    references: Number.isSafeInteger(rt.references) ? rt.references : 0,
    queued: rt.queued || 0,
    generating: !!rt.generating,
    generatedChars: rt.generatedChars ?? 0,
    fallback: !!rt.fallback,
    retryAfter: rt.retryAfter || null,
    contextSize: rt.contextSize ?? 0,
    noteCount: rt.noteCount ?? 0,
    turnCount: rt.turnCount ?? 0,
    ...restartState(bot),
  }
}
