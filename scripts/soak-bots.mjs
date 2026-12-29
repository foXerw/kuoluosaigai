// Local integration exercise, real sockets and time. No model keys or external IO.
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {createServer} from '../server/index.js'
import {createBotRunner} from '../packages/bot-core/index.js'

const rounds=Number(process.argv[2]||3)
if(!Number.isSafeInteger(rounds) || rounds<1 || rounds>100000) throw Error('Expected 1–100000 rounds')
const dir=mkdtempSync(join(tmpdir(),'kuo-soak-'))
const server=createServer({roomsFile:join(dir,'rooms'),devicesFile:join(dir,'devices')})
const wsUrl='ws://127.0.0.1:'+await server.start(0,'127.0.0.1')
const peer=new WebSocket(wsUrl)
let socket,joined=false,status='',recovered=0,requests=0
const received=[],latencies=[]
const content=i=>['原定七点到车站','原来从西门进','更正为九点到码头','确认走东门'].map(text=>i+' '+text+'，'+'说明'.repeat(75)+'。')
peer.onmessage=e=>{
  const f=JSON.parse(e.data)
  if(f.type==='assign') peer.send(JSON.stringify({type:'join',roomId:'nebula'}))
  if(f.type==='joined') joined=true
  if(f.type==='message' && f.badge) received.push(f.text)
}
const runner=createBotRunner({bot:{name:'Nova',id:'nova',persona:'向导',roomId:'nebula',chattiness:100,model:'mock'},
  provider:{apiKey:'local',baseUrl:'http://localhost'},wsUrl,humanize:true,rng:()=>.35,humanizeRng:()=>.7,
  WebSocketImpl:class extends WebSocket {constructor(url){super(url);socket=this}},
  onState:patch=>{if(patch.status) status=patch.status},
  fetchImpl:async()=>Response.json({choices:[{message:{content:content(++requests).join('')}}],usage:{prompt_tokens:10,completion_tokens:800}})})
async function until(condition,limit) {
  const start=Date.now()
  while(!condition()){
    if(Date.now()-start>limit)throw Error('Timeout after '+requests+' requests, status '+status)
    await sleep(25)
  }
}
try {
  runner.start()
  await until(()=>joined && status==='open',10000)
  for(let n=1;n<=rounds;n++){
    const begin=Date.now()
    peer.send(JSON.stringify({type:'message',text:'@Nova 请详细说明第'+n+'轮安排'}))
    await until(()=>received.length>=4 && runner.tools.snapshot().answer?.id===4*n-3,90000)
    if(requests!==n || received.join('')!==content(n).join('')) throw Error('Lost or duplicated segments in round '+n)
    received.length=0
    latencies.push(Date.now()-begin)
    if(n%3===0 || n===rounds){
      const current=socket
      current.close()
      await until(()=>socket!==current && status==='open',10000)
      recovered++
    }
    if(n%10===0) console.log(JSON.stringify({round:n,recovered,rss:process.memoryUsage().rss}))
  }
  latencies.sort((a,b)=>a-b)
  console.log(JSON.stringify({rounds,requests,recovered,p95Ms:latencies[Math.ceil(.95*rounds)-1]}))
} finally {
  runner.stop()
  peer.close()
  await server.close()
  rmSync(dir,{recursive:true,force:true})
}
