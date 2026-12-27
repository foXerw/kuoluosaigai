function memoryStorage() {
  const m = new Map()
  return {
    memoryOnly: true,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)) },
    removeItem: (k) => { m.delete(k) },
  }
}

/** localStorage 在隐私模式/沙箱里可能**访问属性就抛**，不能让它炸掉 App 启动。 */
export function safeStorage(name = 'localStorage') {
  try {
    const s = globalThis[name]
    s.getItem('kuoluosaigai:probe')
    return s
  } catch (e) {
    return memoryStorage()
  }
}
