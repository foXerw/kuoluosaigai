// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createConversation, validGeneration, routeTurn, createDeck } from 'kuoluosaigai-bot-core'
import { chooseModel, lookup } from '../packages/bot-core/recall.js'
import { mediaContent, operatorContent, mediaLimit } from '../packages/bot-core/studio.js'
import { planReply } from '../packages/bot-core/humanize.js'
import { reconciliation } from '../packages/bot-core/reconciliation.js'
import { normalizeUsage } from '../packages/bot-core/spending.js'
import { research } from '../src/bots/research.js'

const line = (text, nick = 'ANON-AAAA') => ({ roomId: 'amber', text, nick })
describe('addressing, recall and delivery', () => {
  it('recognizes Chinese and mixed punctuation while favoring server references', () => {
    expect(routeTurn('@小李在吗', '小李')).toBe('direct')
    expect(routeTurn('@Nova、@Robin 你俩呢', 'Robin')).toBe('direct')
    expect(routeTurn('@Nova. Here?', 'Nova')).toBe('direct')
    expect(routeTurn('我刚问完Nova，你觉得呢', 'Nova')).toBe('ambient')
    const c = createConversation({ name: 'Nova' })
    expect(c.route({ ...line('@Nova'), replyTo: { nick: 'ANON-BBBB' } }, 'ANON-CCCC')).toBe('other')
  })
  it('replaces superseded plans for just that speaker, including in the raw context', () => {
    const c = createConversation({ name: 'Nova' })
    const first = line('明天约好七点去云顶')
    const another = line('明天八点来', 'ANON-BBBB')
    const updated = line('改为九点去西湖')
    const frames = [first, another, updated]
    frames.forEach(c.observe)
    expect(c.context({ roomId: 'amber', frames }).frames).toEqual([another, updated])
    const focus = line('@Nova 在哪里几点见？')
    const filler = Array.from({ length: 50 }, (_,i) => line('闲聊' + i,'ANON-CCCC'))
    filler.forEach(c.observe)
    const { hint } = c.context({ roomId: 'amber', frames: filler, focus })
    expect(hint).toContain('九点去西湖')
    expect(hint).not.toContain('云顶')
    expect(hint).toContain('八点来')
    c.observe(line('行程取消'))
    expect(c.list('amber').some(n => n.text.includes('西湖'))).toBe(false)
    const key = c.list('amber').find(n => n.text.includes('取消')).key
    expect(c.revise('amber', key, '改至下周')).toBe(true)
    expect(c.list('amber').at(-1).text).toBe('改至下周')
    expect(c.revise('amber', key, 'stale')).toBe(false)
  })
  it('updates emotion across turns and retains short style cues per speaker', () => {
    const c = createConversation({ name: 'Nova' })
    c.replied(line('好难过，简短说'))
    c.replied(line('详细点', 'ANON-BBBB'))
    const focus = line('那件事解决了，太棒了！')
    const context = c.context({ roomId: 'amber', frames: [], focus })
    expect(context.tone).toBe('轻快')
    expect(context.hint).toContain('简洁')
    expect(context.hint).not.toContain('耐心解释')
  })
  it('never drops corrected facts or invents a joking tone', () => {
    const answer = '原来约的是七点去云顶，后来改成九点去西湖。'
    for (const rng of [() => 0, () => 0.99]) {
      expect(planReply(answer, { targetLen: 2, rng }).segments.join('')).toContain('九点去西湖')
      expect(planReply('我会陪着你', { rng }).segments).toEqual(['我会陪着你'])
      expect(planReply('长'.repeat(281), { rng }).tooLong).toBe(true)
      const pieces = planReply(('行'.repeat(200) + '。').repeat(2), { rng }).segments
      expect(pieces.map(p => p.length)).toEqual([201, 201])
    }
  })
  it('gives one local bot a turn per room and message', async () => {
    const opts = []
    const deck = createDeck({ storage: { getItem: () => null, setItem() {} },
      deps: { createRunner(o) { opts.push(o); return { start() {}, stop() {} } } } })
    try {
      for (const id of ['nova', 'luna']) {
        deck.addBot({ id, name: id, model: 'mock', roomId: 'amber' })
        await deck.startBot(id)
      }
      const msg = { id: 'same', roomId: 'amber' }
      expect(opts.map(o => o.claim(msg))).toEqual([true, false])
      expect(opts[1].claim({ ...msg, roomId: 'nebula' })).toBe(true)
    } finally { deck.dispose() }
  })
})

