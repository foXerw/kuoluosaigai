// A runner serializes its own turns. Count writes conservatively on legacy
// servers, too. A failed network write never advances the minute window.
export function minuteWindow(now) {
  let times=[]
  function delay(count) {
    const t=now()
    times=times.filter(at=>at+60500>t)
    const oldest=times[times.length+count-11]
    return oldest===undefined ? 0 : oldest+60500-t
  }
  return {
    delay,
    wrote() { delay(1); times.push(now()) },
    reset() { times=[] },
  }
}

export function pause(ms, signal) {
  return new Promise(resolve=>{
    if(signal.aborted) return resolve()
    const timer=setTimeout(done,ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort',done)
      resolve()
    }
    signal.addEventListener('abort',done,{once:true})
  })
}

// A turn is visible in feedback/history only when every segment has a
// matching server echo. Unconfirmed local rows never become model input.
export function deliveryTracker({buffer,confirmed,changed,problem}) {
  const pending=new Map()
  const locals=new WeakSet()
  function finish(turn,reason) {
    if (turn.finished) return
    turn.finished=true
    clearTimeout(turn.timer)
    const remove=new Set()
    for(const [key,row] of pending) {
      if(row.turn!==turn) continue
      remove.add(row.local)
      pending.delete(key)
    }
    if(remove.size) buffer.replace(buffer.all().filter(x=>!remove.has(x)))
    if(!reason) confirmed(turn)
    else problem(turn.ids.filter(Boolean).length ? 'partial' : reason)
    changed(remove.size)
    turn.resolve?.(!reason)
  }
  return {
    isPending: row=>locals.has(row),
    track(receipt,local,turn,index) {
      pending.set(receipt,{local,turn,index})
      locals.add(local)
      if(!turn.timer) {
        turn.timer=setTimeout(()=>finish(turn,'unconfirmed'),12000)
        turn.timer.unref?.()
      }
    },
    settle(frame,rejected=false) {
      const row=pending.get(frame.requestId)
      if(!row) return
      const {local,turn,index}=row
      if(rejected) return finish(turn,'rejected')
      if(frame.text!==local.text || frame.badge!==local.badge ||
         typeof frame.id!=='string' || !frame.id || !Number.isFinite(frame.ts) ||
         turn.ids.includes(frame.id)) return
      pending.delete(frame.requestId)
      const list=buffer.all()
      const i=list.indexOf(local)
      if(i>=0) {
        list[i]={...local,id:frame.id,ts:frame.ts,...(frame.replyTo?{replyTo:frame.replyTo}:{})}
        buffer.replace(list)
      }
      turn.delivered[index]=frame.text
      turn.ids[index]=frame.id
      if(turn.ids.filter(Boolean).length===turn.expected) finish(turn)
      else changed(0)
    },
    interrupt() {
      for(const {turn} of pending.values()) finish(turn,'unconfirmed')
    },
    finish,
  }
}
