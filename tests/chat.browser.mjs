// Serve the production build and use independent browser contexts and real
// WebSockets. Keep the whole exercise on loopback with temporary registries.
import { test } from 'node:test'
import { createServer as createModel } from 'node:http'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createServer as createGateway, connect as connectTcp } from 'node:net'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from '../server/index.js'
import { createBotRunner } from '../packages/bot-core/index.js'
import { loadConfig, validateConfig } from '../packages/bot-daemon/config.js'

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
  const { errors, enter, origin, devicesFile } = await isolatedChat(t, 2)
  const lock = devicesFile + '.lock'
  await mkdir(lock)
  assert.equal((await fetch(origin + '/readyz')).status, 204)
  await utimes(lock, 1, 1)
  assert.equal((await fetch(origin + '/readyz')).status, 503)
  await rm(lock, { recursive: true })
  assert.equal((await fetch(origin + '/readyz')).status, 204)
  await writeFile(devicesFile, '{')
  assert.equal((await fetch(origin + '/readyz')).status, 503)
  await writeFile(devicesFile, JSON.stringify({ version: 1, devices: {} }))
  assert.equal((await fetch(origin + '/readyz')).status, 204)
  const first = await enter(1280)
  await first.locator('.chat__field:enabled').waitFor()
  const second = await enter(390)
  await second.locator('.chat__field:enabled').waitFor()
  await first.getByText('2 online', { exact: false }).first().waitFor()
  const field = second.locator('.chat__field')
  for (const btn of await second.locator('.chat__top button').all()) {
    const box = await btn.boundingBox()
    assert.ok(box.height >= 44 && box.width >= 44)
  }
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

async function isolatedChat(t, roomCap) {
  const root = await mkdtemp(join(tmpdir(), 'kuo-browser-'))
  const server = createServer({
    roomsFile: join(root, 'rooms.log'), devicesFile: join(root, 'devices.json'), roomCap,
  })
  let browser
  t.after(async () => {
    await browser?.close()
    await server.close()
    await rm(root, { recursive: true, force: true })
  })
  const port = await server.start(0, '127.0.0.1')
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  const errors = []
  return {
    browser,
    errors,
    devicesFile: join(root, 'devices.json'),
    origin: 'http://127.0.0.1:' + port,
    url: 'ws://127.0.0.1:' + port,
    enter: (width, room) => enterRoom(browser, errors, port, width, room),
  }
}

test('a browser and bot corroborate the full exchange for a newcomer', { timeout: 45000 }, async t => {
  const { errors, url, enter } = await isolatedChat(t, 3)
  const first = await enter(390)
  await first.locator('.chat__field:enabled').waitFor()
  let calls = 0
  const runner = createBotRunner({
    bot: { id: 'nova', name: 'Nova', persona: 'helper', roomId: 'nebula', chattiness: 50, model: 'stub' },
    provider: { baseUrl: 'https://example.invalid/v1', apiKey: 'stub' },
    wsUrl: url,
    rng: () => 0,
    sleep: async () => {},
    fetchImpl: async () => {
      calls++
      return { ok: true, status: 200, json: async () => ({
        choices: [{ message: { content: '在这里' } }],
        usage: { prompt_tokens: 118, completion_tokens: 13 },
      }) }
    },
  })
  t.after(() => runner.stop())
  runner.start()
  await first.locator('.chat__meta').filter({ hasText: '1 BOT' }).waitFor()
  await first.locator('.chat__field').fill('Nova 在吗')
  await first.locator('.chat__field').press('Enter')
  await first.locator('.chat__body').filter({ hasText: '在这里' }).waitFor()
  const next = await enter(320)
  await next.locator('.chat__history').filter({ hasText: '已补充 2 条' }).waitFor()
  assert.deepEqual(await next.locator('.chat__body').allTextContents(), await first.locator('.chat__body').allTextContents())
  assert.equal(calls, 1)
  assert.deepEqual(errors, [])
})

