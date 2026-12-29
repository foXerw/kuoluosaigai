// Offline dialogue checks. Optional JSONL input is read only locally. The
// output contains aggregate metrics and failing row numbers, never text.
import { readFileSync } from 'node:fs'
import { createConversation, routeTurn } from '../packages/bot-core/conversation.js'
import { intentFor } from '../packages/bot-core/intent.js'
import { planReply } from '../packages/bot-core/humanize.js'
import { buildSystemPrompt, buildTranscriptMessages } from '../packages/bot-core/prompt.js'

import { affirmed, requiredMatches, eventMatches, summarize } from './dialogue-quality.mjs'
import { scenarios } from './dialogue-scenarios.mjs'
const metrics = []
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
  ['@Nova. Can you help?', 'direct'], ['@Robin、@Nova 两位好', 'direct'],
  ['我刚问完Nova，你觉得呢', 'ambient'],
  ['今天有人吗', 'ambient'], ['@ANON-ZZZZ 咖啡好了', 'other'],
]
const self = 'ANON-ABCD'
addresses.forEach(([line, expected], i) => check('寻址', i + 1, routeTurn(line, 'Nova', self) === expected))
for (const [i, input] of ['@小李 在吗', '@小李在吗', '@小李：帮忙看看'].entries()) {
  check('中文点名', i + 1, routeTurn(input, '小李', self) === 'direct')
}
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

// Assess the room-visible answer. These deterministic checks are deliberately
// conservative around negations. They do not attempt to judge all semantics.
const normalize = s => s.normalize('NFKC').replace(/[（(](笑|草|不是)[）)]/gu, '').replace(/[\s。！？!?，,.]/gu, '').toLowerCase()
scenarios(check)
const labels=JSON.parse(readFileSync(new URL('./dialogue-labels.json',import.meta.url),'utf8'))
const calibration={samples:labels.length,falseAccept:0,falseReject:0,uncertain:0}
for(const [i,[text,expected]] of labels.entries()) {
  const match=eventMatches(text,{person:'小李',date:'周六',time:'九点',place:'西湖',status:'active'})
  if(match!==expected) calibration[match?'falseAccept':'falseReject']++
  if(/[?？]|待确认|是否/.test(text)) calibration.uncertain++
  check('人工标注校准',i+1,match===expected)
}
console.log('标注校准（疑问及待确认句单列）',JSON.stringify(calibration))
for(const [i,verb] of ['说明','列出','解释','总结','分析','列举','整理','比较','用清单展示','分三点写出'].entries()) {
  const task=intentFor({frame:{text:'请'+verb+'缓存的三个好处'}})
  check('任务改写',i+1,task.detail && task.task && !task.instruction.includes('不要解释'))
}
session.observe(first)
session.observe({ ...first, text: '更正，改成九点去西湖' })
frames.forEach(session.observe)
const updated = session.context({ roomId, focus, frames, self })
check('事实与送达', 1, updated.hint.includes('九点去西湖') && !updated.hint.includes('云顶'))
check('事实与送达', 2, !affirmed('并不是九点去西湖。', '九点'))
for (const n of [2, 8, 18, 30]) {
  const final = planReply('原来约的是七点去云顶，后来改成九点去西湖。', { rng: () => .3, targetLen: n }).segments.join('')
  check('事实与送达', n + 1, affirmed(final, '九点') && affirmed(final, '西湖') && !affirmed(final, '七点'))
}
if (process.argv[2]) {
  const rows = readFileSync(process.argv[2], 'utf8').trim().split(/\r?\n/)
  rows.forEach((raw, i) => {
    let row
    try { row = JSON.parse(raw) } catch { /* never log input */ }
    const valid = row && typeof row.reply === 'string' && ['reply', 'silent'].includes(row.expected) &&
      ['required', 'forbidden'].every(key => row[key] === undefined ||
        (Array.isArray(row[key]) && row[key].every(v => typeof v === 'string' && v.trim()))) &&
      [row.delivered,row.planned].every(a=>a===undefined || (Array.isArray(a) && a.every(s=>typeof s==='string'))) &&
      (row.expectedTarget === undefined || (typeof row.expectedTarget === 'string' && typeof row.target === 'string')) &&
      (row.expectedSpeakers === undefined || [row.expectedSpeakers,row.speakers].every(a=>Array.isArray(a) &&
        a.every(n=>typeof n==='string' && n.trim()))) &&
      (row.previous === undefined || typeof row.previous === 'string')
    if (!valid) throw new Error('样本格式错误，行号 ' + (i + 1))
    const segments = row.delivered || row.planned || [row.reply]
    if (row.expectedSpeakers) check('样本 · 发言顺序',i+1,JSON.stringify(row.expectedSpeakers)===JSON.stringify(row.speakers))
    const text = segments.join('').trim()
    if (row.expectedTarget !== undefined) check('样本 · 回复对象', i + 1, row.target === row.expectedTarget)
    if (row.delivered) check('样本 · 送达完整', i + 1, row.expected === 'silent' ||
      normalize(row.reply) === normalize(text))
    const silent = !text || text === '[沉默]'
    check('样本 · 发言时机', i + 1, silent === (row.expected === 'silent'))
    if (row.expected === 'reply') {
      check('样本 · 长度', i + 1, !silent && segments.length <= 4 && segments.every(s => Array.from(s).length <= 280))
      if (row.required?.length) check('样本 · 关键信息', i + 1, requiredMatches(text,row.required))
      if (row.event) check('样本 · 事件一致',i+1,eventMatches(text,row.event))
      const links = row.reply.match(/https?:\/\/[^\s。！]+/gu) || []
      const intact = links.every(url=>segments.some(s=>s.includes(url)))
      if (links.length) check('样本 · 引用完整',i+1,intact)
      const delivery = row.delivered ? !silent && normalize(row.reply)===normalize(text) && intact : undefined
      const facts = row.event || row.required?.length ? (!row.event || eventMatches(text,row.event)) &&
        (!row.required?.length || requiredMatches(text,row.required)) : undefined
      const targetOk = row.expectedTarget===undefined ? undefined : row.expectedTarget===row.target
      metrics.push({ ...row, facts, targetOk, delivery, success:!silent && delivery!==false && facts!==false && targetOk!==false &&
        intact && segments.length<=4 && segments.every(s=>Array.from(s).length<=280) &&
        !row.forbidden?.some(s=>text.includes(s)) && (!row.previous || normalize(row.previous)!==normalize(text)) })
      if (row.previous) check('样本 · 避免重复', i + 1, normalize(row.previous) !== normalize(text))
    }
    if (row.forbidden?.length) check('样本 · 避免越界', i + 1, row.forbidden.every(word => !text.includes(word)))
  })
}
if (metrics.length) console.log('应答样本统计',JSON.stringify(summarize(metrics)))
for (const [title, { total, failed }] of results) {
  console.log(title, (total - failed.length) + '/' + total, failed.length ? '失败序号 ' + failed.join(',') : '')
  if (failed.length) process.exitCode = 1
}
