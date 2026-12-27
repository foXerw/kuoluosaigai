import { createConversation } from '../packages/bot-core/conversation.js'
import { intentFor, stance } from '../packages/bot-core/intent.js'
import { lookup } from '../packages/bot-core/recall.js'
import { planReply } from '../packages/bot-core/humanize.js'
import { eventMatches, requiredMatches } from './dialogue-quality.mjs'

// 5 independent rooms × 10 competing topics. Every dialogue starts empty,
// receives interleaved utterances from three speakers and makes a final assertion.
const names=['小李','小星','阿宁','小陈','小林']
const dates=['明天','后天','周六','下周一','周五']
const places=['西湖','云顶','车站','码头','东门']
const competing=['怎样取消自动续费？','如何取消订单','请问能否取消？','更正，叫我小方','更正，我喜欢茶',
  '下月读书计划取消','取消订阅需要几步？','改为叫我朋友','我不开心','压力测试成功了']
const questions=['你能来吗','周五有空吗','明天几点到','可以吗','帮忙看看','要不要一起去','会迟到吗','几点集合','这件事呢','明白了吗']
export function scenarios(check) {
  for (const [i,name] of names.entries()) for (const [j,change] of competing.entries()) {
    const roomId='room'+i, nick='A'+j, date=dates[i], place=places[i]
    const c=createConversation({name, roster:()=>[name,name+'子']})
    const msg=(text,id,who=nick)=>({roomId,text,id,nick:who})
    const first=msg(date+'约好七点去公园',1)
    const other=msg('今天约好九点去书店',2,'B')
    const frames=[first,other]
    frames.forEach(c.observe)
    const question=msg('@'+name+questions[j],3)
    const address=c.route(question,'SELF')==='direct' && c.route(msg('@'+name+'子来吗',4),'SELF')==='other'
    c.observe(msg(change,5))
    const retained=!c.obsolete(first)
    c.observe(msg(date+'改成九点去'+place,6))
    for(let k=0;k<45;k++) c.observe(msg('闲聊'+k,10+k,'C'))
    const hint=c.context({frames:[],focus:question,roomId}).hint
    const url='https://zh.wikipedia.org/?curid='+(100+i)
    const text=date+'九点去'+place+'。'
    const reply=planReply(text+'\n参考 '+url,{rng:()=>j/10})
    const intent=intentFor({frame:msg('@'+name+'详细解释'+place,60),direct:true})
    const conditions=[
      address, retained, c.obsolete(first) && !c.obsolete(other),
      hint.includes(place) && !hint.includes('七点去公园') && !c.context({frames,roomId:'other'}).hint,
      reply.segments.some(s=>s.includes(url)),
      eventMatches(text,{date,time:'九点',place,status:'active'}) && !requiredMatches('不能'+text,['九点',place]),
      !requiredMatches('九点去公园，下午去'+place,['九点',place]) && !requiredMatches(text+'改成七点去公园',['九点',place]),
      stance(['我不开心','好难受','很难过','很沮丧','很伤心'][i])==='倾听' && stance('我不难过了，太棒了')==='轻快',
      intent.detail && intent.fast && !intent.instruction.includes('不要解释'),
      lookup('退款请去'+place+'\n修车请去公园','退钱')[0]?.includes(place) && c.list(roomId).length<=16,
    ]
    check('多人剧本',i*10+j+1,conditions.every(Boolean))
  }
}
