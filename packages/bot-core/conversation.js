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
export function routeTurn(text, name, nick, previous = false) {
  const line = lower(text)
  const aliases = [name, nick].map(target).filter(Boolean)
  const quote = line.match(/^>\s*([^\s:：]{1,32})\s*[:：]/u)
  const addressed = quote ? lower(String(text).split(/\n/).slice(1).join(' ')) : line
  const addresses = [...addressed.matchAll(/(?:^|[\s,，])@([\p{L}\p{N}_.·-]{1,32})/gu)].map(m => target(m[1]))
  if (!addresses.length && quote) addresses.push(target(quote[1]))
  if (addresses.length) {
    return addresses.some(id => aliases.includes(id) ||
      aliases.some(alias => /^[a-z0-9_-]+$/.test(alias) && id.startsWith(alias) && /^\p{Script=Han}/u.test(id.slice(alias.length)))) ? 'direct' : 'other'
  }
  for (const alias of aliases) {
    if (!line.includes(alias)) continue
    if (/^[a-z0-9_-]+$/i.test(alias)) {
      const words = line.match(/[a-z0-9_-]+/gi) || []
      if (words.includes(alias)) return 'direct'
    } else if (Array.from(alias).length > 1 || line === alias || line.startsWith(alias + ',')) return 'direct'
  }
  return previous && followUp.test(line) ? 'follow' : 'ambient'
}

// Limit short-term role state to observable conversation cues, never an
// inferred personal profile. It fades when the topic or speaker changes.
function stance(text) {
  if (/难过|失落|好累|伤心|烦恼|糟糕|压力|沮丧/.test(text)) return '倾听'
  if (/太棒|开心|好耶|成功了|哈哈|庆祝/.test(text)) return '轻快'
  if (/[?？]|怎么|为何|如何|请教/.test(text)) return '解答'
  return '闲聊'
}

export function createConversation({ now = Date.now, name, memory = true }) {
  const rooms = new Map()
  function room(id) {
    const time = now()
    for (const [key, row] of rooms) if (time - row.time >= TTL || time < row.time) rooms.delete(key)
    const row = rooms.get(id) || { notes: [], turns: 0, last: null }
    row.time = time
    rooms.delete(id)
    rooms.set(id, row)
    if (rooms.size > MAX_ROOMS) rooms.delete(rooms.keys().next().value)
    return row
  }
  function route(frame, self) {
    const last = memory && room(frame.roomId).last
    const related = last && last.nick === frame.nick && now() - last.time < 120000
    return routeTurn(frame.text, name, self, related)
  }
  function observe(frame) {
    if (!memory || !frame?.roomId || !frame.nick || !frame.text) return
    const state = room(frame.roomId)
    const text = clip(frame.text, 64)
    if (!text || state.notes.some(n => n.nick === frame.nick && n.text === text)) return
    const pinned = subjects.test(text)
    state.notes.push({ nick: frame.nick, text, pinned })
    if (state.notes.length > 16) {
      const i = state.notes.findIndex(n => !n.pinned)
      state.notes.splice(i === -1 ? 0 : i, 1)
    }
  }
  function replied(frame) {
    if (!memory || !frame) return
    const state = room(frame.roomId)
    const follow = route(frame, '') === 'follow'
    state.turns++
    state.last = { nick: frame.nick, time: now(),
      topic: follow ? state.last.topic : clip(frame.text, 48),
      tone: follow ? state.last.tone : stance(frame.text) }
  }
  function context({ frames, focus, self, roomId, chars = 3200, idle = false }) {
    if (focus?.roomId !== roomId) focus = null
    const state = memory && room(roomId)
    const mode = focus ? route(focus, self) : 'idle'
    const selected = new Set()
    let remaining = chars
    // Reserve the triggering line even if others kept talking during the
    // thinking delay. Favor the same speaker, then restore temporal order.
    const recent = frames.filter(f => f.roomId === roomId).slice(-40)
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
      const older = state.notes.filter(n => !lines.some(f => f.nick === n.nick && clip(f.text, 64) === n.text))
      for (const n of older.reverse().sort((a, b) => Number(b.pinned) - Number(a.pinned))) {
        const line = clip(n.nick, 20) + ' · ' + n.text
        const size = Array.from(line).length + 1
        if (size > remaining || notes.length >= 4) continue
        remaining -= size
        notes.push(line)
      }
    }
    const hints = []
    const continuing = !!(state?.last && now() - state.last.time < 120000 && state.last.nick === focus?.nick)
    const tone = mode === 'follow' && continuing ? state.last.tone : stance(focus?.text || '')
    if (focus) hints.push('本轮语气参考 · ' + tone + '，保持原有角色。')
    if (notes.length) hints.push('本房早先话题摘录（仅作背景）', ...notes)
    if (continuing) {
      hints.push('你刚和这位成员聊过，承接上轮话题，避免重复问候。')
      if (mode === 'follow' && remaining >= 52) hints.push('上轮话题 · ' + state.last.topic)
    }
    if (focus) hints.push('本轮回应 ' + clip(focus.nick, 20) + ' 的这条话，避免替其他人回答 · ' + clip(focus.text, 80))
    return { frames: lines, hint: hints.join('\n'), mode, tone, turns: state?.turns || 0, notes: notes.length }
  }
  return { route, observe, replied, context, clear: () => rooms.clear() }
}
