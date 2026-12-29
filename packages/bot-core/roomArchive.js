// Saving and replacing an event always requires a local operator action.
// The public nickname is a conversational label, never an identity claim.
export function roomArchive({readEvents, saveEvents, now}) {
  const day=86400000
  function entries(room) {
    if(!room) return []
    const all=readEvents?.(room) || []
    const alive=all.filter(e=>e && e.expires>now() && e.saved<=now() &&
      typeof e.nick==='string' && typeof e.source==='string' && typeof e.text==='string' &&
      e.text.length<=320 && Array.isArray(e.sources)).slice(-12)
    if(alive.length!==all.length) saveEvents?.(room,alive)
    return alive
  }
  function write(room,list) {
    if(list.length>12 || !saveEvents?.(room,list)) throw Error('保存失败，请检查本机存储或先删除部分行程')
  }
  return {
    entries,
    save(room,note,days) {
      if(!note?.source || note.type!=='行程' || note.ambiguous || note.cancelled ||
         ![1,7,30].includes(days)) throw Error('请选择仍有效的行程和保存天数')
      const {nick,date,time,place,activity,text,source}=note
      const saved=now(), sources=(note.sources||[source]).slice(-8)
      const list=entries(room).filter(x=>x.source!==source && x.source!==note.archiveId && !sources.includes(x.source))
      write(room,[...list,{nick,date,time,place,activity,text,source,sources,saved,expires:saved+days*day}])
    },
    remove(room,source) {
      write(room,source ? entries(room).filter(x=>x.source!==source) : [])
    },
    recall(room,notes) {
      return entries(room).filter(e=>!notes.some(n=>n.archiveId===e.source || n.sources?.includes(e.source)))
        .map(e=>({...e,type:'行程',pinned:true,archiveId:e.source,frame:{id:e.source}}))
    },
  }
}