describe('knowledge and explicit requests', () => {
  it('routes complex work only when opted in and ranks relevant facts', () => {
    expect(validGeneration({ advancedModel: 'special', knowledge: 'facts' })).toBe(true)
    expect(validGeneration({ advancedModel: ' ' })).toBe(false)
    expect(validGeneration({ knowledge: 'x'.repeat(12001) })).toBe(false)
    const route = (text, advancedModel = 'pro') => chooseModel({ model: 'base' }, { advancedModel }, { frame: line(text) })
    expect(route('在吗')).toBe('base')
    expect(route('请分析这段代码')).toBe('pro')
    expect(route('请分析这段代码', '')).toBe('base')
    expect(lookup('西湖东门集合\n打印机使用说明', '西湖几点见')).toEqual(['西湖东门集合'])
  })
  it('encodes Chat audio and both image contracts without putting bytes in text', () => {
    const media = { type: 'audio/mpeg', data: 'YWJj' }
    expect(operatorContent({ media, question: '听听' }, 'chat')[1]).toEqual({
      type: 'input_audio', input_audio: { format: 'mp3', data: 'YWJj' },
    })
    expect(mediaContent({ ...media, type: 'audio/wav' }, 'chat').input_audio.format).toBe('wav')
    expect(() => mediaContent(media, 'responses')).toThrow()
    expect(mediaContent({ ...media, type: 'image/webp' }, 'responses').type).toBe('input_image')
    expect(() => mediaContent({ type: 'image/jpeg', data: 'a'.repeat(mediaLimit * 2) }, 'chat')).toThrow()
    expect(() => mediaContent({ ...media, type: 'text/html' }, 'chat')).toThrow()
  })
  it('searches a fixed endpoint without credentials and returns plain source text', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ query: { search: [
      { pageid: 12, title: '西湖', snippet: '位于<b>杭州</b>' }, { pageid: 'bad', title: 'invalid' },
    ] } }))
    expect(await research('西湖', undefined, fetchImpl)).toEqual([
      { url: 'https://zh.wikipedia.org/?curid=12', text: '西湖 · 位于杭州' },
    ])
    const [url, opts] = fetchImpl.mock.calls[0]
    expect(new URL(url).origin).toBe('https://zh.wikipedia.org')
    expect(opts).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' })
  })
})
it('requires a current preview, a successful backup and idle bots for a shared ledger correction', () => {
  const day = '2026-05-31'
  let row = { ...normalizeUsage(null, day), pending: '1'.repeat(32) }
  let idle = true
  const storage = {
    readSpending: () => row, writeSpending: (_, next) => { row = next },
    backupSpending: vi.fn(), withAuditLock: cb => cb(),
  }
  const audit = reconciliation({ storage, now: () => Date.parse(day), idle: () => idle, refresh() {} })
  const review = () => audit.preview('_shared', ['charged', day, '10', '20', '0.4'])
  const stale = review()
  row.pending = '2'.repeat(32)
  expect(() => stale.confirm()).toThrow()
  const valid = review()
  idle = false
  expect(() => valid.confirm()).toThrow()
  idle = true
  storage.backupSpending.mockImplementationOnce(() => { throw Error('storage') })
  expect(() => valid.confirm()).toThrow('storage')
  expect(row.today).toBe(0)
  valid.confirm()
  expect(row.today).toBe(0.4)
  expect(row.pending).toBeUndefined()
  expect(() => valid.confirm()).toThrow()
})
