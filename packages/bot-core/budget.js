import { RHYTHM_DEFAULTS } from './rhythm.js'

// Per runner, in the same currency as the supplied per-million rates.
export function validBudget(b) {
  return b && Object.keys(b).every(k => ['limit', 'input', 'output', 'requests', 'dailyLimit', 'monthlyLimit'].includes(k)) &&
    Number.isSafeInteger(b.requests) && b.requests > 0 &&
    ['dailyLimit', 'monthlyLimit'].every(k => !(k in b) || (Number.isFinite(b[k]) && b[k] > 0)) &&
    [b.limit, b.input, b.output].every(n => Number.isFinite(n) && n >= 0) &&
    b.limit > 0 && (b.input > 0 || b.output > 0)
}

export function estimatedCost(b, session) {
  return (session.promptTokens * b.input + session.completionTokens * b.output) / 1e6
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
    spending: rt.spending ? { today: rt.spending.today, month: rt.spending.month } : null,
    lastErrorKind: rt.lastErrorKind ?? null,
    pending: hourlyCap !== configured ||
      ['limit', 'input', 'output', 'requests', 'dailyLimit', 'monthlyLimit'].some(k => active?.[k] !== budget?.[k]),
  }
}
