// @vitest-environment node
import { it, expect, vi } from 'vitest'
import { createConversation } from '../packages/bot-core/index.js'
import { intentFor, stance } from '../packages/bot-core/intent.js'
import { planReply } from '../packages/bot-core/humanize.js'
import { coordination } from '../packages/bot-core/coordinator.js'
import { lookup } from '../packages/bot-core/recall.js'
import { eventMatches } from '../scripts/dialogue-quality.mjs'
const msg=(text,id=1,nick='A')=>({roomId:'nebula',nick,text,id})
const date='明天约好七点去西湖看日出'
it('keeps untouched fields through a reschedule and 50 intervening turns',()=>{
 const c=createConversation({name:'Nova'})
 const frames=[msg(date),msg('改成九点',2)]
 frames.forEach(c.observe)
 const focus=msg('@Nova 明天几点去哪儿？',3)
 for(const recent of [frames,[]]){
  const ctx=c.context({roomId:'nebula',frames:recent,focus})
  const prompt=ctx.frames.map(x=>x.text).join(' ')+ctx.hint
  for(const term of ['西湖','九点','看日出'])expect(prompt).toContain(term)
  expect(prompt).not.toContain('七点')
  for(let i=0;i<50;i++)c.observe(msg('闲聊'+i,i+10,'B'))
 }
 c.observe(msg('地点改为东门',88))
 const hint=c.context({roomId:'nebula',frames:[],focus}).hint
 expect(hint).toContain('东门')
 expect(hint).toContain('九点')
 expect(hint).not.toContain('西湖')
})
it.each(['取消明天的电影票','别取消明天的行程','我还没取消明天的行程'])('does not remove a trip for %s',text=>{
 const c=createConversation({name:'Nova'})
 const first=msg(date)
 c.observe(first); c.observe(msg(text,2))
 expect(c.obsolete(first)).toBe(false)
})
it('identifies output tasks and handles scoped negation',()=>{
 for(const text of ['请用三点说明缓存的好处','请写一封英文求职信','给我一个三日游攻略','请列出这两份合同的主要区别'])
  expect(intentFor({frame:msg(text)}).detail).toBe(true)
 expect(stance('我一点也不觉得开心')).toBe('倾听')
 expect(stance('我没有压力')).not.toBe('倾听')
})
it('preserves every line and indent of a long code reply',()=>{
 const text=['def total(values):','    s = 0',...Array(17).fill('    s += sum(values) / 17'),'    return s'].join('\n')
 const {segments}=planReply(text)
 expect(segments.join('')).toBe(text)
 expect(segments.every(x=>x.length<=280)).toBe(true)
})
it('rejects accidental knowledge hits',()=>{
 const kb='退款：订单在售后中心申请，三个工作日内退回。\n早餐供应到上午十点。\n工作时间为周一至周五。'
 expect(lookup(kb,'如何申请年假')).toEqual([])
 expect(lookup(kb,'晚饭供应到几点')).toEqual([])
 expect(lookup(kb,'怎么拿回我付的钱')[0]).toContain('退款')
})
it.each([
 ['请依次解释代码，先 Nova 后 Tea',['Nova','Tea']],
 ['请分别发言，先 Tea 后 Nova',['Tea','Nova']],
 ['不用分别回答，任选一位就好',['Nova']],
 ['只请 Tea 回答，Nova 先不用说话',['Tea']],
 ['一人说一句',['Nova','Tea']],
])('honors the speaker plan %s',async(text,expected)=>{
 vi.useFakeTimers()
 try {
  const offer=coordination(Date.now),calls=[]
  for(const name of ['Nova','Tea'])
   offer(msg('@Nova @Tea '+text),{id:name,name,persona:name==='Tea'?'代码开发':'向导'},true,done=>{calls.push(name);done('sent');return true})
  await vi.advanceTimersByTimeAsync(60)
  expect(calls).toEqual(expected)
 }finally{vi.useRealTimers()}
})
import labels from '../scripts/dialogue-labels.json'
it.each(labels)('checks final event %s', (text,expected)=>{
 expect(eventMatches(text,{person:'小李',date:'周六',time:'九点',place:'西湖',status:'active'})).toBe(expected)
})

