import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFileStateStore } from '../state.js'
import { createDaemonHost } from '../host.js'

const T1 = 'a'.repeat(64)
const T2 = 'b'.repeat(64)
const ID1 = '1111111111111111'
const ID2 = '2222222222222222'

const cfg = {
  name: 'lab-vm',
  serverUrl: 'wss://chat.example',
  provider: { baseUrl: 'https://api.example/v1', apiKey: 'sk-1234567890abcdef', model: 'm' },
  bots: [{ id: 'lixiao', name: '小李', persona: 'p', room: 'nebula', chattiness: 50, temperature: 0.9 }],
}

function fakeRunner() {
  return {
    start() {}, stop() {}, switchRoom() {}, clearBuffer() {},
    getBuffer() { return [] }, idleEligible() { return false }, idleRoll() { return false }, pokeIdle() {},
  }
}

let dir
let host
let link
let captured
let identity

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuo-host-p3b-'))
  captured = null
  link = {
    start: vi.fn(),
    stop: vi.fn(),
    pushState: vi.fn(() => true),
    paired: vi.fn(() => false),
    status: vi.fn(() => 'open'),
    requestPair: vi.fn(async () => ({ code: 'ABC234', expiresMs: 60000 })),
    rotate: vi.fn(async () => ({ deviceId: ID2 })),
    setToken: vi.fn(),
  }
  identity = {
    token: vi.fn(() => T1),
    deviceId: vi.fn(() => ID1),
    rotate: vi.fn(() => ({ token: T2, deviceId: ID2 })),
    setToken: vi.fn(),
  }
})

afterEach(() => {
  if (host) host.shutdown()
  host = null
  fs.rmSync(dir, { recursive: true, force: true })
})

function makeHost(extra = {}) {
  const store = createFileStateStore({ dir })
  host = createDaemonHost({
    cfg,
    store,
    logger: { info() {}, warn() {}, error() {} },
    WebSocketImpl: function NoWS() { throw new Error('no real ws') },
    sleep: async () => {},
    createRunner: () => fakeRunner(),
    createIdentity: () => identity,
    createLink: (o) => { captured = o; return link },
    statePushMs: 1e9,
    ...extra,
  })
  return { host, store }
}

