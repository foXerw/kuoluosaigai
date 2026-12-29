// Only inherit fields from one resolved event. Never infer identity across rooms.
const datePattern = /下个月|下月|本月|下星期[一二三四五六日天]?|大后天|后天|明天|今天|下周[一二三四五六日天]?|本周[一二三四五六日天]?|周[末一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]/
const timePattern = /(?:上午|下午|晚上|早上|中午|凌晨)?(?:[零一二两三四五六七八九十\d]{1,3}点(?:半|[零一二三四五六七八九十\d]+分)?|\d\d?[:：]\d\d)/
const change = /改成|改为|改到|改至|推迟到|提前到|换成|换到|延至|改期/
const cancel = /取消|作废|不去了|算了不|cancel/i
const keep = /不是不|(?:没(?:有)?|别|不要|不必|不想|无需|不打算|暂不|未|并未|不再|不)(?:再|去)?(?:取消|作废|改期)/
const question = /怎么|怎样|能否|是不是|如何|吗[?？]?$|[?？]/
const address = /^(@[^\s，,:：]+[\s，,:：]+)+/
const restore=/(?:改回|恢复|回到|照|按)(?:最初|原来|原先|原定|原)的?(?:安排|行程|计划|约定)/
export const correction = /改回|恢复|回到|照原|按原|更正|纠正|改[成为到至期]|推迟到|提前到|换[成到]|延至|不是.+是|说错了|取消|作废|不去了|算了不|instead|cancel/i

export function eventOf(text) {
  const date = text.match(datePattern)?.[0]
  const time = text.replace(date||'','').match(timePattern)?.[0]
  const type = /称呼|叫我|名字|昵称/.test(text) ? '称呼' :
    /喜欢|偏好|口味|讨厌/.test(text) ? '偏好' :
      /续费|退订|会员|订阅/.test(text) ? '订阅' :
        date || time || /约好|约定|行程|安排|改期|出发|计划|集合|见面|不去了|地点|目的地/.test(text) ? '行程' : ''
  if (type !== '行程') return { type }
  const part = text.split(change).at(-1)
  const target = part.match(/(?:去|前往|到|在|地点是|目的地是)([^，,。！?？\s]+)/)?.[1] ||
    (/地点|目的地|换到/.test(text) && change.test(text) ? part.split(/[，,。！?？\s]/)[0] : '')
  const place = target.split(/看|吃|喝|买|听|爬|跑步|骑行|散步|见面|开会|集合|等人|上课|游玩|拍照|打球|打卡|参观/)[0]
  const activity = target.slice(place.length) || part.match(/(?:看|吃|喝|买|开会|集合|见面|散步|跑步|爬山|打球)[^，,。！?？\s]*/)?.[0]
  return { type,date,time,place:place || undefined,activity }
}

export function resolveChange(notes, frame) {
  const text = frame.text.replace(address,'')
  if (!correction.test(text)) return {}
  if (keep.test(text) || question.test(text)) return { skip:true }
  const {type,date} = eventOf(text)
  if(restore.test(text)) {
    if(/别|不要|不用|不必/.test(text)) return {skip:true}
    const changes=notes.filter(n=>n.nick===frame.nick && n.type==='行程' && n.original)
    if(changes.length!==1) return {ambiguous:true}
    return {previous:changes[0],restore:true}
  }
  const own = notes.filter(n=>n.nick===frame.nick && n.pinned && !n.ambiguous && !n.cancelled)
  const linked = own.find(n=>frame.replyTo?.id && frame.replyTo.id===n.frame.id)
  if (linked && (!type || linked.type===type)) return { previous:linked }
  if (!type && !/^(?:取消了?|作废|更正|纠正|改[到为成至]|换到)/.test(text)) return {}
  const old = text.split(change)[0]
  const originalDate = old.match(datePattern)?.[0]
  let options = own.filter(n=>n.type===(type||'行程') &&
    (!originalDate || !n.date || n.date===originalDate))
  if (!options.length) return {}
  if (type==='行程' || !type) {
    const topic = (cancel.test(text) ? text : old)
      .replace(datePattern,'').replace(timePattern,'')
      .replace(/更正|纠正|取消|作废|不去了|原定|原来|计划|约定|行程|安排|时间|地点|目的地|改期|说错了|其他不变|[我把的了去。，,！\s]/g,'')
    if (topic.length>1) {
      const related = options.filter(n=>n.text.includes(topic) || [n.place,n.activity].some(x=>x && topic.includes(x)))
      if (related.length) options=related
      else if (cancel.test(text)) return { ambiguous:true }
    }
    // A new date after “改到” is not evidence of the old date.
    if (originalDate && date) {
      const exact=options.filter(n=>n.date===originalDate)
      if (exact.length) options=exact
    }
  }
  return options.length===1 ? {previous:options[0]} : {ambiguous:true}
}

export function updateEvent(text, previous) {
  const fields=eventOf(text)
  if (!previous) return { ...fields,text }
  const type=fields.type || previous.type
  const cancelled=cancel.test(text)
  if(type!=='行程' || cancelled) return {type,text,cancelled,date:fields.date||previous.date}
  const changed=text.split(change).at(-1)
  const date=changed.match(datePattern)?.[0] || fields.date || previous.date
  const time=changed.replace(date||'','').match(timePattern)?.[0] || fields.time || previous.time
  const place=fields.place || previous.place
  const activity=fields.activity || previous.activity
  // Retain the user's wording for complete replacements.
  const inherited=[date,time,place,activity].some(x=>x && !text.includes(x))
  const summary=[date,time,place && '去'+place,activity].filter(Boolean).join('')
  return {type,date,time,place,activity,text:inherited ? summary : text}
}