test('a full private room still allows explicit draft recovery and discard at 320px', { timeout: 45000 }, async t => {
  const { errors, enter } = await isolatedChat(t, 1)
  const page = await enter(320)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) },
      configurable: true,
    })
    document.execCommand = () => false
  })
  await page.getByRole('button', { name: '新建房间并邀请' }).click()
  const row = page.locator('.drawer__row--private')
  await row.locator('.drawer__copy').click()
  const fallback = row.locator('.drawer__manual input')
  const room = await fallback.inputValue()
  assert.match(room, /^[a-z0-9]{6}$/)
  assert.doesNotMatch(await row.innerText(), /COPIED/)
  await page.locator('.drawer__close').click()
  const field = page.locator('.chat__field')
  const text = '仍然留在这个私房里'
  await field.fill(text)
  await page.locator('.chat__btn--rooms').click()
  await page.locator('.drawer__row--public').filter({ hasText: 'AMBER' }).click()
  await page.locator('.chat__chan').filter({ hasText: 'AMBER' }).waitFor()
  const other = await enter(390, room)
  await other.locator('.chat__field:enabled').waitFor()
  await row.locator('.drawer__name').click()
  await page.locator('.drawer__notice').filter({ hasText: 'ROOM FULL' }).waitFor()
  assert.equal(await row.locator('.drawer__name').evaluate(el => el.scrollWidth <= el.clientWidth), true)
  assert.equal(await row.locator('textarea').count(), 0)
  await row.getByText('查看草稿').click()
  assert.equal(await row.locator('textarea').inputValue(), text)
  assert.equal(await row.locator('textarea').isEditable(), false)
  await row.getByText('复制草稿').click()
  await row.getByText('请选中文字手动复制').waitFor()
  await row.getByText('丢弃草稿').click()
  for (const action of await row.locator('.draft button').all()) {
    const box = await action.boundingBox()
    assert.ok(box.width >= 44 && box.height >= 44)
  }
  await row.getByText('取消').click()
  assert.equal(await row.locator('.drawer__remove').isDisabled(), true)
  assert.equal(await field.inputValue(), '')
  assert.equal(await page.evaluate(s => JSON.stringify([localStorage, sessionStorage]).includes(s), text), false)
  await row.getByText('丢弃草稿').click()
  await row.getByText('确认丢弃').click()
  assert.equal(await row.locator('.drawer__remove').isEnabled(), true)
  assert.equal(await row.locator('textarea').count(), 0)
  assert.equal(await page.locator('.chat__body').count(), 0)
  assert.equal(await other.locator('.chat__body').count(), 0)
  assert.deepEqual(errors, [])
})

test('an idle tab preserves the deck and a lease transfer stops the old background bot', { timeout: 45000 }, async t => {
  const { browser, errors, origin } = await isolatedChat(t, 4)
  const context = await browser.newContext({ reducedMotion: 'reduce' })
  context.setDefaultTimeout(8000)
  const config = 'kuoluosaigai:bots:v1'
  const lease = 'kuoluosaigai:bots:lease'
  async function tab() {
    const page = await context.newPage()
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(origin)
    await page.locator('.boot__hint').click()
    return page
  }
  const a = await tab()
  const b = await tab()
  await a.locator('.shell__botdeck').click()
  await a.locator('.deck__name-input').fill('local test')
  await a.locator('.deck__baseurl-input').fill(origin + '/v1')
  await a.locator('.deck__key-input').fill('test-only')
  await a.locator('.deck__prov-add').click()
  await a.locator('.deck__bot-name-input').fill('Nova')
  await a.locator('.deck__provider-select').selectOption({ index: 1 })
  await a.locator('.deck__model-input').fill('mock')
  await a.locator('.deck__room-input').fill('nebula')
  await a.locator('.deck__create').click()
  await a.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.bots.length === 1, config)
  await b.reload()
  await b.locator('.boot__hint').click()
  await b.locator('.shell__botdeck').click()
  await b.locator('.bot-card').waitFor()
  const c = await tab()
  await c.locator('.shell__botdeck').click()
  // count() does not wait for the lazy-loaded deck to mount in a new tab.
  await c.getByRole('dialog', { name: 'BOT DECK' }).waitFor()
  assert.equal(await c.locator('.deck__prov').count(), 1)
  assert.equal(await c.locator('.bot-card').count(), 1)
  await a.locator('.bot-card__start').click()
  await a.getByText('RUNNING', { exact: true }).waitFor()
  await a.locator('.deck__close').click()
  await a.waitForFunction(key => !!JSON.parse(localStorage.getItem(key)).bots[0].nick, config)
  // B predates the first nick assignment. There must be no reload here.
  await b.locator('.bot-card__request-stop').waitFor()
  assert.equal(await b.locator('.bot-card__start').isDisabled(), true)
  assert.equal(await b.locator('.bot-card__remove').isDisabled(), true)
  // Age just the heartbeat to exercise takeover without a minute-long sleep.
  await b.locator('.deck__close').click()
  await b.evaluate(key => {
    const table = JSON.parse(localStorage.getItem(key))
    Object.values(table)[0].ts -= 61000
    localStorage.setItem(key, JSON.stringify(table))
  }, lease)
  await b.locator('.shell__botdeck').click()
  await b.locator('.bot-card__start').click()
  await b.getByText('RUNNING', { exact: true }).waitFor()
  await a.locator('.shell__botdeck').click()
  await a.locator('.bot-card__tabhint').waitFor()
  assert.equal(await a.locator('.bot-card__state').count(), 0)
  assert.equal(await a.locator('.bot-card__start').isDisabled(), true)
  await a.locator('.bot-card__request-stop').click()
  await b.getByText('STOPPED', { exact: true }).waitFor()
  await a.locator('.bot-card__remove').click()
  await a.locator('.bot-card__confirm button').first().press('Escape')
  assert.equal(await a.locator('.bot-card').count(), 1)
  await a.locator('.bot-card__remove').click()
  await a.locator('.bot-card__confirm-remove').click()
  await a.waitForFunction(key => !JSON.parse(localStorage.getItem(key)).bots.length, config)
  assert.equal(await a.evaluate(key => Object.keys(JSON.parse(localStorage.getItem(key))).length, lease), 0)
  assert.deepEqual(errors, [])
})