import {deliveryTracker,minuteWindow,pause} from '../packages/bot-core/delivery.js'
import {createContextBuffer} from '../packages/bot-core/buffer.js'
import {roomArchive} from '../packages/bot-core/roomArchive.js'
import {evidenceCheck} from '../packages/bot-core/recall.js'
import {hybrid,calculate,weather} from '../src/bots/operatorTools.js'
import {readDocument} from '../src/bots/documents.js'
import {createDeckStorage} from '../src/bots/deckStorage.js'
it('waits for the entire turn at every boundary and releases a cancelled timer',async()=>{
 let clock=100
 for(let left=0;left<=4;left++){
  const minute=minuteWindow(()=>clock)
  for(let i=0;i<10-left;i++) minute.wrote()
  expect(minute.delay(4)>0).toBe(left<4)
  clock+=60500
  expect(minute.delay(4)).toBe(0)
 }
 const ctrl=new AbortController()
 const waiting=pause(60000,ctrl.signal)
 ctrl.abort()
 await waiting
})
it('tracks each segment once, in order, and never promotes a partial answer',()=>{
 const buffer=createContextBuffer()
 const confirmed=vi.fn(),problem=vi.fn()
 const tracker=deliveryTracker({buffer,confirmed,problem,changed:()=>{}})
 const track=()=>{
  const turn={delivered:[],ids:[],expected:2}
  for(const i of [0,1]){
   const local={text:'part'+i,badge:'BOT·Nova'}
   tracker.track('req'+i,local,turn,i)
   buffer.push(local)
  }
 }
 const ack=i=>tracker.settle({requestId:'req'+i,badge:'BOT·Nova',id:'srv'+i,text:'part'+i,ts:10})
 track()
 ack(1);ack(1)
 expect(confirmed).not.toHaveBeenCalled()
 ack(0)
 expect(confirmed.mock.calls[0][0].delivered).toEqual(['part0','part1'])
 track()
 ack(0);tracker.interrupt()
 ack(1)
 expect(confirmed).toHaveBeenCalledTimes(1)
 expect(problem).toHaveBeenCalledWith('partial')
 expect(buffer.size).toBe(3)
})
it('persists only approved facts, edits after restart and drops expired facts',()=>{
 const map=new Map()
 const storage=createDeckStorage({getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)},()=>{})
 let clock=1000
 const archive=roomArchive({now:()=>clock,readEvents:r=>storage.readEvents('nova',r),
   saveEvents:(r,list)=>storage.saveEvents('nova',r,list)})
 const start=()=>createConversation({name:'Nova',archive})
 const c=start()
 c.observe(msg(date,'s1'))
 expect(map.size).toBe(0)
 archive.save('nebula',c.list('nebula')[0],1)
 storage.savePins('nova','nebula',['资料A'])
 const fresh=start()
 expect(archive.entries('other')).toEqual([])
 fresh.observe(msg('改成九点','s2'))
 const note=fresh.list('nebula')[0]
 expect(note).toMatchObject({time:'九点',place:'西湖',activity:'看日出',sources:['s1','s2']})
 archive.save('nebula',note,1)
 expect(archive.entries('nebula')).toHaveLength(1)
 expect(archive.entries('nebula')[0].text).not.toContain('七点')
 clock+=86400000
 expect(archive.entries('nebula')).toEqual([])
 expect(storage.readPins('nova','nebula')).toEqual(['资料A'])
})
it('uses bounded arithmetic and location-scoped weather requests',async()=>{
 expect(calculate('-(1+2) × 3 / 2')).toBe(-4.5)
 for(const s of ['1/0','(12','1+2x','1 2','1;2','Infinity'])expect(()=>calculate(s)).toThrow()
 const stub=vi.fn().mockResolvedValueOnce(Response.json({results:[{latitude:33,longitude:120,name:'示例市'}]}))
  .mockResolvedValueOnce(Response.json({timezone:'UTC',current:{temperature_2m:22,time:'12:00',wind_speed_10m:10,precipitation:2}}))
 expect(await weather('示例市',undefined,stub)).toContain('22 °C')
 expect(stub.mock.calls.map(([url])=>new URL(url).host)).toEqual(['geocoding-api.open-meteo.com','api.open-meteo.com'])
 expect(stub.mock.calls[1][1].credentials).toBe('omit')
})
it('only sends an explicitly requested embedding query to loopback',async()=>{
 const job={origin:'http://localhost:11434',model:'test',query:'怎么拿回钱',rows:['退款','西湖'],lexical:['退款']}
 const fetcher=vi.fn(async()=>Response.json({data:[{index:2,embedding:[0,1]},{index:0,embedding:[1,0]},{index:1,embedding:[1,0]}]}))
 await expect(hybrid({...job,origin:'https://example.invalid'},undefined,fetcher)).rejects.toThrow()
 expect(fetcher).not.toHaveBeenCalled()
 expect(await hybrid(job,undefined,fetcher)).toEqual(['退款'])
 expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({model:'test',input:['怎么拿回钱','退款','西湖']})
 expect(evidenceCheck('价格 50 [资料2]',['价格 30'],{})).toEqual({missing:true,unsupported:['50']})
})
it('keeps row numbers and quoted columns in text only tables',async()=>{
 const text=await readDocument(new File(['商品,备注\n西瓜,"红色,圆形"'],'items.csv'))
 expect(text).toContain('【行 2】西瓜 | 红色,圆形')
 await expect(readDocument(new File(['1,"no end'],'bad.csv'))).rejects.toThrow()
})

