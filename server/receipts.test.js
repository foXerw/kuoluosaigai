import { it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createReceipts } from './receipts.js'

it('hands off only expiring digests to an already live slot, preserving the original deadline', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipts-'))
  try {
    let now = Date.now()
    const file = path.join(dir, 'handoff')
    const blue = createReceipts(file, () => now)
    const green = createReceipts(file, () => now)
    blue.add('amber/request-one')
    expect(fs.existsSync(file)).toBe(false)
    blue.publish()
    expect(fs.readFileSync(file, 'utf8')).not.toMatch(/amber|request-one/)
    expect(green.has('amber/request-one', true)).toBe(true)
    expect(green.has('nebula/request-one', true)).toBe(false)
    now += 100000
    green.publish()
    now += 21000
    expect(createReceipts(file, () => now).has('amber/request-one', true)).toBe(false)
    now += 121000
    green.sweep()
    expect(fs.existsSync(file)).toBe(false)
    fs.writeFileSync(file, 'broken')
    expect(green.has('amber/request-two', true)).toBe(false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
