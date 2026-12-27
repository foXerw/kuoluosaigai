import { estimatedCost } from './budget.js'

// One independent, non-secret record per bot. UTC periods are settled on
// completion, using that runner's prices even when the config has changed.
export function createSpending(storage, id, budget, now) {
  const limited = budget?.dailyLimit != null || budget?.monthlyLimit != null
  let failed = false

  function read() {
    const day = new Date(now()).toISOString().slice(0, 10)
    const old = storage.readSpending(id)
    if (old != null && (!/^\d{4}-\d{2}-\d{2}$/.test(old.day) || old.day > day ||
      ![old.today, old.month].every(n => Number.isFinite(n) && n >= 0) ||
      ![old.promptTokens, old.completionTokens].every(n => Number.isSafeInteger(n) && n >= 0) ||
      typeof old.dayUnknown !== 'boolean' || typeof old.monthUnknown !== 'boolean')) {
      throw new Error('Invalid usage record')
    }
    const sameDay = old?.day === day
    const sameMonth = old?.day.slice(0, 7) === day.slice(0, 7)
    return {
      day,
      today: sameDay ? old.today : 0,
      month: sameMonth ? old.month : 0,
      dayUnknown: sameDay && old.dayUnknown,
      monthUnknown: sameMonth && old.monthUnknown,
      promptTokens: old?.promptTokens ?? 0,
      completionTokens: old?.completionTokens ?? 0,
    }
  }

  function inspect() {
    if (!limited) return {}
    try {
      if (storage.memoryOnly || failed) throw new Error('No durable usage record')
      const totals = read()
      let reason
      if (budget.dailyLimit && (totals.dayUnknown || totals.today >= budget.dailyLimit)) {
        reason = totals.dayUnknown ? '今日有调用缺少用量' : '今日费用额度已用完'
      }
      if (budget.monthlyLimit && (totals.monthUnknown || totals.month >= budget.monthlyLimit)) {
        reason = totals.monthUnknown ? '本月有调用缺少用量' : '本月费用额度已用完'
      }
      return { totals, reason }
    } catch {
      return { reason: '无法读取或保存跨重启用量，已暂停调用' }
    }
  }

  function record(usage) {
    try {
      const totals = read()
      totals.promptTokens += usage.promptTokens
      totals.completionTokens += usage.completionTokens
      if (budget) {
        const cost = estimatedCost(budget, usage)
        totals.today += cost
        totals.month += cost
        if (!usage.promptTokens || !usage.completionTokens) {
          totals.dayUnknown = true
          totals.monthUnknown = true
        }
      }
      storage.writeSpending(id, totals)
      return totals
    } catch {
      failed = true
      return null
    }
  }

  return { inspect, record }
}