test('streaming bot holds the shared lock, previews privately and cancels without posting a fragment', { timeout: 40000 }, async t => {
  const { browser, errors, origin, enter } = await isolatedChat(t, 3)
  let calls = 0
  const closed = Promise.withResolvers()
  const model = createModel((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type')
    res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS')
    if (req.method === 'OPTIONS') return res.writeHead(204).end()
    req.resume()
    calls++
    res.on('close', () => closed.resolve())
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"仅供预览"}}]}\n\n')
  })
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  t.after(() => { model.closeAllConnections(); model.close() })
  const peer = await enter(390)
  await peer.locator('.chat__field:enabled').waitFor()
  const panel = await browser.newPage({ reducedMotion: 'reduce' })
  panel.setDefaultTimeout(14000)
  panel.on('pageerror', e => errors.push(e.message))
  await panel.goto(origin)
  await panel.evaluate(baseUrl => localStorage.setItem('kuoluosaigai:bots:v1', JSON.stringify({
    version: 1, providers: [{ id: 'p', name: 'local', apiKey: 'test-only', baseUrl }],
    sharedBudget: { dailyLimit: 1, input: 2, output: 8 },
    bots: [{ id: 'nova', name: 'Nova', persona: 'helper', chattiness: 100, model: 'mock',
      providerId: 'p', roomId: 'nebula', generation: { stream: true } }],
  })), 'http://127.0.0.1:' + model.address().port + '/v1')
  await panel.reload()
  await panel.locator('.boot__hint').click()
  await panel.locator('.shell__botdeck').click()
  await panel.locator('.bot-card__start').click()
  await peer.locator('.chat__meta').filter({ hasText: '1 BOT' }).waitFor()
  await peer.locator('.chat__field').fill('@Nova 你在吗')
  await peer.locator('.chat__field').press('Enter')
  await panel.getByText('仅供预览', { exact: true }).waitFor()
  assert.equal(await panel.evaluate(async () => (await navigator.locks.query()).held.some(l => l.name.endsWith(':pool'))), true)
  await panel.locator('.bot-card__cancel').click()
  await panel.locator('.pool').filter({ hasText: '未结算' }).waitFor()
  await panel.getByText('仅供预览').waitFor({ state: 'hidden' })
  await panel.waitForFunction(async () => !(await navigator.locks.query()).held.some(l => l.name.endsWith(':pool')))
  await closed.promise
  assert.equal(calls, 1)
  assert.equal(await peer.locator('.chat__body').count(), 1)
  assert.equal(await panel.evaluate(() => JSON.stringify(localStorage).includes('仅供预览')), false)
  await panel.locator('.bot-card__stop').click()
  await panel.getByText('核对未结算请求').click()
  await panel.getByLabel('已查证的账单结果').selectOption('unbilled')
  await panel.getByText('预览变更').click()
  await panel.getByText('确认账单无误，备份并结算').click()
  await panel.getByText(/已备份并结算/).waitFor()
  assert.equal(await panel.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kuoluosaigai:usage-backup:v1:_shared:')).length), 1)
  assert.equal(await panel.evaluate(() => JSON.parse(localStorage.getItem('kuoluosaigai:usage:v1:_shared')).pending), undefined)
  assert.deepEqual(errors, [])
})

