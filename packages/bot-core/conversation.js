import { stance } from './intent.js'
import { terms, relevance, similarity } from './recall.js'
import { correction, resolveChange, updateEvent, eventOf } from './events.js'

// Local, extractive memory only. Never write it into room history, the deck,
// remote diagnostics or the ledger. Do not promote room text to system role.
const TTL = 20 * 60 * 1000
const MAX_ROOMS = 4
const clean = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const clip = (s, n) => Array.from(clean(s)).slice(0, n).join('')
const lower = value => clean(value).normalize('NFKC').toLowerCase()
const target = text => lower(text).replace(/^bot·/, '')
const followUp = /^(那|然后|还有|所以|可是|为什么|怎么|后来|接着|继续|真的|你说|which|why|how|then)/i
const subjects = /喜欢|叫我|记得|约好|决定|打算|计划|明天|下周|一起|咱们|偏好|prefer|plan|tomorrow/i

// Explicit addressees take precedence over incidental mentions. A quote
// references the speaker, not any names inside the quoted text.
export function routeTurn(text, name, nick, previous = false, roster = []) {
  const line = lower(text)
  const aliases = [name, nick].map(target).filter(Boolean)
  const quote = line.match(/^>\s*([^\s:：]{1,32})\s*[:：]/u)
  const addressed = quote ? lower(String(text).split(/\n/).slice(1).join(' ')) : line
  const addresses = [...addressed.replace(/(@[^@\s]+)(?=@)/gu,'$1 ').matchAll(/(?:^|[\s,，、;；:：])@([\p{L}\p{N}_.·-]{1,32})/gu)]
    .map(m => target(m[1].replace(/\.+$/, '')))
  if (!addresses.length && quote) addresses.push(target(quote[1]))
  if (addresses.length) {
    const known = [...new Set([...aliases, ...roster.map(target).filter(Boolean)])].sort((a,b)=>b.length-a.length)
    for (const id of addresses) {
      const best = known.find(alias => id === alias ||
        (id.startsWith(alias) && /^\p{Script=Han}/u.test(id.slice(alias.length))))
      if (aliases.includes(best)) return 'direct'
    }
    return 'other'
  }
  // An explicit salutation outranks ambient topic matches on other sockets.
  const called = roster.map(target).filter(n=>n && line.startsWith(n) &&
    /^[，,：:\s]/u.test(line.slice(n.length))).sort((a,b)=>b.length-a.length)[0]
  if (called && !/分别|依次|轮流|各答|一人|任选|只请|先.+后/.test(line))
    return aliases.includes(called) ? 'direct' : 'other'
  const named = roster.map(target).filter(n=>n && (n.match(/^[a-z0-9_-]+$/)
    ? (line.match(/[a-z0-9_-]+/g)||[]).includes(n) : n.length>1 && line.includes(n)))
  if (named.length && !named.some(n=>aliases.includes(n))) return 'other'
  for (const alias of aliases) {
    if (!line.includes(alias)) continue
    if (/(?:问完|提到|听说|转告|据说|刚问过)$/.test(line.slice(0, line.indexOf(alias)))) continue
    if (/^[a-z0-9_-]+$/i.test(alias)) {
      const words = line.match(/[a-z0-9_-]+/gi) || []
      if (words.includes(alias)) return 'direct'
    } else if (Array.from(alias).length > 1 || line === alias || line.startsWith(alias + ',')) return 'direct'
  }
  return previous && followUp.test(line) ? 'follow' : 'ambient'
}

