import { it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { main } from '../cli.js'
import { acquireLock } from '../lock.js'
import { createFileStateStore } from '../state.js'

let dir, store, output, original
const day = '2026-05-31'
const pending = 'abcd'.repeat(8)
const charged = ['charged', day, '15', '2', '0.00004']
function invoke(args = [], today = day) {
  output = []
  return main(['usage', 'nova', ...args, '--data-dir', dir], {
    print: line => output.push(line), printErr: line => output.push(line),
    now: () => Date.parse(today),
  })
}
async function preview(args, today) {
  expect(await invoke(args, today)).toBe(0)
  expect(output.join()).not.toContain(pending)
  return [...args, '--confirm', output.join().match(/--confirm ([a-f0-9]{20})/)[1]]
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'))
  store = createFileStateStore({ dir })
  original = { pending, day, today: 0.01, month: 0.15, promptTokens: 5, completionTokens: 4,
    dayUnknown: false, monthUnknown: false }
  store.writeSpending('nova', original)
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

it('previews without writes, backs up once and applies the exact billed amount only once', async () => {
  expect(await invoke()).toBe(0)
  expect(output.join()).toContain('未结算')
  const args = await preview(charged)
  expect(store.readSpending('nova')).toEqual(original)
  expect(await invoke(args)).toBe(0)
  const record = store.readSpending('nova')
  expect(record).toMatchObject({ today: 0.01004, month: 0.15004, promptTokens: 20, completionTokens: 6,
    todayUnits: '10040000000000000' })
  expect(record.pending).toBeUndefined()
  expect(await invoke(args)).toBe(1)
  expect(store.readSpending('nova')).toEqual(record)
  const backups = fs.readdirSync(dir).filter(name => name.endsWith('.bak'))
  expect(backups).toHaveLength(1)
  expect(JSON.parse(fs.readFileSync(path.join(dir, backups[0])))).toEqual(original)
})

it('refuses stale confirmations, changed amounts and a live daemon lock', async () => {
  const args = await preview(charged)
  const lock = acquireLock({ dir })
  try { expect(await invoke(args)).toBe(3) } finally { lock.release() }
  expect(await invoke(args, '2026-06-01')).toBe(1)
  expect(await invoke([...args.slice(0, 4), '9', ...args.slice(5)])).toBe(1)
  store.writeSpending('nova', { ...original, promptTokens: 6 })
  expect(await invoke(args)).toBe(1)
  expect(store.readSpending('nova').pending).toBe(pending)
})
it('requires an explicit bill date and does not charge the next month for May', async () => {
  expect(await invoke(['charged', '2026-05-32', '1', '1', '1'])).toBe(1)
  expect(await invoke(['charged', day, '-1', '1', '1'])).toBe(1)
  const now = '2026-06-01'
  expect(await invoke(await preview(charged, now), now)).toBe(0)
  expect(store.readSpending('nova')).toMatchObject({ today: 0, month: 0, day: now, promptTokens: 20 })
})
it('leaves damaged records untouched and preserves unrelated usage warnings when unbilled', async () => {
  const damaged = { ...original, todayUnits: '12' }
  store.writeSpending('nova', damaged)
  expect(await invoke(['unbilled'])).toBe(1)
  expect(store.readSpending('nova')).toEqual(damaged)
  store.writeSpending('nova', { ...original, monthUnknown: true })
  expect(await invoke(await preview(['unbilled']))).toBe(0)
  expect(store.readSpending('nova')).toMatchObject({ monthUnknown: true, month: 0.15, promptTokens: 5 })
})
