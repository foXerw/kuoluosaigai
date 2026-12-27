import { intentFor } from "./intent.js"
// Bounded local retrieval. Synonym groups and Chinese bigrams work without
// embeddings or sending a second copy of the room to an external service.
const topics = [
  ["refund", /退钱|退款|退费|返款|refund/i],
  ["repair", /维修汽车|修车|车坏了|汽车故障|汽车坏|车辆维修|汽修|car repair/i],
  ["travel", /出行|交通|搭车|乘车|路线|怎么走|怎么去|如何到达/],
  ["price", /价格|价钱|多少钱|费用|收费|票价|price|cost/i],
  ["contact", /联络|联系|电话|找谁|联系方式|contact/i],
  ['time', /几点|时间|今天|明天|下周|周末|改期|约好|计划|行程|安排|点钟|[一二三四五六七八九十\d]点|when|time/i],
  ['place', /哪里|哪儿|地点|地址|出发|目的地|在哪|位置|怎么去|where|location/i],
  ['preference', /爱好|喜欢|偏好|讨厌|口味|prefer|favorite/i],
  ['name', /名字|称呼|叫我|昵称|姓名/i],
]
export function terms(line) {
  const result = new Set(topics.filter(([,re]) => re.test(line)).map(([topic]) => '#' + topic))
  for (const word of line.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]{2,}/gu) || []) {
    if (/^[a-z0-9]/.test(word)) result.add(word)
    else for (let i = 1; i < word.length; i++) result.add(word.slice(i-1,i+1))
  }
  return result
}

export function relevance(query, text) {
  let n = 0
  for (const term of terms(text)) if (query.has(term)) n += term.startsWith('#') ? 2 : 1
  return n
}

// Sparse concept vectors, computed locally. Ranking combines lexical hits,
// normalized similarity and the relative rarity of each feature.
export function similarity(a, b) {
  if (!a.size || !b.size) return 0
  let product = 0
  for (const key of a) if (b.has(key)) product++
  return product / Math.sqrt(a.size * b.size)
}

export function lookup(text, query) {
  if (!text || !query) return []
  const keys = terms(query)
  const chunks = [...new Set(text.split(/\r?\n/).flatMap(line =>
    line.trim().match(/.{1,400}/gu) || []))]
  const entries = chunks.map(line => ({ line, vector: terms(line) }))
  const frequency = new Map()
  for (const {vector} of entries) for (const key of vector) frequency.set(key, (frequency.get(key) || 0) + 1)
  for (const row of entries) {
    row.score = similarity(row.vector, keys)
    for (const k of row.vector) if (keys.has(k)) {
      row.score += Math.log(1 + entries.length / frequency.get(k)) * (k.startsWith('#') ? 2 : 1)
    }
  }
  return entries.filter(r => r.score > 0).sort((a,b) => b.score-a.score).slice(0,3).map(r => r.line)
}

export function chooseModel(bot, settings, job) {
  return intentFor(job, settings.mode).detail && settings.advancedModel ? settings.advancedModel : bot.model
}

export const correction = /更正|纠正|改成|改为|改期|不是.+是|说错了|取消|作废|不去了|算了不|instead|cancel/i
const datePattern = /下个月|下月|本月|下星期[一二三四五六日天]?|大后天|后天|明天|今天|下周[一二三四五六日天]?|本周[一二三四五六日天]?|周[末一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]/
export function eventOf(text) {
  const date = text.match(datePattern)?.[0]
  const type = /称呼|叫我|名字|昵称/.test(text) ? '称呼' :
    /喜欢|偏好|口味|讨厌/.test(text) ? '偏好' :
      /续费|退订|会员|订阅/.test(text) ? '订阅' :
        date || /约好|约定|[一二三四五六七八九十\d]点|行程|安排|改期|出发|计划|集合|见面|不去了/.test(text) ? '行程' : ''
  return { type, date }
}

export function resolveChange(notes, frame) {
  const text = frame.text
  if (!correction.test(text) || /怎么|怎样|能否|是不是|如何|吗[?？]?$|[?？]|不是不|没有取消|不要取消/.test(text)) return {}
  const { type, date } = eventOf(text)
  const own = notes.filter(n => n.nick === frame.nick && n.pinned && !n.ambiguous && !n.cancelled)
  const linked = own.find(n => frame.replyTo?.id && frame.replyTo.id === n.frame.id)
  if (linked && (!type || type === linked.type)) return { previous: linked }
  if (!type && !/^(?:取消了?|作废|改成|改为|更正|纠正)/.test(text)) return {}
  const options = own.filter(n => (type ? type === n.type : n.type === '行程') &&
    (!date || !n.date || n.date === date || /改[成为到]|改期/.test(text.slice(0,text.indexOf(date)))))
  if (options.length < 2) {
    const previous = options[0]
    if (previous && !date && /取消|作废/.test(text)) {
      const topic = text.replace(/@\S+\s*|取消|作废|计划|约定|行程|安排|[我把的了。！]/g,'').trim()
      if (topic.length > 1 && !previous.text.includes(topic)) return { ambiguous:true }
    }
    return { previous }
  }
  const same = options.filter(n => date && n.date === date)
  if (same.length === 1) return { previous: same[0] }
  // Only the original description can disambiguate. A new time can match another event.
  const old = text.split(/改[为成到]|改期|取消|作废/)[0].replace(/^@\S+\s*/, '')
  const keys = terms(old)
  const ranked = options.map(n => ({ n, score: relevance(keys,n.text) })).sort((a,b)=>b.score-a.score)
  return ranked[0].score > ranked[1].score ? { previous: ranked[0].n } : { ambiguous: true }
}
