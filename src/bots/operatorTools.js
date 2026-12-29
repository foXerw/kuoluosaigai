// Operator clicks are the only way to run these tools. Never evaluate code,
// fetch model-provided links or pass provider credentials to another endpoint.
export function calculate(source) {
  const s=source.trim().replaceAll('×','*').replaceAll('÷','/')
  if(!s || s.length>100) throw Error('请输入 1 至 100 字的算式')
  let i=0
  function peek() { while(i<s.length && /\s/.test(s[i])) i++; return s[i] }
  function factor() {
    const op=peek()
    if(op==='-' || op==='+') { i++; return (op==='-' ? -1 : 1)*factor() }
    if(op==='(') {
      i++
      const value=sum()
      if(peek()!==')') throw Error('括号不匹配')
      i++
      return value
    }
    const n=s.slice(i).match(/^(?:\d+(?:\.\d*)?|\.\d+)/)?.[0]
    if(!n) throw Error('仅支持数字、四则运算及括号')
    i+=n.length
    return Number(n)
  }
  function product() {
    let v=factor()
    while(['*','/'].includes(peek())) {
      const sign=s[i++], n=factor()
      if(sign==='/' && !n) throw Error('除数不能为零')
      v=sign==='*' ? v*n : v/n
    }
    return v
  }
  function sum() {
    let v=product()
    while(['+','-'].includes(peek())) {
      const sign=s[i++]
      v+=sign==='+' ? product() : -product()
    }
    return v
  }
  const result=sum()
  if(peek() || !Number.isFinite(result)) throw Error('算式无效或数字过大')
  return Number(result.toPrecision(14))
}

const privateRequest={credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'}
export async function weather(city,signal,fetcher=fetch) {
  if(!city.trim() || city.length>50) throw Error('请输入城市名')
  const get=async url=>{
    const r=await fetcher(url,{...privateRequest,signal})
    if(!r.ok) throw Error('天气服务暂不可用')
    return r.json()
  }
  const location=(await get('https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&name='+encodeURIComponent(city.trim()))).results?.[0]
  if(!Number.isFinite(location?.latitude)||!Number.isFinite(location?.longitude)) throw Error('没有找到城市')
  const params=new URLSearchParams({latitude:location.latitude,longitude:location.longitude,current:'temperature_2m,precipitation,wind_speed_10m',timezone:'auto'})
  const {current:w,timezone}=await get('https://api.open-meteo.com/v1/forecast?'+params)
  if(!w?.time || ![w.temperature_2m,w.precipitation,w.wind_speed_10m].every(Number.isFinite)) throw Error('天气数据不完整')
  return ('Open-Meteo · '+[location.country,location.admin1,location.name].filter(Boolean).join(' ')+' · '+w.time+' '+timezone+
    ' 气温 '+w.temperature_2m+' °C，降水 '+w.precipitation+' mm，风速 '+w.wind_speed_10m+' km/h').slice(0,500)
}

function cosine(a,b) {
  if(!Array.isArray(a)||!a.length||a.length>8192||!Array.isArray(b)||a.length!==b.length||
      !a.every(Number.isFinite)||!b.every(Number.isFinite)) throw Error('向量格式错误')
  const norm=Math.hypot(...a)*Math.hypot(...b)
  return norm ? a.reduce((s,n,i)=>s+n*b[i],0)/norm : 0
}

// Optional local OpenAI-compatible embeddings. The list is bounded by the
// same 12,000-character knowledge limit and never contains chat history.
export async function hybrid({origin,model,query,rows,lexical},signal,fetcher=fetch) {
  const url=new URL(origin)
  if(!['http:','https:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname!=='/' || url.search || url.hash) throw Error('请填写本机服务的根地址与端口')
  if(!model.trim() || !query.trim() || !rows.length || rows.length>40) throw Error('请填写问题、模型，并检查资料条数')
  const input=[query,...rows]
  const r=await fetcher(url.origin+'/v1/embeddings',{...privateRequest,signal,method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({model,input})})
  if(!r.ok) throw Error('本机向量服务未响应')
  const {data}=await r.json()
  if(!Array.isArray(data)||data.length!==input.length) throw Error('向量条数不符')
  data.sort((a,b)=>a.index-b.index)
  if(!data.every((item,i)=>item.index===i)) throw Error('向量序号不符')
  return rows.map((text,i)=>{
    const semantic=cosine(data[0].embedding,data[i+1].embedding)
    const rank=lexical.indexOf(text)
    return {text,semantic,score:semantic+(rank<0?0:.25/(rank+1))}
  }).filter(row=>row.score>=.52).sort((a,b)=>b.score-a.score).slice(0,3).map(row=>row.text)
}
