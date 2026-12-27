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
    withSharedLock: task => locks?.request ? locks.request(CONFIG_KEY + ':pool', task) : task(),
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
        const match = p => p.id === bot.providerId
        const active = baseline.providers.find(match)
        const saved = disk.providers.find(match)
        return active?.baseUrl === saved?.baseUrl && active?.apiKey === saved?.apiKey
      })
    },
    canStart(id) {
      if (pending) return false
      return current(disk => {
        if (!equal(baseline.sharedBudget, disk.sharedBudget)) return false
        const bot = baseline.bots.find(b => b.id === id)
        const provider = p => p.id === bot.providerId
        return !!bot && sameBot(bot, disk.bots.find(b => b.id === id)) &&
          equal(baseline.providers.find(provider), disk.providers.find(provider))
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