describe('host P3b 设备链路', () => {
  it('boot：meta.deviceId 派生、link 用 token/name/url 启动', async () => {
    makeHost()
    await host.boot()
    expect(host.snapshot().meta.deviceId).toBe(ID1)
    expect(host.snapshot().meta.paired).toBe(false)
    expect(link.start).toHaveBeenCalledTimes(1)
    expect(captured).toMatchObject({ url: 'wss://chat.example', token: T1, name: 'lab-vm' })
  })

  it('paired 后推送 dev-state：含 keyHint、不含完整 key', async () => {
    makeHost()
    await host.boot()
    link.paired.mockReturnValue(true)
    captured.onPaired({ deviceId: ID1 })
    expect(link.pushState).toHaveBeenCalled()
    const state = link.pushState.mock.calls[0][0]
    expect(JSON.stringify(state)).not.toContain('sk-1234567890abcdef')
    expect(state.providers[0].keyHint).toBe('****cdef')
    expect(state.bots[0]).toMatchObject({ id: 'lixiao', room: 'nebula' })
  })

  it('pair 透传 requestPair；revoke 成功先落新 token 再发帧', async () => {
    makeHost()
    await host.boot()
    await expect(host.pair()).resolves.toEqual({ code: 'ABC234', expiresMs: 60000 })
    expect(link.requestPair).toHaveBeenCalledTimes(1)

    await expect(host.revokeAll()).resolves.toEqual({ deviceId: ID2 })
    expect(identity.rotate).toHaveBeenCalledTimes(1)
    expect(link.setToken).toHaveBeenCalledWith(T2)
    expect(link.rotate).toHaveBeenCalledWith(T2)
    expect(identity.setToken).not.toHaveBeenCalled()
  })

  it('revoke 被服务端明确拒绝：本地 token 回滚', async () => {
    makeHost()
    await host.boot()
    const err = Object.assign(new Error('revoke rejected'), { code: 'rejected' })
    link.rotate.mockRejectedValueOnce(err)
    await expect(host.revokeAll()).rejects.toThrow(/revoke/)
    expect(identity.setToken).toHaveBeenCalledWith(T1)
    expect(link.setToken).toHaveBeenLastCalledWith(T1)
  })

  it('revoke 超时（结果不确定）：保留新 token，不回滚到可能已被墓碑化的旧 token', async () => {
    makeHost()
    await host.boot()
    const err = Object.assign(new Error('revoke timeout'), { code: 'timeout' })
    link.rotate.mockRejectedValueOnce(err)
    await expect(host.revokeAll()).rejects.toThrow(/timeout/)
    expect(identity.setToken).not.toHaveBeenCalled()
    expect(link.setToken).toHaveBeenLastCalledWith(T2)
  })

  it('shutdown 停 link', async () => {
    makeHost()
    await host.boot()
    host.shutdown()
    expect(link.stop).toHaveBeenCalledTimes(1)
    host = null
  })

  it('dev-state 周期推送；shutdown 后定时器不再触发', async () => {
    vi.useFakeTimers()
    try {
      makeHost({ statePushMs: 1000 })
      await host.boot()
      link.paired.mockReturnValue(true)
      const before = link.pushState.mock.calls.length
      await vi.advanceTimersByTimeAsync(1000)
      const during = link.pushState.mock.calls.length
      expect(during).toBeGreaterThan(before)
      host.shutdown()
      host = null
      await vi.advanceTimersByTimeAsync(5000)
      expect(link.pushState.mock.calls.length).toBe(during)
    } finally {
      vi.useRealTimers()
    }
  })

  it('远端 bot.update 后 dev-state 立即反映 deck 新值（C1 回归）', async () => {
    makeHost()
    await host.boot()
    link.paired.mockReturnValue(true)
    const res = captured.onCommand({
      id: 'c1',
      cmd: 'bot.update',
      args: { id: 'lixiao', persona: 'NEW', chattiness: 77 },
    })
    expect(res).toEqual({ ok: true, err: null })
    expect(link.pushState).toHaveBeenCalled()
    const state = link.pushState.mock.calls[link.pushState.mock.calls.length - 1][0]
    expect(state.bots[0]).toMatchObject({
      id: 'lixiao', persona: 'NEW', chattiness: 77, model: 'm',
    })
  })

  it('supports remote cancellation and only relays counters for an active stream', async () => {
    const cancelGeneration = vi.fn()
    let runner
    const sharedBudget = { dailyLimit: 2, input: 1, output: 8 }
    makeHost({
      cfg: { ...cfg, sharedBudget },
      createRunner: opts => {
        runner = opts
        return { ...fakeRunner(), cancelGeneration }
      },
    })
    await host.boot()
    runner.onDiagnostic({ generating: true })
    expect(link.pushState).not.toHaveBeenCalled()
    link.paired.mockReturnValue(true)
    runner.onDiagnostic({ generating: true, generatedChars: 3, partial: 'private text' })
    expect(host.snapshot().meta.shared).toMatchObject({ today: 0, dailyLimit: 2 })
    expect(JSON.stringify(link.pushState.mock.calls)).toContain('"generating":true')
    expect(JSON.stringify(link.pushState.mock.calls)).not.toContain('private text')
    expect(captured.onCommand({ cmd: 'bot.cancel', args: { id: 'lixiao' } }).ok).toBe(true)
    expect(cancelGeneration).toHaveBeenCalledOnce()
  })

  it('onCommand 接到 deck：bot.stop 真停 runner', async () => {
    const stop = vi.fn()
    makeHost({
      createRunner: () => ({ ...fakeRunner(), stop }),
    })
    await host.boot()
    captured.onCommand({ id: 'c1', cmd: 'bot.stop', args: { id: 'lixiao' } })
    expect(stop).toHaveBeenCalled()
  })

  it('R20 启动恢复覆盖；配置改房后覆盖清除', async () => {
    fs.writeFileSync(
      path.join(dir, 'runtime.json'),
      JSON.stringify({ version: 1, rooms: { lixiao: { room: 'amber', baseRoom: 'nebula' } } }),
    )
    makeHost()
    await host.boot()
    expect(host.snapshot().bots.find((b) => b.id === 'lixiao').room).toBe('amber')

    await host.converge({
      ...cfg,
      bots: [{ ...cfg.bots[0], room: 'magenta' }],
    })
    expect(host.snapshot().bots.find((b) => b.id === 'lixiao').room).toBe('magenta')
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'runtime.json'), 'utf8')).rooms).toEqual({})
  })
})

it('immediately shows the invalidated provider on the paired device, without forwarding the key', async () => {
  makeHost()
  await host.boot()
  link.paired.mockReturnValue(true)
  const provider = { ...cfg.provider, apiKey: 'new-test-key' }
  await host.converge({ ...cfg, provider })
  const state = link.pushState.mock.calls.at(-1)[0]
  expect(state.bots[0].limits.providerPending).toBe(true)
  expect(JSON.stringify(state)).not.toContain(provider.apiKey)
})

it('applies strict mode to a live temporary bot and promotes its ID to a single configured bot', async () => {
  makeHost()
  await host.boot()
  const args = { id: 'rain', room: 'amber', name: 'Rain', persona: '向导' }
  expect(captured.onCommand({ cmd: 'bot.add', args }).ok).toBe(true)
  const rain = () => host.snapshot().bots.filter(b => b.id === args.id)
  expect(rain()[0].limits.unbudgeted).toBe('confirm')
  expect(captured.onCommand({ cmd: 'bot.start', args: { id: args.id, confirmUnbudgeted: true } }).ok).toBe(true)
  await Promise.resolve()
  const strict = { ...cfg, requireRemoteBudget: true }
  await host.converge(strict)
  expect(rain()[0]).toMatchObject({ status: 'stopped', limits: { unbudgeted: 'blocked' } })
  const budget = { input: 1, output: 2, limit: 1, requests: 4 }
  await host.converge({ ...strict, bots: [...cfg.bots, { ...args, budget }] })
  expect(rain()).toHaveLength(1)
  expect(rain()[0].limits.budget).toEqual(budget)
})
