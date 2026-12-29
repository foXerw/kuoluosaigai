// Collect a fixed set in a trusted checkout. The dry run never uses credentials.
// The same collector can load previous prompt logic from another local checkout.
import { openSync, closeSync, writeSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chatCompletion } from '../packages/bot-core/llm.js'
import { forecast } from '../packages/bot-core/routes.js'
import { charge, units, amount } from '../packages/bot-core/money.js'

const [destination, checkout='.', mode='--dry-run']=process.argv.slice(2)
if(!destination || !['--live','--dry-run'].includes(mode)) throw Error('用法：输出.jsonl 仓库目录 [--dry-run | --live]')
const load=name=>import(pathToFileURL(resolve(checkout,'packages/bot-core',name+'.js')))
const {createConversation,buildSystemPrompt,generationDefaults}=await load('index')
const {intentFor}=await load('intent')
const {composeTurn}=await load('turnPrompt')
const {planReply}=await load('humanize')
const live=mode==='--live'
const env=process.env
const model=live ? env.KUO_EVAL_MODEL : 'offline'
const provider=live ? {baseUrl:env.KUO_EVAL_URL,apiKey:env.KUO_EVAL_KEY} : null
const prices={input:Number(env.KUO_EVAL_INPUT),output:Number(env.KUO_EVAL_OUTPUT)}
const limit=Number(env.KUO_EVAL_LIMIT)
if(live && (!model || !provider.apiKey || !provider.baseUrl || new URL(provider.baseUrl).protocol!=='https:' ||
  ![prices.input,prices.output,limit].every(n=>Number.isFinite(n)&&n>0&&n<=1e8&&units(n,12)>0n)))
  throw Error('请配置测试专用 HTTPS 接口、模型、密钥、单价和本轮费用上限')
const tasks=[
  ['明天约好七点去西湖看日出','改成九点','我们几点去哪里做什么？'],
  ['周六八点在车站集合','别取消周六的行程','请复述约定'],
  ['后天三点去图书馆','取消后天的电影票','图书馆还去吗？'],
  ['明天七点去西湖','明天十二点去吃饭','改成八点'],
  ['车票每人二十元','儿童票半价','两名成人一名儿童一共多少钱？'],
  ['我在学编程','用生活里的例子','请用三点说明缓存的好处'],
  ['明早有个会议','需要延期','请写一封英文邮件'],
  ['人到齐了','现在下雨了','给一份室内半日游攻略'],
  ['今天没能升职','我一点也不觉得开心','能陪我聊一会吗'],
  ['我失业了，哈哈','不需要建议','先听我说可以吗'],
  ['我不想剧透','正在看一本推理小说','不要讲凶手，聊聊推理手法'],
  ['学习 Python','需要可复制的例子','写一个判断闰年的函数和测试'],
  ['预算没定','别猜数字','我们最终花了多少钱？'],
  ['我想退货','订单信息还没填','退款要多久？'],
  ['明天八点见','地点改为南门','请只输出时间和地点'],
]
const file=openSync(destination,'wx',0o600)
let spent=0n,count=0
try {
  for (const persona of ['简洁友善的群友','耐心细致的助教']) for (const task of tasks) {
    const bot={name:'Nova',persona}
    const roomId='nebula',nick='ANON-NOVA'
    const c=createConversation({name:bot.name})
    const frames=task.map((text,i)=>({id:String(i+1),text:(i===2?'@Nova ':'')+text,roomId,nick:'ANON-AAAA'}))
    frames.forEach(c.observe)
    const frame=frames.at(-1),job={direct:true,frame}
    const context=c.context({roomId,self:nick,frames,focus:frame})
    const generation={...generationDefaults,maxTokens:512}
    const {messages}=composeTurn({bot,job,room:roomId,nick,context,humanize:true,generation,targetLen:28,
      intent:intentFor(job),systemPrompt:buildSystemPrompt({...bot,fewShot:true})})
    const ts=Date.now()
    let reply='离线演练。', cost
    if(live) {
      if(spent+charge(prices,forecast(messages,generation))>units(limit)) throw Error('预估超额，已停止')
      const output=await chatCompletion({provider,model,messages,maxTokens:512,temperature:0,retryAllowed:()=>false})
      if(!output.promptTokens||!output.completionTokens) throw Error('未返回用量，已停止')
      const bill=charge(prices,output)
      spent+=bill
      cost=amount(bill)
      reply=output.text
    }
    const {segments}=planReply(reply,{rng:()=>.7})
    writeSync(file,JSON.stringify({question:[persona,...task].join(' · '),model,reply,planned:segments,temperature:0,maxTokens:512,
      ...(live?{limit,priceIn:prices.input,priceOut:prices.output}:{}),
      cost,latencyMs:Date.now()-ts,expected:'reply',dryRun:!live})+'\n')
    count++
  }
} finally {
  closeSync(file)
  console.log(JSON.stringify({count,estimated:amount(spent),live}))
}