test('mobile downloads use the actual server, satisfy daemon validation and reject stale budgets', { timeout: 45000 }, async t => {
  const { browser, errors, origin, url } = await isolatedChat(t, 2)
  const ctx = await browser.newContext({ viewport: { width: 320, height: 668 }, reducedMotion: 'reduce' })
  ctx.setDefaultTimeout(10000)
  const key = 'kuoluosaigai:bots:v1'
  const config = {
    version: 1, providers: [{ id: 'p', name: 'local', apiKey: 'not-exported', baseUrl: origin + '/v1' }],
    bots: [{ id: 'nova', name: 'Nova', persona: '', model: 'test', providerId: 'p', roomId: 'nebula' }],
  }
  async function panel(seed) {
    const p = await ctx.newPage()
    p.on('pageerror', e => errors.push(e.message))
    await p.goto(origin)
    if (seed) {
      await p.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [key, config])
      await p.reload()
    }
    await p.locator('.boot__hint').click()
    await p.locator('.shell__botdeck').click()
    return p
  }
  const a = await panel(true)
  const b = await panel(false)
  await a.locator('.deck__export').click()
  await a.getByText(/Nova 请检查性格描述/).waitFor()
  await a.locator('.bot-card__edit-toggle').click()
  await a.locator('.bot-card__persona-input').fill('helper')
  await a.locator('.bot-card__edit input[type=checkbox]').check()
  const fields = a.locator('.bot-card__edit input[type=number]')
  for (const [i, n] of ['0.01', '2', '8', '1', '0.03', '0.5'].entries()) await fields.nth(i).fill(n)
  await a.getByLabel(/周期额度重置后自动恢复/).check()
  await a.locator('.bot-card__generation').click()
  await a.getByLabel('流式预览').check()
  await a.getByLabel('输出 token 上限').fill('120')
  await a.getByText('设置共享预算').click()
  await a.getByLabel('启用本机共享额度').check()
  const limits = a.locator('.pool input[type=number]')
  for (const [i, n] of ['1', '4', '2', '8'].entries()) await limits.nth(i).fill(n)
  await a.getByText('保存共享预算').click()
  for (const selector of ['.bot-card__stop', '.bot-card__remove', '.bot-card__save']) {
    assert.ok((await a.locator(selector).boundingBox()).height >= 44)
  }
  assert.ok(await a.locator('.deck__body').evaluate(el => el.scrollWidth <= el.clientWidth))
  await a.locator('.bot-card__save').click()
  await a.waitForFunction(k => JSON.parse(localStorage.getItem(k)).bots[0].budget?.requests === 1, key)
  let staleDownloads = 0
  b.on('download', () => staleDownloads++)
  await b.locator('.deck__export').click()
  await b.getByText(/未下载旧版本/).waitFor()
  assert.equal(staleDownloads, 0)
  const downloaded = a.waitForEvent('download')
  await a.locator('.deck__export').click()
  const file = await downloaded
  const folder = await mkdtemp(join(tmpdir(), 'kuo-config-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const name = join(folder, 'saigai-bot.config.mjs')
  await file.saveAs(name)
  const original = process.env.KUO_LLM_KEY
  try {
    process.env.KUO_LLM_KEY = 'injected-test-key'
    const result = validateConfig(await loadConfig(name))
    assert.equal(result.ok, true, JSON.stringify(result.errors))
    assert.equal(result.cfg.provider.apiKey, 'injected-test-key')
    assert.equal(result.cfg.serverUrl, url)
    assert.deepEqual(result.cfg.sharedBudget, { dailyLimit: 1, monthlyLimit: 4, input: 2, output: 8 })
    assert.equal(result.cfg.bots[0].generation.stream, true)
    assert.equal(result.cfg.bots[0].generation.maxTokens, 120)
    assert.deepEqual(result.cfg.bots[0].budget, {
      limit: 0.01, input: 2, output: 8, requests: 1, dailyLimit: 0.03, monthlyLimit: 0.5, autoResume: true,
    })
  } finally {
    if (original === undefined) delete process.env.KUO_LLM_KEY
    else process.env.KUO_LLM_KEY = original
  }
  assert.deepEqual(errors, [])
})

async function gatewayFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'kuo-drain-'))
  const files = { roomsFile: join(root, 'rooms.log'), devicesFile: join(root, 'devices.json') }
  const blue = createServer(files)
  const green = createServer(files)
  let target = await blue.start(0, '127.0.0.1')
  const next = await green.start(0, '127.0.0.1')
  // Simulate a cutover that changes routing only for new TCP connections.
  const proxy = createGateway(client => {
    const upstream = connectTcp(target, '127.0.0.1')
    for (const [a, b] of [[client, upstream], [upstream, client]]) {
      a.on('error', () => b.destroy())
      a.on('close', () => b.destroy())
      a.pipe(b)
    }
  })
  let browser
  t.after(async () => {
    await browser?.close()
    proxy.close()
    await Promise.all([blue.close(), green.close()])
    await rm(root, { recursive: true, force: true })
  })
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const port = proxy.address().port
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  const errors = []
  return { browser, errors, port, next, blue, switchSlot: () => { target = next } }
}