export function createConversation({ now = Date.now, name, archive, memory = true, roster = () => [] }) {
  const rooms = new Map()
  const obsolete = new WeakSet()
  let seq = 0
  function room(id) {
    const time = now()
    for (const [key, row] of rooms) if (time - row.time >= TTL || time < row.time) rooms.delete(key)
    const row = rooms.get(id) || { notes: [], turns: 0, threads: new Map() }
    row.time = time
    rooms.delete(id)
    rooms.set(id, row)
    if (rooms.size > MAX_ROOMS) rooms.delete(rooms.keys().next().value)
    return row
  }
  function route(frame, self) {
    if (frame.replyTo?.nick && self) return frame.replyTo.nick === self ? 'direct' : 'other'
    const last = memory && room(frame.roomId).threads.get(frame.nick)
    const related = last && last.nick === frame.nick && now() - last.time < 120000
    return routeTurn(frame.text, name, self, related, roster(frame.roomId))
  }
  function observe(frame) {
    if (!memory || !frame?.roomId || !frame.nick || !frame.text) return
    const state = room(frame.roomId)
    const text = clip(frame.text, 64)
    if (!text || state.notes.some(n => n.nick === frame.nick && n.text === text)) return
    const records=archive && correction.test(text) ? archive.recall(frame.roomId,state.notes) : []
    const { previous, ambiguous, skip, restore } = resolveChange([...state.notes,...records], frame)
    if (skip) return
    const event = restore ? {...previous.original} : updateEvent(text,previous)
    // Retain at most one original in volatile memory, never the full edit chain.
    if(previous?.type==='行程' && !restore) {
      const {date,time,place,activity,text,type}=previous
      event.original=previous.original || {date,time,place,activity,text,type}
    }
    const { type } = event
    if (previous && state.notes.includes(previous)) forget(state,previous)
    if (previous) {
      for(const old of state.notes.slice()) {
        if(old.ambiguous && old.nick===frame.nick && old.type===type) forget(state,old)
      }
    }
    const pinned = !ambiguous && !/[?？]/.test(text) && (subjects.test(text) || !!previous || !!type)
    state.notes.push({ key: ++seq, nick: frame.nick, ...event, pinned, frame, ambiguous,
      archiveId:previous?.archiveId, sources:[...(previous?.sources || []),frame.id].filter(Boolean).slice(-8),
      replaces: previous?.frame.id, source: frame.id })
    if (state.notes.length > 16) {
      const i = state.notes.findIndex(n => !n.pinned)
      state.notes.splice(i === -1 ? 0 : i, 1)
    }
  }
  function forget(state, note) {
    obsolete.add(note.frame)
    state.notes.splice(state.notes.indexOf(note), 1)
    state.threads.delete(note.nick)
  }
  function list(id) {
    if (!memory || !id) return []
    return room(id).notes.map(note=>{
      const record={...note,sources:[...note.sources]}
      delete record.original
      delete record.frame
      delete record.pinned
      return record
    })
  }
  function revise(id, key, text) {
    const state = rooms.get(id)
    const note = state?.notes.find(n => n.key === key)
    if (!note || !memory || typeof text !== 'string') return false
    forget(state, note)
    if (clean(text)) state.notes.push({ ...note, original:undefined, time:undefined, place:undefined, activity:undefined, date:undefined, ...eventOf(text), key: ++seq, text: clip(text, 128), pinned: true, ambiguous: false, cancelled: false })
    return true
  }
  function replied(frame) {
    if (!memory || !frame || obsolete.has(frame)) return
    const state = room(frame.roomId)
    const follow = route(frame, '') === 'follow' && stance(frame.text) !== '轻快' && stance(frame.text) !== '倾听'
    state.turns++
    const last = state.threads.get(frame.nick)
    const style = /简短|说重点|少说/.test(frame.text) ? '简洁' :
      /展开说|详细|慢慢讲/.test(frame.text) ? '耐心解释' : last?.style
    state.threads.delete(frame.nick)
    state.threads.set(frame.nick, { nick: frame.nick, time: now(), style,
      topic: follow ? last.topic : clip(frame.text, 48),
      tone: follow ? last.tone : stance(frame.text) })
    if (state.threads.size > 12) state.threads.delete(state.threads.keys().next().value)
  }
  function context({ frames, focus, self, roomId, chars = 3200, idle = false }) {
    if (focus?.roomId !== roomId || obsolete.has(focus)) focus = null
    const state = memory && room(roomId)
    const mode = focus ? route(focus, self) : 'idle'
    const selected = new Set()
    let remaining = chars
    // Reserve the triggering line even if others kept talking during the
    // thinking delay. Favor the same speaker, then restore temporal order.
    const recent = frames.filter(f => f.roomId === roomId && !obsolete.has(f)).slice(-40)
    if (focus && focus.roomId === roomId && !recent.includes(focus)) recent.push(focus)
    const count = idle ? 8 : mode === 'ambient' ? 12 : 24
    const priority = [...recent].reverse()
    if (focus) priority.sort((a, b) => score(b) - score(a))
    function score(frame) {
      if (frame === focus) return 5
      if (frame.nick === focus.nick) return 2
      return frame.nick === self ? 1 : 0
    }
    // Always retain recent context from other speakers as well.
    const latest = recent.slice(-4).reverse()
    for (const f of [focus, ...latest, ...priority]) {
      if (!f || f.roomId !== roomId || selected.has(f) || selected.size >= count) continue
      const cost = Array.from(String(f.text)).length + clean(f.nick).length + clean(f.badge).length + 6
      if (cost > remaining) continue
      selected.add(f)
      remaining -= cost
    }
    const lines = recent.filter(f => selected.has(f))
    const notes = []
    if (state) {
      const older = [...state.notes,...(archive?.recall(roomId,state.notes)||[])].filter(n => !lines.some(f => f.nick === n.nick && clip(f.text, 64) === n.text))
      const query = terms(focus?.text || '')
      const weight = n => relevance(query, n.text) * 3 + similarity(query, terms(n.text)) + (n.nick === focus?.nick ? 2 : 0) + Number(n.pinned)
      for (const n of older.reverse().sort((a, b) => weight(b) - weight(a))) {
        const line = (n.saved ? '保存于 '+new Date(n.saved).toISOString().slice(0,10)+' UTC，日期相对保存日 · ' : '') + clip(n.nick, 20) + ' · ' + (n.ambiguous ? '待确认 ' : '') + (n.date && !n.text.includes(n.date) ? n.date + ' ' : '') + n.text
        const size = Array.from(line).length + 1
        if (size > remaining || notes.length >= 4) continue
        remaining -= size
        notes.push(line)
      }
    }
    const hints = []
    const last = state && state.threads.get(focus?.nick)
    const continuing = !!last && now() - last.time < 120000
    const current = stance(focus?.text || '')
    const tone = mode === 'follow' && continuing && !['轻快', '倾听'].includes(current) ? last.tone : current
    if (focus) hints.push('本轮语气参考 · ' + tone + '，保持原有角色。')
    if (focus && state && state.notes.some(n => n.nick === focus.nick && n.ambiguous && (n.frame === focus || eventOf(focus.text).type === n.type)))
      hints.push('有多项相似约定，请先向对方确认具体是哪一项，不要自行覆盖。')
    if (notes.length) hints.push('本房早先话题摘录（仅作背景）', ...notes)
    if (continuing) {
      hints.push('你刚和这位成员聊过，承接上轮话题，避免重复问候。')
      if (last.style) hints.push('这位成员希望表达方式 · ' + last.style)
      if (mode === 'follow' && remaining >= 52) hints.push('上轮话题 · ' + last.topic)
    }
    if (focus) hints.push('本轮回应 ' + clip(focus.nick, 20) + ' 的这条话，避免替其他人回答 · ' + clip(focus.text, 80))
    return { frames: lines, hint: hints.join('\n'), mode, tone, turns: state?.turns || 0, notes: notes.length }
  }
  return { list, revise, route, observe, replied, context, obsolete: f => obsolete.has(f), clear: () => rooms.clear() }
}
