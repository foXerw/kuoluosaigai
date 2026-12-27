import { reasonText } from './budget.js'
import { amount, charge, units } from './money.js'
import { requestId } from './requestId.js'

// A reservation is durable before dispatch. It survives UTC rollover, crashes
// and bot deletion. Only the originating attempt can settle or release it.
export function createSpending(storage, id, budget, now) {
  const limited = !!(budget?.dailyLimit || budget?.monthlyLimit)
  let failed = false
  let reservation = null

  function read() {
    return normalizeUsage(storage.readSpending(id), new Date(now()).toISOString().slice(0, 10))
  }

  function inspect() {
    if (!limited) return {}
    try {
      if (storage.memoryOnly || failed) throw new Error('No durable usage record')
      const totals = read()
      let code
      let resetAt
      if (totals.pending) code = 'unsettled'
      else if (budget.monthlyLimit && totals.monthUnknown) code = 'unknown-month'
      else if (budget.dailyLimit && totals.dayUnknown) code = 'unknown-day'
      else if (budget.monthlyLimit && BigInt(totals.monthUnits) >= units(budget.monthlyLimit)) {
        code = 'monthly'
        const date = new Date(totals.day)
        resetAt = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
      } else if (budget.dailyLimit && BigInt(totals.todayUnits) >= units(budget.dailyLimit)) {
        code = 'daily'
        resetAt = Date.parse(totals.day) + 86400000
      }
      return { totals, code, resetAt, reason: reasonText(code) || undefined }
    } catch {
      return { code: 'storage', reason: reasonText('storage') }
    }
  }

  let rate
  function reserve(prices, estimate) {
    const state = inspect()
    if (!limited || state.reason) return state
    rate = prices || budget
    if (estimate) {
      const predicted = charge(rate, estimate)
      for (const [limit,key] of [['dailyLimit','todayUnits'],['monthlyLimit','monthUnits']]) {
        if (budget[limit] && BigInt(state.totals[key]) + predicted > units(budget[limit])) {
          return { code:'estimate', reason:'预估费用超过剩余额度' }
        }
      }
    }
    try {
      reservation = requestId()
      storage.writeSpending(id, { ...state.totals, pending: reservation })
      if (storage.readSpending(id)?.pending !== reservation) throw new Error('Reservation failed')
      return state
    } catch {
      failed = true
      return { code: 'storage', reason: reasonText('storage') }
    }
  }

  function settle(usage, actualRate) {
    try {
      const totals = read()
      if (reservation) {
        if (totals.pending !== reservation) throw new Error('Unmatched usage')
        delete totals.pending
      }
      if (usage) {
        totals.promptTokens += usage.promptTokens
        totals.completionTokens += usage.completionTokens
        if (budget) {
          const cost = charge(actualRate || rate || budget, usage)
          for (const key of ['today', 'month']) {
            const sum = BigInt(totals[key + 'Units']) + cost
            totals[key + 'Units'] = String(sum)
            totals[key] = amount(sum)
          }
          if (!usage.promptTokens || !usage.completionTokens) {
            totals.dayUnknown = true
            totals.monthUnknown = true
          }
        }
      }
      storage.writeSpending(id, totals)
      reservation = null
      rate = null
      return totals
    } catch {
      failed = true
      return null
    }
  }

  return { inspect, reserve, record: settle, cancel: () => reservation && settle(null) }
}

export function normalizeUsage(old, day) {
  if (old != null && (!/^\d{4}-\d{2}-\d{2}$/.test(old.day) || old.day > day ||
    new Date(old.day).toISOString().slice(0, 10) !== old.day ||
    ![old.today, old.month].every(n => Number.isFinite(n) && n >= 0) ||
    ![old.promptTokens, old.completionTokens].every(n => Number.isSafeInteger(n) && n >= 0) ||
    typeof old.dayUnknown !== 'boolean' || typeof old.monthUnknown !== 'boolean' ||
    ('pending' in old && !/^[0-9a-f]{32}$/.test(old.pending)))) {
    throw new Error('Invalid usage record')
  }
  function restore(key, same) {
    if (!same) return 0n
    const raw = old[key + 'Units']
    // Legacy records accumulated binary floats (e.g. 0.09999999999999999).
    if (raw === undefined) return units(Number(old[key].toPrecision(15)))
    if (typeof raw !== 'string' || !/^\d{1,330}$/.test(raw) || amount(BigInt(raw)) !== old[key]) {
      throw new Error('Inconsistent amount')
    }
    return BigInt(raw)
  }
  const sameDay = old?.day === day
  const sameMonth = old?.day.slice(0, 7) === day.slice(0, 7)
  const today = restore('today', sameDay)
  const month = restore('month', sameMonth)
  return {
    day, today: amount(today), month: amount(month),
    todayUnits: String(today), monthUnits: String(month),
    dayUnknown: sameDay && old.dayUnknown,
    monthUnknown: sameMonth && old.monthUnknown,
    promptTokens: old?.promptTokens ?? 0,
    completionTokens: old?.completionTokens ?? 0,
    ...(old?.pending ? { pending: old.pending } : {}),
  }
}