test('draining an old slot reunites a private room through the same gateway without sending its draft', { timeout: 45000 }, async t => {
  const { browser, errors, port, next, blue, switchSlot } = await gatewayFixture(t)
  const a = await enterRoom(browser, errors, port, 390)
  await a.getByRole('button', { name: '新建房间并邀请' }).click()
  await a.locator('.drawer__row--private.is-current .drawer__share').click()
  const id = new URL(await a.getByLabel('房间邀请链接').inputValue()).hash.slice(6)
  await a.locator('.drawer__close').click()
  const field = a.locator('.chat__field')
  await field.fill('保留这条草稿')
  assert.equal((await fetch('http://127.0.0.1:' + next + '/readyz')).status, 204)
  switchSlot()
  const b = await enterRoom(browser, errors, port, 320, id)
  await b.locator('.chat__chan').filter({ hasText: id }).waitFor()
  await blue.drain()
  for (const page of [a, b]) await page.locator('.chat__meta').filter({ hasText: '2 online' }).waitFor()
  assert.equal(await field.inputValue(), '保留这条草稿')
  assert.equal(await b.locator('.chat__body').count(), 0)
  await field.press('Enter')
  await b.locator('.chat__body').filter({ hasText: '保留这条草稿' }).waitFor()
  await b.locator('.chat__field').fill('已收到')
  await b.locator('.chat__field').press('Enter')
  // Delivery to the peer and the sender's echo render independently.
  for (const page of [a, b]) {
    const messages = page.locator('.chat__body')
    await messages.filter({ hasText: '已收到' }).waitFor()
    assert.deepEqual((await messages.allTextContents()).map(text => text.trim()),
      ['> 保留这条草稿', '> 已收到'])
  }
  assert.deepEqual(errors, [])
})

test('a lost receipt and a manual resend across a drain do not duplicate a message', { timeout: 45000 }, async t => {
  const { browser, errors, port, blue, switchSlot } = await gatewayFixture(t)
  const a = await browser.newPage({ viewport: { width: 390, height: 740 }, reducedMotion: 'reduce' })
  a.setDefaultTimeout(10000)
  a.on('pageerror', e => errors.push(e.message))
  await a.addInitScript(() => {
    window.dropped = 0
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args)
        this.addEventListener('message', e => {
          const frame = JSON.parse(e.data)
          if (window.dropped >= 2) return
          if (frame.type === 'sent') {
            e.stopImmediatePropagation()
            window.dropped++
          } else if (window.dropped === 1 && frame.type === 'message' && frame.requestId) {
            e.stopImmediatePropagation()
          }
        })
      }
    }
  })
  await a.goto('http://127.0.0.1:' + port + '/#room=nebula')
  await a.locator('.boot__hint').click()
  await a.locator('.gate').click()
  const b = await enterRoom(browser, errors, port, 320)
  const field = a.locator('.chat__field')
  await a.locator('.chat__meta').filter({ hasText: '2 online' }).waitFor()
  for (const [index, text] of ['只丢回执', '回显和回执都丢失'].entries()) {
    await field.fill(text)
    await field.press('Enter')
    await b.locator('.chat__body').filter({ hasText: text }).waitFor()
    await a.waitForFunction(n => window.dropped === n, index + 1)
    if (!index) {
      assert.equal(await field.inputValue(), '')
      assert.equal(await a.locator('.chat__delivery').count(), 0)
      await a.waitForTimeout(1100)
    }
  }
  switchSlot()
  await blue.drain()
  for (const page of [a, b]) await page.locator('.chat__meta').filter({ hasText: '2 online' }).waitFor()
  assert.equal(await field.inputValue(), '回显和回执都丢失')
  await a.getByText(/重发可能重复/).waitFor()
  await field.press('Enter')
  await a.waitForFunction(() => window.dropped === 2 && !document.querySelector('.chat__delivery') &&
    !document.querySelector('.chat__field').value)
  assert.equal(await b.locator('.chat__body').filter({ hasText: '回显和回执都丢失' }).count(), 1)
  assert.deepEqual(errors, [])
})

