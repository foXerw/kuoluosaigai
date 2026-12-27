// Bounded local retrieval. Synonym groups and Chinese bigrams work without
// embeddings or sending a second copy of the room to an external service.
const topics = [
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

export function lookup(text, query) {
  const keys = terms(query)
  return text.split(/\r?\n/).map(line => line.trim().slice(0, 400))
    .filter(Boolean).map(line => ({ line, score: relevance(keys, line) }))
    .filter(row => row.score > 0).sort((a,b) => b.score-a.score).slice(0,3).map(row => row.line)
}

export function chooseModel(bot, settings, job) {
  const input = job.frame?.text || job.question || ''
  const complex = !!(job.media || job.source || input.length > 100 ||
    /分析|比较|对比|计算|解释|推导|规划|详细|代码|为什么|方案|compare|explain|calculate|analyze/i.test(input))
  return complex && settings.advancedModel ? settings.advancedModel : bot.model
}

export const correction = /更正|纠正|改成|改为|改期|不是.+是|说错了|取消|作废|不去了|算了不|instead|cancel/i
export function supersedes(notes, frame) {
  if (!correction.test(frame.text)) return
  const own = notes.filter(n => n.nick === frame.nick && n.pinned)
  const query = terms(frame.text)
  const ranked = own.reverse().sort((a,b) => relevance(query,b.text)-relevance(query,a.text))
  // A terse cancellation refers to the latest plan, never to a name or an unrelated preference.
  return ranked.find(n => relevance(query,n.text)) ||
    own.find(n => terms(n.text).has('#time') || /决定|打算|一起|出发|约|改成/.test(n.text))
}