import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from '../server/index.js'
import {chatCompletion} from '../packages/bot-core/llm.js'
import {router} from '../packages/bot-core/routes.js'
import {generationDefaults,validGeneration} from '../packages/bot-core/generation.js'
import {routeTurn} from '../packages/bot-core/conversation.js'

it('admits all segments or none in the real server minute window',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'kuo-batch-'))
 const server=createServer({roomsFile:join(dir,'rooms'),devicesFile:join(dir,'devices')})
 const wsUrl='ws://127.0.0.1:'+await server.start(0,'127.0.0.1')
 const open=bot=>{
  const socket=new WebSocket(wsUrl),frames=[]
  const send=frame=>socket.send(JSON.stringify({...frame,roomId:'nebula'}))
  socket.onmessage=e=>{
   const f=JSON.parse(e.data)
   if(f.type==='assign') send({type:'join',bot})
   frames.push(f)
  }
  return {socket,send,get:type=>frames.filter(f=>f.type===type)}
 }
 const agent=open(true),peer=open(false)
 try {
  await vi.waitFor(()=>{
   expect(agent.get('joined')[0]?.batch).toBe(true)
   expect(peer.get('joined')).toHaveLength(1)
  })
  const part=n=>({text:'test '+n,requestId:'msg-'+n})
  for(let i=1;i<=8;i++)agent.send({type:'message',...part(i)})
  agent.send({type:'message-batch',parts:[11,12,13,14].map(part)})
  agent.send({type:'message-batch',parts:[9,9].map(part)})
  agent.send({type:'message-batch',parts:[9,10].map(part)})
  await vi.waitFor(()=>{
   expect(agent.get('rate')).toHaveLength(1)
   expect(agent.get('sent')).toHaveLength(10)
   expect(peer.get('message').map(f=>f.text)).toEqual(Array.from({length:10},(_,i)=>part(i+1).text))
  })
  expect(peer.get('message').some(f=>f.requestId)).toBe(false)
 } finally {
  peer.socket.close()
  agent.socket.close()
  await server.close()
  rmSync(dir,{recursive:true,force:true})
 }
})
it('can switch image protocol and parse the fallback response without mutating the prompt',async()=>{
 const messages=[{role:'user',content:[{type:'text',text:'问题'},{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]}]
 const fetchImpl=vi.fn().mockResolvedValueOnce(new Response(null,{status:503}))
   .mockResolvedValueOnce(Response.json({output:[{type:'message',content:[{type:'output_text',text:'完成'}]}]}))
 const result=await chatCompletion({provider:{baseUrl:'https://example.invalid',apiKey:'k'},model:'basic',
  fallbackModel:'spare',fallbackProtocol:'responses',messages,sleep:async()=>{},fetchImpl})
 expect(result.text).toBe('完成')
 const [url,init]=fetchImpl.mock.calls[1]
 expect(url).toBe('https://example.invalid/responses')
 expect(JSON.parse(init.body).input[0].content.map(p=>p.type)).toEqual(['input_text','input_image'])
 expect(messages[0].content[1].type).toBe('image_url')
})
it('checks audio support against each actual protocol',()=>{
 const settings={...generationDefaults,protocol:'responses',advancedProtocol:'completion',advancedModel:'other'}
 expect(validGeneration(settings)).toBe(true)
 expect(validGeneration({fallbackProtocol:'wrong'})).toBe(false)
 const profile=router({bot:{model:'basic'},provider:{baseUrl:'test',apiKey:'k'},settings,now:Date.now})
 expect(profile.select({manual:true,media:{type:'audio/wav'}}).main.protocol).toBe('completion')
})
it('orders plain names, excludes an ambient candidate and prevents duplicate speakers',async()=>{
 const text='Nova、Tea 请依次说说代码，先 Tea 后 Nova'
 const roster=['Nova','Tea','Stella']
 expect(routeTurn(text,'Stella','C',false,roster)).toBe('other')
 const offer=coordination(Date.now),calls=[]
 vi.useFakeTimers()
 try{
  for(const name of ['Nova','Tea','Nova'])
   offer(msg(text),{id:name+calls.length,name},true,done=>{calls.push(name);done('sent');return true},roster)
  await vi.advanceTimersByTimeAsync(60)
  expect(calls).toEqual(['Tea','Nova'])
 }finally{vi.useRealTimers()}
})
it('restores the original event only in the same room for the same speaker',()=>{
 const c=createConversation({name:'Nova'})
 c.observe(msg(date,'start'))
 c.observe(msg('改成九点','update'))
 c.observe(msg('改回原计划','other','B'))
 expect(c.list('nebula').find(n=>n.nick==='A').time).toBe('九点')
 c.observe(msg('改回原计划','undo'))
 expect(c.list('nebula').find(n=>n.nick==='A')).toMatchObject({
  date:'明天',time:'七点',place:'西湖',activity:'看日出',sources:['start','update','undo']
 })
 expect(c.list('nebula').some(n=>n.original)).toBe(false)
})
import {createBotRunner} from '../packages/bot-core/index.js'
it('blocks every model including fallbacks and manual questions outside approved rooms',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'kuo-permit-'))
 const server=createServer({roomsFile:join(dir,'rooms'),devicesFile:join(dir,'devices')})
 const wsUrl='ws://127.0.0.1:'+await server.start(0,'127.0.0.1')
 const peer=new WebSocket(wsUrl)
 let joined=false,blocked=false
 peer.onmessage=e=>{
  const f=JSON.parse(e.data)
  if(f.type==='assign') peer.send(JSON.stringify({type:'join',roomId:'nebula'}))
  if(f.type==='joined') joined=true
 }
 const fetchImpl=vi.fn()
 const runner=createBotRunner({bot:{name:'Nova',id:'nova',persona:'向导',roomId:'nebula',chattiness:100,
  model:'local',generation:{allowedRooms:'elsewhere',advancedModel:'complex',fallbackModel:'backup'}},
  provider:{apiKey:'local',baseUrl:'http://localhost'},wsUrl,humanize:true,rng:()=>.1,fetchImpl,
  onDiagnostic:patch=>{if(patch.deliveryError==='room') blocked=true}})
 try{
  runner.start()
  await vi.waitFor(()=>expect(joined && runner.tools.snapshot().room).toBe('nebula'))
  expect(()=>runner.tools.ask('nebula',{question:'请详细说明'})).toThrow('未获准')
  peer.send(JSON.stringify({type:'message',text:'@Nova 帮忙解释缓存原理'}))
  await vi.waitFor(()=>expect(blocked).toBe(true))
  expect(fetchImpl).not.toHaveBeenCalled()
 }finally{
  runner.stop()
  peer.close()
  await server.close()
  rmSync(dir,{recursive:true,force:true})
 }
})