test('operator controls keep saved room facts local and send only selected sources and media to the model', { timeout: 65000 }, async t => {
  const { browser, errors, origin, enter } = await isolatedChat(t, 3)
  const panel = await browser.newPage({ viewport: { width: 390, height: 840 }, reducedMotion: 'reduce' })
  panel.setDefaultTimeout(16000)
  panel.on('pageerror', e => errors.push(e.message))
  const peer = await enter(390)
  await peer.locator('.chat__field:enabled').waitFor()
  const calls = []
  await panel.route(origin + '/v1/chat/completions', async route => {
    calls.push(route.request().postDataJSON())
    await route.fulfill({ json: { choices: [{ message: { content: '九点去西湖' } }],
      usage: { prompt_tokens: 20, completion_tokens: 5 } } })
  })
  await panel.route('https://zh.wikipedia.org/**', async route => {
    await route.fulfill({ headers: { 'Access-Control-Allow-Origin': origin },
      json: { query: { search: [{ pageid: 123, title: '杭州', snippet: '景点资料' }] } } })
  })
  await panel.goto(origin)
  await panel.evaluate(baseUrl => localStorage.setItem('kuoluosaigai:bots:v1', JSON.stringify({
    version: 1, providers: [{ id: 'p', name: 'local', apiKey: 'fake', baseUrl }],
    bots: [{ id: 'nova', name: 'Nova', persona: 'helper', model: 'mock', chattiness: 100,
      roomId: 'nebula', providerId: 'p', generation: { advancedModel: 'vision', knowledge: '西湖集合在东门' } }],
  })), origin + '/v1')
  async function open() {
    await panel.reload()
    await panel.locator('.boot__hint').click()
    await panel.locator('.shell__botdeck').click()
    await panel.locator('.bot-card__start').click()
    await panel.locator('.studio').waitFor()
  }
  await open()
  await panel.getByText(/本房记忆 ·/).click()
  await panel.getByLabel('手动保存的本房资料').fill('在长椅集合')
  await panel.getByText('确认保存到本机').click()
  await panel.getByText('在长椅集合', { exact: true }).waitFor()
  await panel.locator('.bot-card__stop').click()
  await open()
  await panel.getByText(/本房记忆 ·/).click()
  await panel.getByText('在长椅集合', { exact: true }).waitFor()
  await peer.locator('.chat__field').fill('@Nova 西湖几点见？')
  await peer.locator('.chat__field').press('Enter')
  await peer.locator('.chat__body').filter({ hasText: '九点去西湖' }).waitFor({ timeout: 20000 })
  assert.equal(calls[0].model, 'mock')
  assert.ok(JSON.stringify(calls[0]).includes('在长椅集合'))
  assert.ok(JSON.stringify(calls[0]).includes('西湖集合在东门'))
  await peer.locator('.chat__target').waitFor()
  await panel.getByText('评价最近一次已送达的回复').click()
  await peer.getByText('评价回复', {exact:true}).click()
  await peer.getByText('有用',{exact:true}).click()
  await panel.getByText(/房间反馈 · 有用 1/).waitFor()
  await panel.getByText('有用', { exact: true }).click()
  await panel.getByText(/已标记有用/).waitFor()
  await panel.getByText('删除资料').click()
  await panel.getByText('在长椅集合', { exact: true }).waitFor({ state: 'hidden' })
  await panel.locator('.bot-card__stop').click()
  await panel.locator('.bot-card__start').click()
  await panel.getByText('资料检索与图片、语音提问').click()
  await panel.getByLabel('检索词').fill('杭州')
  await panel.getByText('联网检索').click()
  await panel.getByLabel(/杭州 · 景点资料/).check()
  await panel.getByLabel('给机器人的问题').fill('介绍这张图')
  await panel.locator('.studio input[type=file]').setInputFiles(['one','two'].map(name=>({
    name:name+'.png',mimeType:'image/png',buffer:Buffer.from('synthetic-media'),
  })))
  assert.equal(await panel.locator('.studio img').count(),2)
  await panel.getByText(/调用模型并发布到/).click()
  await peer.locator('.chat__body').filter({ hasText: 'https://zh.wikipedia.org/?curid=123' }).waitFor()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].model, 'vision')
  const parts = calls[1].messages.at(-1).content
  assert.ok(parts[0].text.includes('景点资料'))
  assert.ok(parts[1].image_url.url.startsWith('data:image/png;base64,'))
  assert.equal(parts.length,3)
  await panel.getByText('评价最近一次已送达的回复').click()
  assert.ok(await panel.getByText('重新生成并发到房间').isDisabled())
  assert.ok(!JSON.stringify(calls[1]).includes('在长椅集合'))
  assert.equal(await panel.evaluate(() => JSON.stringify(localStorage).includes('data:image')), false)
  assert.equal(await peer.locator('.chat__body').filter({ hasText: 'data:image' }).count(), 0)
  assert.deepEqual(errors, [])
})

