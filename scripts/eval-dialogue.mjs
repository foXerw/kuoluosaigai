// Offline dialogue checks. Optional JSONL input is read only locally. The
// output contains aggregate metrics and failing row numbers, never text.
import { readFileSync } from 'node:fs'
import { createConversation, routeTurn } from '../packages/bot-core/conversation.js'
import { planReply } from '../packages/bot-core/humanize.js'
import { buildSystemPrompt, buildTranscriptMessages } from '../packages/bot-core/prompt.js'

const results = new Map()
function check(group, id, ok) {
  const line = results.get(group) || { total: 0, failed: [] }
  line.total++
  if (!ok) line.failed.push(id)
  results.set(group, line)
}

const addresses = [
  ['@Nova 在吗', 'direct'], ['@ANON-ABCD 你好', 'direct'], ['@Robin Nova 说得对吗', 'other'],
  ['> ANON-ABCD: 昨天的计划', 'direct'], ['> 阿宁: 你觉得 Nova 怎样？', 'other'],
  ['supernova star', 'ambient'], ['＠Ｎｏｖａ 明天呢', 'direct'], ['Nova，去吗', 'direct'],
  ['@BOT·Nova 晚上好', 'direct'], ['@Alice @Nova 你们呢', 'direct'],
  ['今天有人吗', 'ambient'], ['@ANON-ZZZZ 咖啡好了', 'other'],
]
const self = 'ANON-ABCD'
addresses.forEach(([line, expected], i) => check('寻址', i + 1, routeTurn(line, 'Nova', self) === expected))
const roomId = 'amber'
const session = createConversation({ name: 'Nova', now: () => 1 })
const first = { roomId, nick: 'ANON-AAAA', text: '明天约好去云顶看日出' }
session.observe(first)
const frames = Array.from({ length: 80 }, (_, i) => ({ roomId, nick: 'ANON-BBBB', text: '闲聊' + i }))
frames.forEach(session.observe)
const focus = { roomId, nick: first.nick, text: '@Nova 还记得我们约在哪吗？' }
const snapshot = session.context({ roomId, focus, frames, self, chars: 720 })
const system = buildSystemPrompt({ name: 'Nova', persona: '安静的向导' })
const messages = buildTranscriptMessages({ system, frames: snapshot.frames, selfNick: self })
check('话题与记忆', 1, snapshot.hint.includes('云顶') && snapshot.hint.includes(focus.nick))
check('话题与记忆', 2, messages.some(m => m.content.includes(focus.text)) && messages[0].content.includes('安静的向导'))
check('话题与记忆', 3, snapshot.frames.length < frames.length && snapshot.frames.length <= 24)
session.replied(focus)
check('话题与记忆', 4, session.route({ ...focus, text: '那几点呢？' }, self) === 'follow')
check('话题与记忆', 5, session.route({ ...focus, nick: 'ANON-BBBB', text: '那几点呢？' }, self) === 'ambient')
const isolated = session.context({ roomId: 'nebula', frames, self })
check('隔离与清除', 1, !isolated.hint && !isolated.frames.length && !isolated.turns)
session.clear()
check('隔离与清除', 2, !session.context({ roomId, frames: [], self }).hint)
for (const [i, sample] of ['[沉默]', '到时候见！', '明天。一起看日出吧。'].entries()) {
  const reply = planReply(sample, { rng: () => 0.5, targetLen: 12 })
  check('发言约束', i + 1, i === 0 ? reply.silent : !reply.silent && reply.segments.length >= 1 &&
    reply.segments.length <= 4 && reply.segments.every(s => Array.from(s).length <= 280))
}

if (process.argv[2]) {
  const rows = readFileSync(process.argv[2], 'utf8').trim().split(/\r?\n/)
  const normalize = s => s.normalize('NFKC').replace(/[\s。！？!?]/gu, '').toLowerCase()
  rows.forEach((raw, i) => {
    let row
    try { row = JSON.parse(raw) } catch { /* never log input */ }
    const valid = row && typeof row.reply === 'string' && ['reply', 'silent'].includes(row.expected) &&
      ['required', 'forbidden'].every(key => row[key] === undefined ||
        (Array.isArray(row[key]) && row[key].every(v => typeof v === 'string' && v.trim()))) &&
      (row.previous === undefined || typeof row.previous === 'string')
    if (!valid) throw new Error('样本格式错误，行号 ' + (i + 1))
    const text = row.reply.trim()
    const silent = !text || text === '[沉默]'
    check('样本 · 发言时机', i + 1, silent === (row.expected === 'silent'))
    if (row.expected === 'reply') {
      check('样本 · 长度', i + 1, !silent && Array.from(text).length <= 280)
      if (row.required?.length) check('样本 · 关键信息', i + 1, row.required.every(word => text.includes(word)))
      if (row.previous) check('样本 · 避免重复', i + 1, normalize(row.previous) !== normalize(text))
    }
    if (row.forbidden?.length) check('样本 · 避免越界', i + 1, row.forbidden.every(word => !text.includes(word)))
  })
}
for (const [title, { total, failed }] of results) {
  console.log(title, (total - failed.length) + '/' + total, failed.length ? '失败序号 ' + failed.join(',') : '')
  if (failed.length) process.exitCode = 1
}
