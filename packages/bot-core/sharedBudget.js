import { createSpending } from './spending.js'
import { validBudget, periodAmounts } from './budget.js'

// Underscore is outside the daemon's bot ID alphabet. All bots in a single
// data directory (or browser origin) share the same fixed-point ledger.
const pool = '_shared'
export function validSharedBudget(value) {
  return !!value && typeof value === 'object' && (value.dailyLimit != null || value.monthlyLimit != null) &&
    Object.keys(value).every(key => ['dailyLimit', 'monthlyLimit', 'input', 'output'].includes(key)) &&
    validBudget({ ...value, limit: 1, requests: 1 })
}

export function createSharedBudget({ storage, settings, now = Date.now, changed }) {
  let queue = Promise.resolve()
  let active = false
  function inspect() {
    const config = settings()
    if (config == null) return null
    if (!validSharedBudget(config) || storage.sharedUnavailable) return { code: 'storage' }
    const state = createSpending(storage, pool, config, now).inspect()
    return {
      ...periodAmounts(state.totals, now()),
      dailyLimit: config.dailyLimit, monthlyLimit: config.monthlyLimit,
      code: active && state.code === 'unsettled' ? 'busy' : state.code || null,
    }
  }

  // Hold the lock through the response and settlement, not merely during the
  // initial read. A later bot never sees headroom already used by a peer.
  function run(prices, task) {
    if (settings() == null) return task(null)
    const work = async () => {
      const config = settings()
      if (!config || !validSharedBudget(config) || storage.sharedUnavailable) {
        changed?.()
        throw new Error('Shared budget unavailable')
      }
      const ledger = createSpending(storage, pool, {
        ...config, input: prices?.input ?? config.input, output: prices?.output ?? config.output,
      }, now)
      const initial = ledger.inspect()
      if (initial.reason) {
        changed?.()
        throw new Error('Shared budget paused')
      }
      active = true
      try {
        let result
        try { result = await task(ledger) } catch (error) {
          if (error.usage) ledger.record(error.usage)
          throw error
        }
        ledger.record(result)
        return result
      } finally {
        active = false
        changed?.()
      }
    }
    const next = () => storage.withSharedLock ? storage.withSharedLock(work) : work()
    const result = queue.then(next)
    queue = result.catch(() => {})
    return result
  }
  return { run, inspect }
}
