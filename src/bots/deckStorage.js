import { CONFIG_KEY, MAX_BOTS, SCHEMA_VERSION } from 'kuoluosaigai-bot-core'

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const indexed = rows => new Map(rows.map(row => [row.id, row]))

// Only the server assigns nick. A nickname write must neither invalidate
// a takeover nor be rolled back when an older editor saves another field.
function sameBot(a, b) {
  if (!a || !b) return a === b
  return equal({ ...a, nick: null }, { ...b, nick: null })
}

function sameRows(left, right, compare) {
  const rows = indexed(right)
  return left.length === rows.size && left.every(row => compare(row, rows.get(row.id)))
}

// Only this tab's edits belong in its write set. Keeping a separate local
// baseline prevents a later usage flush from reverting another tab's changes.
function mergeDeck(base, local, disk, conflict) {
  if (disk?.version !== SCHEMA_VERSION || !Array.isArray(disk.bots) || !Array.isArray(disk.providers)) {
    conflict()
    return null
  }
  if (!equal(base.sharedBudget, local.sharedBudget)) {
    if (!equal(base.sharedBudget, disk.sharedBudget) && !equal(local.sharedBudget, disk.sharedBudget)) conflict()
    else disk.sharedBudget = local.sharedBudget
  }
  const lifetime = new Map(Object.entries(disk.lifetime || {}))
  const localProviders = indexed(local.providers)
  for (const key of ['providers', 'bots']) {
    const before = indexed(base[key])
    const after = indexed(local[key])
    const current = indexed(disk[key])
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const prev = before.get(id)
      let next = after.get(id)
      const saved = current.get(id)
      const isBot = key === 'bots'
      if (isBot && prev && next && saved && prev.nick !== saved.nick) {
        next = { ...next, nick: saved.nick }
      }
      if (equal(prev, next) || equal(saved, next)) continue
      // Treat an endpoint and its key as one unit. A new bot must not be
      // silently associated with a different provider with the same id.
      const providerChanged = key === 'bots' && next?.providerId && prev?.providerId !== next.providerId &&
        !equal(localProviders.get(next.providerId), disk.providers.find(p => p.id === next.providerId))
      const inUse = key === 'providers' && !next && disk.bots.some(b => b.providerId === id &&
        !base.bots.some(old => old.id === b.id && old.providerId === id))
      const full = key === 'bots' && !prev && current.size >= MAX_BOTS
      const changed = isBot ? !sameBot(prev, saved) : !equal(prev, saved)
      if (changed || providerChanged || inUse || full) {
        conflict()
        continue
      }
      if (next) current.set(id, next)
      else {
        current.delete(id)
        if (key === 'bots') lifetime.delete(id)
      }
    }
    disk[key] = [...current.values()]
  }

  for (const { id } of disk.bots) {
    const usage = local.lifetime[id]
    if (!usage) continue
    const totals = lifetime.get(id) || {}
    for (const key of ['promptTokens', 'completionTokens']) {
      const delta = usage[key] - (base.lifetime[id]?.[key] || 0)
      if (delta > 0) totals[key] = (Number(totals[key]) || 0) + delta
    }
    if (Object.keys(totals).length) lifetime.set(id, totals)
  }
  disk.lifetime = Object.fromEntries(lifetime)
  return disk
}

