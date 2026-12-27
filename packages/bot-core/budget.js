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
  return amount(charge(b, session))
}

// Only validated numeric prices and counters cross the device boundary.
export function budgetStatus({ rt, budget, hourlyBudget }) {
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
    spending: rt.spending ? { today: rt.spending.today, month: rt.spending.month } : null,
    lastErrorKind: ['auth', 'rate', 'server', 'timeout', 'network', 'bad-response'].includes(rt.lastErrorKind)
      ? rt.lastErrorKind : null,
    lastLatencyMs: Number.isFinite(rt.lastLatencyMs) ? rt.lastLatencyMs : null,
    lastSuccessAt: Number.isFinite(rt.lastSuccessAt) ? rt.lastSuccessAt : null,
    consecutiveFailures: Number.isSafeInteger(rt.consecutiveFailures) ? rt.consecutiveFailures : 0,
    pending: hourlyCap !== configured || !sameBudget(active, budget),
  }
}
