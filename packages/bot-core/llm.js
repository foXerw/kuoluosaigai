import { requestFor, usageOf, responseText, readStream } from './modelProtocol.js'

// At most one retry. An explicit overload/rejection can use the configured
// fallback, including a different protocol. Do not retry malformed or interrupted streams.
// - 安全红线 B9/A3：apiKey 只出现在 fetch 的 Authorization 头；LlmError 的 message、
//   自有属性、JSON.stringify 结果不得含 key——detail 只放状态码/err.name 等安全摘要，
//   绝不放 response body 或请求配置。

/** 错误分类：kind ∈ 'auth'|'rate'|'server'|'timeout'|'network'|'bad-response'。message/detail 永不含 apiKey。 */
export class LlmError extends Error {
  constructor(kind, detail = '') {
    super(`LLM 调用失败: ${kind}${detail ? `（${detail}）` : ''}`)
    this.name = 'LlmError'
    this.kind = kind
    this.detail = detail
  }
}

const defaultSleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/** HTTP 状态码 → kind；返回 null 表示不属于直接映射（2xx 或其它 4xx 走 bad-response 路径）。 */
function classifyStatus(status) {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate'
  if (status >= 500) return 'server'
  return null
}

// A billable completion can have no displayable text (e.g. output limit).
// Keep only normalized counts, never the provider body or headers.
function invalidCompletion(detail, usage) {
  const error = new LlmError('bad-response', detail)
  error.usage = usage
  return error
}

async function parseResponse(res, { protocol, stream, onDelta, signal }) {
  const kind = classifyStatus(res.status)
  if (kind) throw new LlmError(kind, 'HTTP ' + res.status)
  if (!res.ok) throw new LlmError('bad-response', 'HTTP ' + res.status)
  let result
  if (stream && !res.headers?.get?.('content-type')?.includes('application/json')) {
    try {
      result = await readStream(res.body, protocol, onDelta, signal)
    } catch {
      throw new LlmError('bad-response', '流式响应不完整')
    }
  } else {
    let data
    try { data = await res.json() } catch {
      if (signal.aborted) throw new LlmError('timeout')
      throw invalidCompletion('响应非 JSON', { promptTokens: 0, completionTokens: 0 })
    }
    result = { text: responseText(data, protocol), ...usageOf(data) }
  }
  const { text, ...usage } = result
  if (typeof text !== 'string' || !text.trim()) throw invalidCompletion('回复正文无效', usage)
  return { text: text.trim(), ...usage }
}

/** 单次请求：AbortController 控超时；fetch 抛出时 AbortError→timeout、其余→network。 */
async function requestOnce({ fetchImpl, url, headers, body, timeoutMs, onRejected, protocol, stream, onDelta, signal }) {
  let resStarted = false
  const ac = new AbortController()
  const abort = () => ac.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    let res
    try {
      res = await fetchImpl(url, { method: 'POST', headers, body, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ac.signal })
    } catch (err) {
      if (err && err.name === 'AbortError') throw new LlmError('timeout', `${timeoutMs}ms`)
      throw new LlmError('network', err && err.name ? String(err.name) : 'unknown')
    }
    resStarted = true
    // Only an explicit negative HTTP response releases the reservation.
    // A lost response may still be billed.
    if (!res.ok && res.status >= 400) onRejected?.()
    return await parseResponse(res, { stream, protocol, onDelta, signal: ac.signal })
  } catch (err) {
    if (err.usage) throw err
    if (signal?.aborted) throw new LlmError('cancelled')
    if (ac.signal.aborted && resStarted) throw new LlmError('bad-response', '响应中断')
    throw err
  } finally {
    signal?.removeEventListener('abort', abort)
    clearTimeout(timer) // 成功/失败都撤定时器，不留悬挂 timer
  }
}

/**
 * OpenAI 兼容 chat/completions 调用。
 * provider = { baseUrl, apiKey }；URL = baseUrl 去尾斜杠 + '/chat/completions'。
 * 返回 { text(trim 后), promptTokens, completionTokens }（usage 缺失记 0）。
 */
export async function chatCompletion({
  provider,
  model,
  messages,
  temperature = 0.9,
  timeoutMs = 30000,
  retryDelayMs = 1000, retryAllowed, fallbackProvider, onFailure,
  protocol = 'chat', fallbackProtocol, stream = false, maxTokens, fallbackModel, onDelta, signal,
  beforeRequest,
  onRejected,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
}) {

  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleep(retryDelayMs)
    if (signal?.aborted) throw new LlmError('cancelled')
    const fallback = !!(fallbackModel && (fallbackModel !== model || fallbackProtocol && fallbackProtocol!==protocol || fallbackProvider && fallbackProvider !== provider) && ['server', 'rate'].includes(lastError?.kind))
    const endpoint = fallback && fallbackProvider ? fallbackProvider : provider
    const base = String(endpoint.baseUrl).replace(/\/+$/, '')
    const headers = {'Content-Type':'application/json', Authorization:'Bearer '+endpoint.apiKey}
    const current = fallback ? fallbackModel : model
    const wire = fallback && fallbackProtocol ? fallbackProtocol : protocol
    const { path, body } = requestFor({ protocol:wire, model: current, temperature, messages, stream, maxTokens })
    beforeRequest?.({ fallback })
    try {
      return await requestOnce({ fetchImpl, url: base + path, headers, body, timeoutMs, onRejected,
        protocol:wire, stream, onDelta, signal })
    } catch (err) {
      const llmError =
        err instanceof LlmError ? err : new LlmError('network', err && err.name ? String(err.name) : 'unknown')
      if (['cancelled', 'auth', 'bad-response'].includes(llmError.kind)) throw llmError
      onFailure?.(fallback, llmError.kind)
      if (retryAllowed && !retryAllowed()) throw llmError
      lastError = llmError
    }
  }
  throw lastError
}
