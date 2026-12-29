import { intentFor } from "./intent.js"
// Bounded local retrieval. Synonym groups and Chinese bigrams work without
// embeddings or sending a second copy of the room to an external service.
const topics = [
  ["refund", /退钱|退款|退费|返款|退回款|拿回.{0,6}钱|要回款|refund/i],
  ["repair", /维修汽车|修车|抛锚|车坏了|汽车故障|汽车坏|车辆维修|汽修|car repair/i],
  ["travel", /出行|交通|搭车|乘车|路线|怎么走|怎么去|如何到达/],
  ["price", /价格|价钱|多少钱|费用|收费|票价|price|cost/i],
  ["contact", /联络|联系|电话|找谁|联系方式|contact/i],
  ['time', /几点|时间|今天|明天|下周|周末|改期|约好|计划|行程|安排|点钟|[一二三四五六七八九十\d]点|when|time/i],
  ['place', /哪里|哪儿|地点|地址|出发|目的地|在哪|位置|怎么去|where|location/i],
  ['preference', /爱好|喜欢|偏好|讨厌|口味|prefer|favorite/i],
  ['breakfast', /早餐|早饭/],
  ['dinner', /晚饭|晚餐/],
  ['hours', /开门|营业时间|工作时间/],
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

export function chunksOf(text) {
  return [...new Set(text.split(/\r?\n/).flatMap(line =>
    line.trim().match(/.{1,400}/gu) || []))]
}

export function lookup(text, query) {
  if (!text || !query) return []
  const keys = terms(query)
  const noise = new Set(['如何','怎么','申请','请问','什么','供应','应到','到几','问题','办法','一下','几点','联系','找谁'])
  for (const key of noise) keys.delete(key)
  if (!keys.size) return []
  const chunks = chunksOf(text)
  const entries = chunks.map(line => ({ line, vector: terms(line) }))
  const frequency = new Map()
  for (const {vector} of entries) for (const key of vector) frequency.set(key, (frequency.get(key) || 0) + 1)
  for (const row of entries) {
    const conflicting = [['#dinner','#breakfast'],['#breakfast','#dinner']].some(([a,b])=>keys.has(a) && row.vector.has(b) && !row.vector.has(a))
    const hits=[...keys].filter(k=>row.vector.has(k))
    const specific=hits.filter(k=>!['#time','#place','#contact','#price'].includes(k))
    if (conflicting || (!specific.length && keys.size>1)) continue
    if (keys.size>6 && specific.length===1 && !specific[0].startsWith('#') &&
        specific[0].length<=2 && similarity(row.vector,keys)<.1) continue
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

// Surface verifiable mismatches to the operator without claiming entailment.
export function evidenceCheck(text,refs,job) {
  const evidence=[...refs,job.source?.text,job.documentText,job.tool?.kind==='vectors' ? null : job.tool?.text].filter(Boolean)
  if(!evidence.length && !text.includes('[资料')) return null
  const raw=evidence.join('\n').normalize('NFKC')
  const answer=text.normalize('NFKC').replace(/\[资料\s*(\d+)\]/g,'')
  const missing=[...text.matchAll(/\[资料\s*(\d+)\]/g)].some(m=>!refs[Number(m[1])-1])
  const numbers=s=>s.match(/\d+(?:[.:]\d+)?|[零一二三四五六七八九十两]+点半?/g)||[]
  const known=new Set(numbers(raw))
  const unsupported=[...new Set(numbers(answer).filter(v=>!known.has(v)))].slice(0,6)
  return {missing,unsupported}
}
