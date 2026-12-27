import { expect, it } from 'vitest'
import { createSpending } from '../packages/bot-core/spending.js'
import { validBudget, nearLimit, estimatedCost, budgetStatus } from 'kuoluosaigai-bot-core'

const budget = { input: 2, output: 8, limit: 1, requests: 100, dailyLimit: 0.1 }
const day = '2026-01-01'
const now = () => Date.parse(day)

it('reads old floating point ledgers conservatively and warns at exactly eighty percent', () => {
  const record = { day, today: 0.09999999999999999, month: 0.09999999999999999,
    promptTokens: 10000, completionTokens: 10000, dayUnknown: false, monthUnknown: false }
  const tracker = createSpending({ readSpending: () => record }, 'nova', budget, now)
  expect(tracker.inspect().code).toBe('daily')
  expect(nearLimit(0.08, 0.1)).toBe(true)
  expect(nearLimit(0.079999, 0.1)).toBe(false)
  expect(validBudget({ ...budget, autoResume: 'false' })).toBe(false)
  expect(validBudget({ limit: 1, input: 2, output: 8, requests: 5, autoResume: true })).toBe(false)
})

it('preserves fractional rates through JSON and rejects inconsistent exact totals', () => {
  let data
  const storage = {
    readSpending: () => data && JSON.parse(data),
    writeSpending: (_id, record) => { data = JSON.stringify(record) },
  }
  const tiny = { ...budget, input: 1e-9, output: 0, dailyLimit: 1e-14 }
  const usage = { promptTokens: 1, completionTokens: 1 }
  expect(estimatedCost(tiny, usage)).toBe(1e-15)
  for (let i = 0; i < 10; i++) {
    const tracker = createSpending(storage, 'nova', tiny, now)
    expect(tracker.reserve().reason).toBeUndefined()
    tracker.record(usage)
  }
  const next = createSpending(storage, 'nova', tiny, now)
  expect(next.reserve().code).toBe('daily')
  storage.writeSpending('nova', { ...storage.readSpending(), today: 0 })
  expect(next.reserve().code).toBe('storage')
})

it('keeps free text, ledger identifiers and provider details out of remote health data', () => {
  const rt = { lastSuccessAt: 123, lastLatencyMs: 6, consecutiveFailures: 2, error: 'secret',
    spending: { pending: 'secret', today: 0, month: 0 }, lastErrorKind: 'secret', reasonCode: 'secret' }
  const status = budgetStatus({ rt, budget })
  expect(status).toMatchObject({ lastSuccessAt: 123, lastLatencyMs: 6, consecutiveFailures: 2 })
  expect(JSON.stringify(status)).not.toContain('secret')
})

it('refreshes idle display totals at UTC boundaries without erasing uncertain charges', () => {
  const spending = { day: '2026-05-30', today: 2, month: 5, pending: 'private' }
  const bot = { rt: { spending, reasonCode: 'unsettled' } }
  expect(budgetStatus(bot, Date.parse('2026-05-31')).spending).toEqual({ today: 0, month: 5 })
  expect(budgetStatus(bot, Date.parse('2026-06-01'))).toMatchObject({
    spending: { today: 0, month: 0 }, reasonCode: 'unsettled',
  })
  expect(spending).toEqual({ day: '2026-05-30', today: 2, month: 5, pending: 'private' })
})
