// Wait briefly for the same broadcast on sibling sockets. The candidate list
// is private to this process. A submitted job must recheck room and limits.
export function coordination(now) {
  const ballots = new Map()
  return function offer(frame, bot, direct, run) {
    if (!frame.id || frame.replyTo) return false
    const text = frame.text.normalize('NFKC')
    const multi = direct && (text.match(/@/g) || []).length > 1
    const each = multi && /分别|依次|轮流|各自|各说|各答|都回答|补充观点|each|one by one/i.test(text)
    const subject = /编程|代码|程序|debug|函数/i.test(text) ? /程序|编程|开发|代码|code/i :
      /难过|难受|不开心/.test(text) ? /倾听|陪伴|安慰|心理/ :
        /查一下|百科|知识|查询/.test(text) ? /知识|百科|答疑|研究/ : null
    if (!multi && (!subject || direct)) return false
    const key = frame.roomId + '/' + frame.id
    let ballot = ballots.get(key)
    if (!ballot) {
      ballot = { list: [], until: now()+60000 }
      ballots.set(key,ballot)
      if (ballots.size > 256) ballots.delete(ballots.keys().next().value)
      const b = ballot
      setTimeout(() => {
        if (ballots.get(key) !== b) return
        b.closed = true
        const candidates = b.list.splice(0).sort((x,y)=>y.score-x.score || x.position-y.position)
        let count = 0
        function next(outcome) {
          if (outcome === 'cancel' || now() >= b.until || (!each && (outcome === 'sent' || count >= 2))) return
          while (candidates.length) {
            const candidate = candidates.shift()
            count++
            if (candidate.run(next)) return
          }
        }
        next()
      }, 45)
    }
    if (!ballot.closed && !ballot.list.some(row=>row.id===bot.id)) {
      const position = text.toLowerCase().indexOf('@'+bot.name.toLowerCase())
      ballot.list.push({ id:bot.id, run, score: Number(!!subject?.test(bot.name+' '+bot.persona)),
        position: position < 0 ? Infinity : position })
    }
    return true
  }
}
