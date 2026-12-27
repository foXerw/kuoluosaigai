import { it, expect } from 'vitest'
import { createConversation, routeTurn } from 'kuoluosaigai-bot-core'

const line = { roomId: 'amber', nick: 'ANON-ABCD', text: '我最近觉得好累，周末想一起去海边' }
it('remembers the speaker and tone briefly, isolates rooms and expires on inactivity', () => {
  let time = 0
  const bot = createConversation({ now: () => time, name: '雨' })
  bot.observe(line)
  bot.replied(line)
  const focus = { ...line, text: '后来怎么办呢？' }
  const turn = () => bot.context({ roomId: 'amber', focus, frames: [focus] })
  expect(turn()).toMatchObject({ mode: 'follow', tone: '倾听', turns: 1, notes: 1 })
  expect(turn().hint).toContain('海边')
  expect(bot.context({ roomId: 'nebula', frames: [line] })).toMatchObject({ frames: [], notes: 0, turns: 0 })
  expect(bot.context({ roomId: 'nebula', focus, frames: [line] }).hint).toBe('')
  bot.replied(focus)
  expect(turn().hint).toContain('上轮话题 · 我最近觉得好累')
  expect(bot.route({ ...focus, nick: 'ANON-XXXX' })).toBe('ambient')
  time = 120001
  expect(turn().mode).toBe('ambient')
  time += 1200000
  expect(turn()).toMatchObject({ notes: 0, turns: 0, tone: '解答' })
})
it('keeps the trigger in heavy traffic, caps context and forgets after clearing or opting out', () => {
  const frames = Array.from({ length: 60 }, (_, i) => ({ ...line, text: '文'.repeat(200) + i }))
  for (const memory of [true, false]) {
    const bot = createConversation({ memory, name: '人工智能' })
    bot.observe(line)
    const opts = { frames, focus: line, roomId: 'amber' }
    const short = bot.context({ ...opts, chars: 512 })
    expect(short.frames).toContain(line)
    expect(short.frames.length).toBeLessThan(bot.context({ ...opts, chars: 4000 }).frames.length)
    expect(bot.context({ roomId: 'amber', frames: [] }).notes).toBe(memory ? 1 : 0)
    bot.clear()
    expect(bot.context({ frames: [], roomId: 'amber' }).notes).toBe(0)
  }
})
it('distinguishes short names, accidental substrings, quotes and explicit recipients', () => {
  expect(routeTurn('@Nova你好', 'Nova')).toBe('direct')
  expect(routeTurn('> Robin: 你问过 @Nova 吗', 'Nova')).toBe('other')
  expect(routeTurn('> Robin: 你问过吗\n@Nova 帮忙看看', 'Nova')).toBe('direct')
  expect(routeTurn('下雨了', '雨')).toBe('ambient')
  expect(routeTurn('@雨 晚安', '雨')).toBe('direct')
  expect(routeTurn('supernova', 'Nova')).toBe('ambient')
  expect(routeTurn('> Robin: Nova 呢', 'Nova')).toBe('other')
  expect(routeTurn('@ANON-ABCD 回复', 'Nova', 'ANON-ABCD')).toBe('direct')
})
