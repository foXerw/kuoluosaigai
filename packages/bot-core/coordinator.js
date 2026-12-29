// One ballot per incoming room message. No model request is used to choose a speaker.
function speakerPlan(text) {
  const line = text.normalize('NFKC').toLowerCase()
  const word = '([\\p{L}\\p{N}_.-]+?)'
  const named = new RegExp('(?:只请|只让|仅限|只要|仅请|only)\\s*@?'+word+'(?:\\s*(?:来|说|答|回答|发言|回复)|[，,。！\\s]|$)','u')
  const only = line.match(named)?.[1]
  const order = [...line.matchAll(new RegExp('(?:首先|先|然后|再由|再|后)\\s*@?'+word+'(?=\\s|[。，,！?？]|$|回答|发言|回复|说)','gu'))]
    .map(m=>m[1])
  const single = only || /(?:不用|不要|无需|不必)(?:两位|大家)?(?:分别|轮流|都)|任选|只需一|一个人就|其中一位/.test(line)
  const each = !single && (order.length>=2 || /分别|依次|轮流|各自|各说|各答|都回答|一人(?:说|来)?一|每人|各来|补充观点|\beach\b|one by one/i.test(line))
  const subject = /编程|代码|程序|debug|函数/i.test(line) ? /程序|编程|开发|代码|code/i :
    /难过|难受|不开心/.test(line) ? /倾听|陪伴|安慰|心理/ :
      /查一下|百科|知识|查询/.test(line) ? /知识|百科|答疑|研究/ : null
  return {each,subject,rank(bot) {
    const name=bot.name.normalize('NFKC').toLowerCase()
    const pos=line.indexOf('@'+name)
    const idx=order.indexOf(name)
    if (only && only!==name) return null
    if (line.split(name).slice(1).some(s=>/^\s*(?:先)?(?:不用|不要|别|无需)(?:说话|回答|回复|发言|答)/.test(s))) return null
    return {order:idx<0 ? Infinity : idx, skill:Number(!!subject?.test(bot.name+' '+bot.persona)),pos:pos<0?Infinity:pos}
  }}
}

export function coordination(now) {
  const ballots = new Map()
  return function offer(frame, bot, direct, run, roster=[]) {
    if (!frame.id || frame.replyTo) return false
    const text = frame.text.normalize('NFKC')
    const names=roster.filter(n=>n && text.toLowerCase().includes(n.normalize('NFKC').toLowerCase()))
    const multi = direct && ((text.match(/@/g) || []).length>1 || names.length>1)
    const plan = speakerPlan(text)
    if (!multi && (!plan.subject || direct)) return false
    const key = frame.roomId + '/' + frame.id
    let ballot = ballots.get(key)
    if (!ballot) {
      ballot = { list: [], until: now()+60000 }
      ballots.set(key,ballot)
      if (ballots.size > 256) ballots.delete(ballots.keys().next().value)
      const b = ballot
      setTimeout(() => {
        if (ballots.get(key) !== b) return
        b.closed=true
        const candidates=b.list.splice(0).sort((x,y)=>x.order-y.order ||
          (plan.each ? 0 : y.skill-x.skill) || x.pos-y.pos)
        const totals={calls:0,units:0n}
        const shared={remaining:2,until:b.until,totals}
        let count=0
        function next(outcome) {
          if(outcome==='cancel' || now()>=b.until || (!plan.each &&
            (outcome==='sent' || count>=2 || shared.remaining===0))) return
          while(candidates.length) {
            const candidate=candidates.shift()
            // Leave an attempt for the next speaker instead of retrying twice here.
            const budget=plan.each ? {remaining:2,until:b.until,totals} : shared
            budget.handoff=!plan.each && candidates.length>0
            if(candidate.run(next,budget)) { count++; return }
          }
        }
        next()
      },45)
    }
    const rank=plan.rank(bot)
    if (rank && !ballot.closed && !ballot.list.some(row=>row.id===bot.id || row.name===bot.name))
      ballot.list.push({id:bot.id,name:bot.name,run,...rank})
    return true
  }
}
