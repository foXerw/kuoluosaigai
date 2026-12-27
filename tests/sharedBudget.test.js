import { describe, expect, it, vi } from 'vitest'
import { createSharedBudget, validSharedBudget } from '../packages/bot-core/sharedBudget.js'

const settings = () => ({ dailyLimit: 0.01, monthlyLimit: 0.02, input: 2, output: 8 })
const usage = { promptTokens: 1000, completionTokens: 1000 }
function memory() {
  const rows = new Map()
  return {
    readSpending: id => structuredClone(rows.get(id)),
    writeSpending: (id, data) => rows.set(id, structuredClone(data)),
  }
}
async function request(ledger) {
  expect(ledger.reserve().reason).toBeUndefined()
  return { ...usage, text: 'never stored' }
}

describe('shared bot budget', () => {
  it('serializes concurrent dispatch and keeps UTC period totals after restart', async () => {
    const storage = memory()
    let time = Date.UTC(2026, 4, 30)
    const opts = { storage, settings, now: () => time }
    const pool = createSharedBudget(opts)
    const send = vi.fn(request)
    const results = await Promise.allSettled([pool.run(null, send), pool.run(null, send)])
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(send).toHaveBeenCalledTimes(1)
    expect(storage.readSpending('_shared')).not.toHaveProperty('text')
    const restart = createSharedBudget(opts)
    expect(restart.inspect()).toMatchObject({ code: 'daily', today: 0.01, month: 0.01 })
    time += 86400000
    await restart.run(null, send)
    expect(pool.inspect()).toMatchObject({ code: 'monthly', month: 0.02 })
    time += 86400000
    expect(pool.inspect()).toMatchObject({ code: null, today: 0, month: 0 })
  })
  it('uses bot prices, releases explicit HTTP rejections and settles invalid but billed replies', async () => {
    const pool = createSharedBudget({ storage: memory(), settings })
    await expect(pool.run(null, async l => {
      l.reserve()
      l.cancel()
      throw Error('429')
    })).rejects.toThrow('429')
    await expect(pool.run({ input: 4, output: 7 }, async l => {
      l.reserve()
      throw Object.assign(Error('empty'), { usage })
    })).rejects.toThrow('empty')
    expect(pool.inspect()).toMatchObject({ code: 'daily', today: 0.011 })
  })
  it('blocks peers after cancellation with unknown cost, even on restart', async () => {
    const storage = memory()
    const pool = createSharedBudget({ storage, settings })
    await expect(pool.run(null, async l => {
      l.reserve()
      expect(pool.inspect().code).toBe('busy')
      throw Error('abort')
    })).rejects.toThrow('abort')
    expect(pool.inspect().code).toBe('unsettled')
    await expect(createSharedBudget({ storage, settings }).run(null, request)).rejects.toThrow('paused')
  })
  it('requires a limit, positive prices and safe durable storage', async () => {
    for (const cfg of [{}, { input: 1, output: 2 }, { ...settings(), output: -1 }, { ...settings(), extra: 1 }]) {
      expect(validSharedBudget(cfg)).toBe(false)
    }
    for (const storage of [{ sharedUnavailable: true }, { memoryOnly: true }]) {
      const pool = createSharedBudget({ storage, settings })
      expect(pool.inspect().code).toBe('storage')
      await expect(pool.run(null, request)).rejects.toThrow()
    }
  })
})