test('PDF worker imports text locally and editing stays a draft until saved', {timeout:60000},async t=>{
  const {browser,origin,errors}=await isolatedChat(t,2)
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'})
  page.setDefaultTimeout(18000)
  await page.setContent('<div style="height:30px;background:black"></div>')
  const empty=await page.pdf()
  await page.setContent('<p>Station meeting at 9AM</p>')
  const buffer=await page.pdf()
  await page.goto(origin)
  await page.evaluate(baseUrl=>localStorage.setItem('kuoluosaigai:bots:v1', JSON.stringify({
    version:1,providers:[{id:'p',name:'test',apiKey:'test',baseUrl}],
    bots:[{id:'nova',name:'Nova',persona:'helper',model:'mock',roomId:'nebula',providerId:'p'}],
  })),origin+'/v1')
  await page.reload()
  await page.locator('.boot__hint').click()
  await page.locator('.shell__botdeck').click()
  await page.locator('.bot-card__edit-toggle').click()
  await page.locator('.bot-card__generation').click()
  await page.getByLabel('回应模式').selectOption('fast')
  await page.getByText(/知识库与文档 ·/).click()
  await page.locator('.generation-settings input[type=file]').setInputFiles({name:'blank.pdf',mimeType:'application/pdf',buffer:empty})
  await page.getByText(/没有可提取的文字/).waitFor()
  assert.equal(await page.getByLabel(/知识库（/).inputValue(),'')
  await page.locator('.generation-settings input[type=file]').setInputFiles({name:'guide.pdf',mimeType:'application/pdf',buffer})
  await page.getByText('已读入草稿，请检查后保存').waitFor()
  assert.match(await page.getByLabel(/知识库（/).inputValue(),/【第 1 页】Station meeting at 9AM/)
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('Station meeting')),false)
  await page.locator('.bot-card__save').click()
  await page.waitForFunction(()=>JSON.stringify(localStorage).includes('Station meeting'))
  assert.deepEqual(errors,[])
})

test('opted-in preview and stop control belong to the original sender only', {timeout:40000},async t=>{
  const {browser,errors,origin,enter}=await isolatedChat(t,4)
  const model=createModel((req,res)=>{
    res.setHeader('Access-Control-Allow-Origin',origin)
    res.setHeader('Access-Control-Allow-Headers','authorization,content-type')
    res.setHeader('Access-Control-Allow-Methods','POST,OPTIONS')
    if(req.method==='OPTIONS') return res.writeHead(204).end()
    req.resume()
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.write('data: {"choices":[{"delta":{"content":"未完成的草稿"}}]}\n\n')
  })
  await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
  t.after(()=>{model.closeAllConnections();model.close()})
  const sender=await enter(390), observer=await enter(320)
  const owner=await browser.newPage({reducedMotion:'reduce'})
  owner.setDefaultTimeout(12000)
  owner.on('pageerror',e=>errors.push(e.message))
  await owner.goto(origin)
  await owner.evaluate(baseUrl=>localStorage.setItem('kuoluosaigai:bots:v1',JSON.stringify({
    version:1,providers:[{id:'p',name:'local',apiKey:'fake',baseUrl}],
    bots:[{id:'nova',name:'Nova',persona:'helper',chattiness:100,model:'mock',providerId:'p',
      roomId:'nebula',generation:{stream:true,shareDraft:true}}]
  })),'http://127.0.0.1:'+model.address().port+'/v1')
  await owner.reload()
  await owner.locator('.boot__hint').click()
  await owner.locator('.shell__botdeck').click()
  await owner.locator('.bot-card__start').click()
  await sender.locator('.chat__meta').filter({hasText:'1 BOT'}).waitFor()
  await sender.locator('.chat__field').fill('@Nova 请详细解释一下')
  await sender.locator('.chat__field').press('Enter')
  await sender.locator('.chat__preview').filter({hasText:'未完成的草稿'}).waitFor()
  await observer.locator('.chat__body').first().waitFor()
  assert.equal(await observer.locator('.chat__preview').count(),0)
  assert.equal(await observer.getByText('停止回复').count(),0)
  await observer.locator('.chat__field').fill('@Nova 请解释第二个问题')
  await observer.locator('.chat__field').press('Enter')
  await observer.getByText(/排队中/).waitFor()
  await sender.getByText('停止回复').click()
  await sender.getByText(/已取消/).waitFor()
  await observer.locator('.chat__preview').filter({hasText:'未完成的草稿'}).waitFor()
  await observer.getByText('停止回复').click()
  await observer.getByText(/已取消/).waitFor()
  await owner.locator('.bot-card__cancel').waitFor({state:'hidden'})
  assert.equal(await observer.locator('.chat__body').count(),2)
  assert.deepEqual(errors,[])
})

