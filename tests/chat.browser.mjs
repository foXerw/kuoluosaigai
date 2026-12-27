// Serve the production build and use independent browser contexts and real
// WebSockets. Keep the whole exercise on loopback with temporary registries.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from '../server/index.js'

async function enterRoom(browser, errors, port, width, room = 'nebula') {
  const page = await browser.newPage({ viewport: { width, height: 840 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(8000)
  page.on('pageerror', e => errors.push(e.message))
  await page.routeWebSocket(url => url.host !== '127.0.0.1:' + port, socket => socket.close())
  await page.goto('http://127.0.0.1:' + port + '/#room=' + room)
  await page.locator('.boot__hint').click()
  await page.locator('.gate').click()
  return page
}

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
  const enter = width => enterRoom(browser, errors, port, width)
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

test('a new private invite works on an already running second slot and drafts survive restart', { timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kuo-slots-'))
  const options = { roomsFile: join(root, 'rooms.log'), devicesFile: join(root, 'devices.json') }
  const servers = new Set()
  async function start(port = 0) {
    const server = createServer(options)
    servers.add(server)
    return { server, port: await server.start(port, '127.0.0.1') }
  }
  let browser
  t.after(async () => {
    await browser?.close()
    await Promise.all([...servers].map(server => server.close()))
    await rm(root, { recursive: true, force: true })
  })
  const blue = await start()
  const green = await start()
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  const errors = []
  const host = await enterRoom(browser, errors, blue.port, 1280)
  await host.getByRole('button', { name: '新建房间并邀请' }).click()
  const row = host.locator('.drawer__row--private.is-current')
  await row.locator('.drawer__share').click()
  const invite = await host.getByLabel('房间邀请链接').inputValue()
  const room = new URL(invite).hash.slice('#room='.length)
  assert.match(room, /^[a-z0-9]{6}$/)
  const mobile = await enterRoom(browser, errors, green.port, 320, room)
  const field = mobile.locator('.chat__field')
  await mobile.locator('.chat__field:enabled').waitFor()
  await mobile.locator('.chat__chan').filter({ hasText: room }).waitFor()
  assert.equal(new URL(mobile.url()).hash, '')
  assert.equal(await mobile.locator('.chat__input').evaluate(el => el.scrollWidth <= el.clientWidth), true)
  await field.fill('切流后保留这个草稿')
  await mobile.locator('.chat__btn--rooms').click()
  assert.equal(await mobile.locator('.drawer__remove').isDisabled(), true)
  await mobile.locator('.drawer__close').click()
  await green.server.close()
  servers.delete(green.server)
  await mobile.locator('.chat__field:disabled').waitFor()
  await start(green.port)
  await mobile.locator('.chat__field:enabled').waitFor()
  assert.equal(await field.inputValue(), '切流后保留这个草稿')
  assert.equal(await mobile.locator('.chat__body').count(), 0)
  await mobile.getByRole('button', { name: '发送', exact: true }).click()
  await mobile.locator('.chat__body').filter({ hasText: '切流后保留这个草稿' }).waitFor()
  await mobile.getByText('等待确认…').waitFor({ state: 'hidden' })
  assert.equal(await field.inputValue(), '')
  assert.equal(await mobile.locator('.chat__body').count(), 1)
  assert.deepEqual(errors, [])
})