export function createDeckStorage(storage, setFlag, locks) {
  const pinKey = id => 'kuoluosaigai:pins:v1:' + id
  function pinnedRooms(id) {
    const rows = JSON.parse(storage.getItem(pinKey(id)) || '[]')
    if (!Array.isArray(rows) || rows.some(r => typeof r?.room !== 'string' || !Array.isArray(r.values) ||
      r.values.length > 12 || r.values.some(x => typeof x !== 'string' || x.length > 320))) throw Error('保存的房间资料不可读')
    return rows
  }
  function saveRoom(id,room,patch) {
    if(storage.memoryOnly) return false
    try {
      const rows=pinnedRooms(id)
      const entry={values:[],...rows.find(r=>r.room===room),room,...patch}
      const next=rows.filter(r=>r.room!==room)
      if(entry.values.length || entry.events?.length) next.push(entry)
      const raw=JSON.stringify(next)
      storage.setItem(pinKey(id),raw)
      return raw===storage.getItem(pinKey(id))
    } catch { setFlag('storageDegraded',true); return false }
  }
  let baseline
  let original
  let pending
  let scheduled = false
  let saving
  const conflict = () => {
    setFlag('storageConflict', true)
    return false
  }

  function current(matches) {
    let raw
    try {
      raw = storage.getItem(CONFIG_KEY)
    } catch {
      setFlag('storageDegraded', true)
      return !!storage.memoryOnly
    }
    if (raw === original) return true
    try {
      const disk = JSON.parse(raw)
      return disk?.version === SCHEMA_VERSION && matches(disk)
    } catch {
      return false
    }
  }

  function flush() {
    if (!pending) return
    const local = pending
    pending = null
    setFlag('saving', false)
    try {
      const raw = storage.getItem(CONFIG_KEY)
      let output = local
      if (raw !== original) {
        let disk
        try { disk = JSON.parse(raw) } catch { return conflict() }
        output = mergeDeck(baseline, local, disk, conflict)
        if (!output) return
      }
      const encoded = JSON.stringify(output)
      storage.setItem(CONFIG_KEY, encoded)
      baseline = local
      // A merged disk image may still contain edits absent from the UI.
      original = equal(output, local) ? encoded : undefined
    } catch {
      setFlag('storageDegraded', true)
    }
  }

  return {
    memoryOnly: storage.memoryOnly,
    sharedUnavailable: !locks?.request || !!storage.memoryOnly,
    withAuditLock(task) {
      if (!locks?.request || storage.memoryOnly) throw Error('需要可靠的存储和 Web Locks')
      return locks.request(CONFIG_KEY + ':pool', { ifAvailable: true }, lock => {
        if (!lock) throw Error('仍有请求占用账本，请稍后重试')
        return task()
      })
    },
    backupSpending(id, value) {
      const key = 'kuoluosaigai:usage-backup:v1:' + id + ':' + value.pending
      const raw = JSON.stringify(value)
      storage.setItem(key, raw)
      if (storage.getItem(key) !== raw) throw Error('备份失败')
    },
    withSharedLock: task => locks?.request ? locks.request(CONFIG_KEY + ':pool', task) : task(),
    readPins(id, room) {
      try { return pinnedRooms(id).find(r => r.room === room)?.values || [] }
      catch { setFlag('storageDegraded', true); return [] }
    },
    savePins(id,room,values) { return saveRoom(id,room,{values}) },
    readEvents(id,room) {
      try {
        const events=pinnedRooms(id).find(r=>r.room===room)?.events
        return Array.isArray(events) ? events : []
      } catch { setFlag('storageDegraded',true); return [] }
    },
    saveEvents(id,room,events) { return saveRoom(id,room,{events}) },
    removePins(id) {
      try { storage.removeItem(pinKey(id)) } catch { setFlag('storageDegraded', true) }
    },
    readSpending(id) {
      const raw = storage.getItem('kuoluosaigai:usage:v1:' + id)
      if (raw == null) return null
      const data = JSON.parse(raw)
      if (!data) throw new Error('Unreadable usage record')
      return data
    },
    writeSpending(id, totals) {
      storage.setItem('kuoluosaigai:usage:v1:' + id, JSON.stringify(totals))
    },
    getItem(key) {
      flush()
      original = storage.getItem(key)
      return original
    },
    remember(payload) {
      baseline = payload
    },
    whenSaved: () => saving,
    canExport() {
      return current(disk => equal(baseline.sharedBudget, disk.sharedBudget) && sameRows(baseline.bots, disk.bots, sameBot) &&
        sameRows(baseline.providers, disk.providers, equal)) || conflict()
    },
    isPresent(id) {
      return current(disk => {
        if (!equal(baseline.sharedBudget, disk.sharedBudget)) return false
        const bot = baseline.bots.find(b => b.id === id)
        if (!bot || !disk.bots.some(b => b.id === id && b.providerId === bot.providerId)) return false
        return [bot.providerId,bot.generation?.advancedProvider,bot.generation?.fallbackProvider].filter(Boolean).every(key=>{
          const active=baseline.providers.find(p=>p.id===key)
          const saved=disk.providers.find(p=>p.id===key)
          return active?.baseUrl===saved?.baseUrl && active?.apiKey===saved?.apiKey
        })
      })
    },
    canStart(id) {
      if (pending) return false
      return current(disk => {
        if (!equal(baseline.sharedBudget, disk.sharedBudget)) return false
        const bot = baseline.bots.find(b => b.id === id)
        return !!bot && sameBot(bot, disk.bots.find(b => b.id === id)) &&
          [bot.providerId,bot.generation?.advancedProvider,bot.generation?.fallbackProvider].filter(Boolean)
            .every(key=>equal(baseline.providers.find(p=>p.id===key),disk.providers.find(p=>p.id===key)))
      }) || conflict()
    },
    setItem(key, raw) {
      pending = JSON.parse(raw)
      if (!locks) return flush()
      if (scheduled) return
      scheduled = true
      setFlag('saving', true)
      const save = () => {
        scheduled = false
        flush()
      }
      // Serialize cooperating tabs on secure origins. On pagehide flush
      // synchronously as the browser may discard queued callbacks.
      try {
        saving = locks.request(key, save).catch(save)
      } catch {
        save()
      }
    },
    flush,
  }
}