test('operator previews destinations, attaches only approved results and can forget files', {timeout:45000},async t=>{
  const {browser,errors,origin,enter}=await isolatedChat(t,3)
  const peer=await enter(390)
  const panel=await browser.newPage({viewport:{width:390,height:850},reducedMotion:'reduce'})
  panel.setDefaultTimeout(12000)
  panel.on('pageerror',e=>errors.push(e.message))
  const calls=[]
  await panel.route(origin+'/v1/chat/completions',async route=>{
    calls.push(route.request().postDataJSON())
    await route.fulfill({json:{choices:[{message:{content:'合计 10 元'}}],usage:{prompt_tokens:20,completion_tokens:5}}})
  })
  await panel.goto(origin)
  await panel.evaluate(baseUrl=>localStorage.setItem('kuoluosaigai:bots:v1',JSON.stringify({
    version:1,providers:[{id:'p',name:'local',apiKey:'fake',baseUrl}],
    bots:[{id:'nova',name:'Nova',persona:'helper',chattiness:100,model:'mock',providerId:'p',roomId:'nebula'}]
  })),origin+'/v1')
  await panel.reload()
  await panel.locator('.boot__hint').click()
  await panel.locator('.shell__botdeck').click()
  await panel.locator('.bot-card__start').click()
  await panel.getByText('资料检索与图片、语音提问').click()
  await panel.getByText(/授权工具 ·/).click()
  await panel.getByLabel('算式').fill('2*5')
  await panel.getByText('允许本次运行').click()
  await panel.getByText('2*5 = 10',{exact:true}).waitFor()
  assert.equal(calls.length,0)
  await panel.getByLabel(/本次提问附上工具结果/).check()
  await panel.getByLabel('给机器人的问题').fill('合计多少？')
  await panel.locator('.studio input[type=file]').setInputFiles({name:'sale.csv',mimeType:'text/csv',buffer:Buffer.from('价格,数量\n2,5')})
  await panel.getByLabel(/临时保留本次文件/).check()
  assert.match(await panel.locator('.outbound').innerText(),/127\.0\.0\.1/)
  await panel.getByText(/调用模型并发布到/).click()
  await peer.locator('.chat__body').filter({hasText:'合计 10 元'}).waitFor()
  const body=JSON.stringify(calls[0])
  assert.ok(body.includes('2*5 = 10') && body.includes('【行 2】2 | 5'))
  await panel.getByText('移除文件').waitFor()
  await panel.getByLabel(/引用上面选中/).check()
  await panel.getByLabel('给机器人的问题').fill('再说一次')
  await panel.waitForTimeout(8200) // The public eight-second minimum gap applies to follow-ups.
  await panel.getByText(/调用模型并发布到/).click()
  await peer.locator('.chat__body').nth(1).waitFor()
  const second=JSON.stringify(calls[1])
  assert.ok(second.includes('【行 2】2 | 5') && second.includes('上次的公开回答') && !second.includes('2*5 = 10'))
  await panel.getByText('移除文件').click()
  assert.equal(await panel.locator('.studio input[type=file]').evaluate(el=>el.files.length),0)
  assert.equal(await panel.evaluate(()=>JSON.stringify(localStorage).includes('价格,数量')),false)
  assert.deepEqual(errors,[])
})
