// Serve the production build and use independent browser contexts and real
// WebSockets. Keep the whole exercise on loopback with temporary registries.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from '../server/index.js'

test('production chat handles delivery, full rooms and private drafts across a switch', { timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kuo-browser-'))
  const server = createServer({
    roomsFile: join(root, 'rooms.log'), devicesFile: join(root, 'devices.json'), roomCap: 2,
  })
  const port = await server.start(0, '127.0.0.1')
  const origin = 'http://127.0.0.1:' + port
  let browser
  t.after(async () => {
    await browser?.close()
    await server.close()
    await rm(root, { recursive: true, force: true })
  })
  assert.equal((await fetch(origin + '/readyz')).status, 204)
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  const errors = []
  async function enter(width) {
    const page = await browser.newPage({ viewport: { width, height: 840 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(8000)
    page.on('pageerror', e => errors.push(e.message))
    await page.routeWebSocket(url => url.host !== '127.0.0.1:' + port, socket => socket.close())
    await page.goto(origin + '/#room=nebula')
    await page.locator('.boot__hint').click()
    await page.locator('.gate').click()
    return page
  }
  const first = await enter(1280)
  await first.locator('.chat__field:enabled').waitFor()
  const second = await enter(390)
  await second.locator('.chat__field:enabled').waitFor()
  await first.getByText('2 online', { exact: false }).first().waitFor()
  const field = second.locator('.chat__field')
  await field.fill('sender to peer')
  await field.press('Enter')
  await first.locator('.chat__body').filter({ hasText: 'sender to peer' }).waitFor()
  await second.getByText('等待确认…').waitFor({ state: 'hidden' })
  const third = await enter(390)
  await third.getByRole('alert').filter({ hasText: 'ROOM FULL' }).waitFor()
  assert.equal(await third.locator('.chat__field').isDisabled(), true)
  await field.fill('unsent draft')
  await second.locator('.chat__btn--rooms').click()
  await second.locator('.drawer__row--public').filter({ hasText: 'AMBER' }).click()
  await second.locator('.chat__chan').filter({ hasText: 'AMBER' }).waitFor()
  assert.equal(await field.inputValue(), '')
  await second.locator('.drawer__row--public').filter({ hasText: 'NEBULA · 草稿' }).waitFor()
  await third.getByRole('button', { name: '重新加入' }).click()
  await third.locator('.chat__field:enabled').waitFor()
  await third.close()
  await first.getByText('1 online', { exact: false }).first().waitFor()
  await second.locator('.drawer__row--public').filter({ hasText: 'NEBULA' }).click()
  await second.locator('.chat__chan').filter({ hasText: 'NEBULA' }).waitFor()
  assert.equal(await field.inputValue(), 'unsent draft')
  assert.equal(await first.getByText('unsent draft', { exact: false }).count(), 0)
  assert.deepEqual(errors, [])
})
