// @vitest-environment node
import { it, expect } from 'vitest'
import { createConversation, routeTurn, createGate, createHourAccountor } from 'kuoluosaigai-bot-core'
import { planReply } from '../packages/bot-core/humanize.js'
import { lookup, chooseModel } from '../packages/bot-core/recall.js'
const msg = (text, id) => ({ roomId:'nebula', nick:'A', text, id })
it('preserves unrelated events and dates', () => {
  const c = createConversation({name:'Nova'})
  const notes = () => c.list('nebula').map(n=>n.text)
  const first = '明天约好七点去云顶', second = '下周约好九点去西湖'
  ;[first, '怎样取消自动续费？', '更正，叫我小星', second].map(msg).forEach(c.observe)
  expect(notes()).toContain(first)
  c.observe(msg('更正，明天改成九点去码头',5))
  expect(notes()).toContain(second)
  expect(notes()).not.toContain(first)
  c.observe(msg('改成八点去车站',6))
  expect(notes()).toContain(second)
  expect(c.context({roomId:'nebula',frames:[],focus:msg('改成八点去车站',6)}).hint).toContain('确认')
})
it('keeps facts and query strings intact', () => {
  const url='https://zh.wikipedia.org/?curid=123'
  expect(planReply('西湖位于杭州。\n参考 '+url,{rng:()=>0}).segments.some(s=>s.includes(url))).toBe(true)
  expect(planReply('原来七点去云顶。后来改成九点去西湖。',{rng:()=>0}).segments).toHaveLength(1)
})
it('resolves the longest room alias and detects joined Chinese mentions',()=>{
  for (const text of ['帮忙看看','你能来吗','周五有空吗','可以吗','要不要一起去','明天几点到？']) expect(routeTurn('@小李'+text,'小李')).toBe('direct')
  expect(routeTurn('@小李子你好','小李',null,false,['小李子'])).toBe('other')
})
it('reserves a whole turn and releases unused slots',()=>{
  const count=createHourAccountor({cap:2})
  const gate=createGate({hourAccountor:count})
  const lease=gate.reserve(2,true)
  expect(gate.canDeliver(true)).toBe(false)
  expect(lease.take()).toBe(true)
  count.inc()
  expect(gate.remaining()).toBe(0)
  lease.release()
  expect(gate.remaining()).toBe(1)
})
it('handles synonyms, negation and program terminology',()=>{
  expect(lookup('修车师傅是小林','汽车坏了要找谁？')).toContain('修车师傅是小林')
  expect(lookup('退款请联系售后','如何退钱？')).toHaveLength(1)
  expect(chooseModel({model:'a'},{advancedModel:'b'},{question:'不用写代码，打声招呼即可'})).toBe('a')
  for(const [text,tone] of [['我不开心','倾听'],['我已经不难过了，现在很开心！','轻快'],['压力测试成功了','轻快']])
    expect(createConversation({name:'Nova'}).context({roomId:'nebula',frames:[],focus: msg(text)}).tone).toBe(tone)
})

import { coordination } from '../packages/bot-core/coordinator.js'
import { router } from '../packages/bot-core/routes.js'
import { generationDefaults, validGeneration } from 'kuoluosaigai-bot-core'
import { readDocument } from '../src/bots/documents.js'
import { buildConfigFile } from '../src/bots/export.js'
import { validateConfig } from '../packages/bot-daemon/config.js'
import { vi } from 'vitest'
import { eventMatches, requiredMatches, summarize } from '../scripts/dialogue-quality.mjs'

it('hands off once on silence and sends sequentially only when requested',async()=>{
  vi.useFakeTimers()
  try {
    for (const [text, status, expected] of [['分别回答','sent',2],['谁来','pass',2],['谁来','sent',1],['分别回答','cancel',1]]) {
      const offer = coordination(Date.now)
      const calls = []
      let finish
      for (const name of ['Tea','Nova']) {
        offer(msg('@Nova @Tea '+text,'m'),{id:name,name},true,done=>{calls.push(name);finish=done;return true})
      }
      await vi.advanceTimersByTimeAsync(50)
      expect(calls).toEqual(['Nova'])
      finish(status)
      expect(calls).toHaveLength(expected)
    }
  } finally { vi.useRealTimers() }
})
it('chooses a compatible media profile, with a price and recovery policy',()=>{
  const settings={...generationDefaults,advancedModel:'vision',baseMedia:'text',advancedMedia:'image',
    advancedProvider:'alt',advancedInput:4,advancedOutput:7}
  const bot={model:'base'}
  const provider={apiKey:'one',baseUrl:'https://one.example'}
  const resolveProvider=()=>({apiKey:'two',baseUrl:'https://two.example'})
  const r=router({bot,provider,resolveProvider,settings,now:()=>0})
  expect(r.select({media:[{type:'image/png'}]}).main.prices.output).toBe(7)
  expect(()=>r.select({media:{type:'audio/wav'}})).toThrow()
  r.observe('advanced',0,true)
  expect(r.select({question:'请详细解释'}).main.model).toBe('base')
  expect(validGeneration({...settings,advancedOutput:''})).toBe(false)
})
it('exports separate bindings without embedding provider keys',()=>{
  const config = {name:'device',serverUrl:'wss://local.example', provider:{baseUrl:'https://a.example',apiKey:'secret-primary',model:'base'},
    routes:{alt:{baseUrl:'https://b.example',apiKey:'secret-secondary'}},
    bots:[{id:'nova',name:'Nova',persona:'friend',room:'nebula',generation:{advancedModel:'vision',advancedProvider:'alt'}}]}
  expect(validateConfig(config).ok).toBe(true)
  expect(validateConfig({...config,routes:{}}).ok).toBe(false)
  const text=buildConfigFile({providers:[{id:'base',...config.provider},{id:'alt',...config.routes.alt}],
    bots:[{...config.bots[0],providerId:'base',model:'base'}]})
  expect(text).toContain('process.env.KUO_ROUTE_KEY_1')
  expect(text).not.toContain('secret-')
})
it('extracts bounded local documents and checks final events, not independent words',async()=>{
  expect(await readDocument(new File(['杭州西湖'],'note.md'))).toBe('杭州西湖')
  await expect(readDocument(new File(['1234'],'a.txt'),3)).rejects.toThrow()
  const fields={time:'九点',place:'西湖',person:'小李',date:'周六'}
  expect(eventMatches('小李周六九点去西湖',{...fields,status:'active'})).toBe(true)
  expect(eventMatches('小李周六九点去西湖取消了',{...fields,status:'cancelled'})).toBe(true)
  for (const line of ['九点去车站，西湖是下午的行程','不能九点去西湖','我从没说过九点去西湖','九点去西湖，改成八点去云顶'])
    expect(requiredMatches(line,['九点','西湖'])).toBe(false)
  expect(summarize([{success:true,cost:1,latencyMs:30},{success:false,cost:1,latencyMs:50}])).toMatchObject({costPer100:200,p95:50})
})
