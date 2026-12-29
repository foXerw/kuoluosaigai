import { intentFor } from './intent.js'

export const profileDefaults = {
  mode: 'adaptive', strategy: 'balanced', preflight: false,
  baseMedia: 'auto', advancedMedia: 'auto', fallbackMedia: 'auto',
  advancedProtocol:'', fallbackProtocol:'',
  advancedProvider: '', fallbackProvider: '',
  advancedInput: '', advancedOutput: '', fallbackInput: '', fallbackOutput: '',
}
export function validProfiles(g) {
  if (!['adaptive','fast','chat','deep'].includes(g.mode) || typeof g.preflight !== 'boolean' ||
    !['balanced','quality','cost','speed'].includes(g.strategy)) return false
  if (!['base','advanced','fallback'].every(key=>['auto','text','image','audio','both'].includes(g[key+'Media']))) return false
  return ['advanced','fallback'].every(key=>{
    const provider = g[key+'Provider']
    const input = g[key+'Input'], output = g[key+'Output']
    return ['','chat','completion','responses'].includes(g[key+'Protocol'] ?? '') && typeof provider === 'string' && /^[a-zA-Z0-9_.-]{0,80}$/.test(provider) &&
      ((input === '' && output === '') || ([input,output].every(n=>Number.isFinite(n) && n>=0 && n<=1e9) &&
        input+output>=1e-12))
  })
}

function accepts(capability, media, protocol) {
  if (!media) return true
  const required = [media].flat()[0].type.split('/')[0]
  return !(required==='audio' && protocol==='responses') &&
    ['auto', 'both', required].includes(capability)
}

// A profile contains a reference to a separately stored connection, never a key.
export function router({ bot, provider, resolveProvider, settings:g, now }) {
  const stats = new Map()
  const base = { key:'base', protocol:g.protocol, model:bot.model, provider, prices: bot.budget }
  function profile(key) {
    if (key==='base') return base
    const model = g[key+'Model']
    if (!model) return null
    const id = g[key+'Provider']
    const connection = id ? resolveProvider?.(id) : provider
    if (!connection?.apiKey || !connection?.baseUrl) return null
    const prices = g[key+'Input'] === '' ? bot.budget : {input:g[key+'Input'],output:g[key+'Output']}
    return { key, model, protocol:g[key+'Protocol'] || g.protocol, provider:connection, prices }
  }
  function select(job) {
    const intent = intentFor(job,g.mode)
    const fits = p => p && accepts(g[p.key+'Media'],job.media,p.protocol)
    const live = p => !(stats.get(p.key)?.until > now())
    const options = [base,profile('advanced')].filter(fits)
    const ready = options.filter(live)
    const candidates = ready.length ? ready : options
    let main = candidates[0]
    if (candidates.length > 1) {
      const advanced = candidates[1]
      if (g.strategy === 'cost' && main.prices && advanced.prices) {
        const price = p => p.prices.input * 2 + p.prices.output
        if (price(advanced) < price(main)) main = advanced
      } else if (g.strategy === 'speed') {
        // Observe each endpoint on real tasks only, without extra probes.
        if (stats.has(main.key) && (!stats.has(advanced.key) ||
          (stats.get(advanced.key)?.ms ?? Infinity) < (stats.get(main.key)?.ms ?? Infinity))) main = advanced
      } else if (intent.detail || g.strategy === 'quality') main = advanced
    }
    let backup = profile('fallback')
    if (!fits(backup) || !live(backup)) backup = null
    if (!main || (!live(main) && backup)) { main = backup; backup = null }
    if (!main) throw Error('没有支持此输入的模型，请检查模型能力与服务商')
    if (g.advancedProvider && g.advancedModel && !profile('advanced')) throw Error('进阶服务商不可用，请重新选择')
    return { main, backup }
  }
  function observe(key, ms, failed = false) {
    stats.set(key,failed ? {until:now()+30000} : {ms})
  }
  return { select, observe }
}

// Conservative planning allowance, not a provider-specific tokenizer.
// Media and protocol surcharges still need a provider-side ceiling.
export function forecast(messages, g) {
  let bytes = 0
  for (const m of messages) for (const part of [m.content].flat()) {
    const text = typeof part === 'string' ? part : part.text
    bytes += text ? new TextEncoder().encode(text).length + 32 : 8192
  }
  return {promptTokens: bytes + 128, completionTokens:g.maxTokens}
}
