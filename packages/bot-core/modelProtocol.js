// Normalize wire formats at the HTTP boundary. Never put provider bodies,
// headers or prompts into error objects or remote diagnostics.
export function requestFor({ protocol, model, temperature, messages, stream, maxTokens }) {
  const body = { model }
  // A retry may switch between Chat and Responses. Rebuild only attachment
  // parts, keeping the exact same question and authorized evidence.
  if(messages.some(m=>Array.isArray(m.content))) messages=messages.map(message=>{
    if(!Array.isArray(message.content)) return message
    const content=message.content.map(part=>{
      if(protocol==='responses') {
        if(part.type==='text') return {type:'input_text',text:part.text}
        if(part.type==='image_url') return {type:'input_image',image_url:part.image_url.url}
        if(part.type==='input_audio') throw Error('Responses 不支持音频输入')
      } else {
        if(part.type==='input_text') return {type:'text',text:part.text}
        if(part.type==='input_image') return {type:'image_url',image_url:{url:part.image_url}}
      }
      return part
    })
    return {...message,content}
  })
  if (protocol === 'responses') {
    body.input = messages
    body.store = false
    if (maxTokens) body.max_output_tokens = maxTokens
  } else {
    body.messages = messages
    if (protocol !== 'completion') body.temperature = temperature
    if (maxTokens) body[protocol === 'completion' ? 'max_completion_tokens' : 'max_tokens'] = maxTokens
    if (stream) body.stream_options = { include_usage: true }
  }
  if (stream) body.stream = true
  return { path: protocol === 'responses' ? '/responses' : '/chat/completions', body: JSON.stringify(body) }
}

const count = n => Number.isSafeInteger(n) && n > 0 ? n : 0
export function usageOf(data) {
  return {
    promptTokens: count(data?.usage?.prompt_tokens ?? data?.usage?.input_tokens),
    completionTokens: count(data?.usage?.completion_tokens ?? data?.usage?.output_tokens),
  }
}

export function responseText(data, protocol) {
  if (protocol !== 'responses') {
    const choice = data?.choices?.[0]
    return ['length', 'content_filter'].includes(choice?.finish_reason) ? '' : choice?.message?.content
  }
  if (data?.status && data.status !== 'completed') return ''
  if (!Array.isArray(data?.output)) return ''
  return data.output.filter(row => row?.type === 'message' && Array.isArray(row.content))
    .flatMap(row => row.content).filter(part => part?.type === 'output_text' && typeof part.text === 'string')
    .map(part => part.text).join('')
}

// Split SSE events, not TCP chunks. A dangling/incomplete stream must never
// send a partial answer or silently cause a second billable request.
export async function readStream(body, protocol, onDelta, signal) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let raw = ''
  let bytes = 0
  let text = ''
  let usage
  let done = false
  let incomplete = false
  function consume(event) {
    const rawData = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart()).join('\n')
    if (!rawData) return
    if (rawData === '[DONE]') {
      if (protocol !== 'responses') done = true
      return
    }
    const data = JSON.parse(rawData)
    if (data.error || ['error', 'response.failed'].includes(data.type)) throw Error()
    if (data.type === 'response.incomplete') {
      if (!data.response?.usage) throw Error()
      usage = data.response.usage
      incomplete = done = true
      return
    }
    let delta
    if (protocol === 'responses') {
      if (data.type === 'response.output_text.delta') delta = data.delta
      if (data.type === 'response.completed') {
        if (data.response?.status && data.response.status !== 'completed') throw Error()
        usage = data.response?.usage
        if (!text) text = responseText(data.response, protocol)
        done = true
      }
    } else {
      if (data.usage) usage = data.usage
      if (['length', 'content_filter'].includes(data.choices?.[0]?.finish_reason)) incomplete = true
      delta = data.choices?.[0]?.delta?.content
    }
    if (typeof delta === 'string' && delta) {
      text += delta
      onDelta?.(delta)
    }
  }
  const abort = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    while (!done) {
      if (signal.aborted) throw Error()
      const next = await reader.read()
      if (next.done) {
        consume(raw + decoder.decode())
        break
      }
      bytes += next.value.byteLength
      if (bytes > 2 * 1024 * 1024) throw Error()
      raw += decoder.decode(next.value, { stream: true })
      const events = raw.split(/\r?\n\r?\n/)
      raw = events.pop()
      for (const event of events) {
        consume(event)
        if (done) break
      }
    }
    if (!done || signal.aborted) throw Error()
    return { text: incomplete ? '' : text, ...usageOf({ usage }) }
  } finally {
    signal.removeEventListener('abort', abort)
    abort()
    reader.releaseLock()
  }
}
