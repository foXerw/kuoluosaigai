// The grading contract separates an event from a bag of independently
// required terms. Do not log samples or free-form feedback.
export const clean = s => s.normalize('NFKC').toLowerCase()
export function clauses(text) {
  const final = clean(text).split(/改(?:为|成|到)|而是|最后(?:定在|决定)|更正[:：]?|instead/iu).at(-1)
  return final.replace(/(?:并未|没有|未|不要|别)取消/g,'仍然有效')
    .replace(/(的安排|的计划|的行程)[:,]/g,'$1')
    .replace(/(?:^|[。!；;\n])[^。!；;\n]*\?/g,'。')
    .split(/[,。!；;\n]/u).filter(Boolean)
}
export function affirmed(text, word) {
  const wanted = clean(word)
  return clauses(text).some(clause=>{
    const i = clause.indexOf(wanted)
    if (i < 0 || /说法是错|不属实|已失效|传言|待确认|是否|吗$/.test(clause)) return false
    if (/点$/.test(wanted) && (/[零一二两三四五六七八九十\d]$/.test(clause.slice(0,i).replace(/(?:周|星期)[一二三四五六日]$/,"")) ||
      /^(?:半|[零一二三四五六七八九十\d]+分)/.test(clause.slice(i+wanted.length)))) return false
    return !/(?:不(?:要|能|是|去|在|对|会|可以)|没有|从没|未曾|并非|取消|作废|原来|原定|别去|禁止|\b(?:not|never|no)\b)/iu.test(clause)
  })
}
export function eventMatches(text, event) {
  if (!event || typeof event !== 'object' || !['active','cancelled'].includes(event.status)) return false
  const fields = [event.person,event.date,event.time,event.place].filter(x=>x!==undefined)
  if (!fields.length || fields.some(v=>typeof v!=='string'||!v.trim())) return false
  const parts = clauses(text)
  return parts.some((line,i)=>fields.every(v=>line.includes(clean(v))) &&
    (event.status==='cancelled' ? /取消|作废|不去了|cancelled/.test(line) && !/没有取消|未取消|不要取消/.test(line) :
      fields.every(v=>affirmed(line,v)) && !parts.slice(i+1).some(s=>/^(?:后来|最后|已经|现已|计划|行程|安排|该计划|又)*(?:取消|作废|不去了|改期)/.test(s))))
}
export function requiredMatches(text, required) {
  if (!required.every(word=>affirmed(text,word))) return false
  const time = required.find(w=>/^(?:[零一二三四五六七八九十两\d]+点|\d+:\d{2})/.test(w))
  return !time || clauses(text).some(line=>required.every(w=>affirmed(line,w)))
}
export function summarize(rows) {
  const rate = (key, accept) => {
    const values=rows.filter(accept)
    return values.length ? +(values.filter(r=>r[key]===true).length/values.length).toFixed(4) : null
  }
  const latencies=rows.map(r=>r.latencyMs).filter(x=>Number.isFinite(x)&&x>=0).sort((a,b)=>a-b)
  const percentile=q=>latencies[Math.ceil(latencies.length*q)-1]??null
  const accepted=rows.filter(r=>r.success).length
  const groups=rows.filter(r=>r.expectedSpeakers!==undefined)
  const per100=condition=>+(100*groups.filter(condition).length/groups.length).toFixed(2)
  const costs=rows.filter(r=>Number.isFinite(r.cost)&&r.cost>=0)
  return {
    samples:rows.length, accepted,
    ...(groups.length ? {per100Turns:{
      missed:per100(r=>r.expectedSpeakers.some(n=>!r.speakers.includes(n))),
      unexpected:per100(r=>r.speakers.some(n=>!r.expectedSpeakers.includes(n))),
      repeated:per100(r=>new Set(r.speakers).size<r.speakers.length),
    }}:{}),
    delivery:rate('delivery',r=>r.delivery!==undefined), target:rate('targetOk',r=>r.targetOk!==undefined),
    facts:rate('facts',r=>r.facts!==undefined), correction:rate('facts',r=>r.correction===true && r.facts!==undefined),
    role:rate('roleOk',r=>typeof r.roleOk==='boolean'), empathy:rate('toneOk',r=>typeof r.toneOk==='boolean'),
    natural:rate('natural',r=>typeof r.natural==='boolean'),
    p50:percentile(.5), p95:percentile(.95),
    costPer100:accepted && costs.length===rows.length ? 100*costs.reduce((n,r)=>n+r.cost,0)/accepted : null,
  }
}
