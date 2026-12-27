// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { chatCompletion } from 'kuoluosaigai-bot-core'

const input = { provider: { baseUrl: 'https://example.invalid/v1', apiKey: 'test' }, model: 'primary',
  messages: [{ role: 'user', content: '你好' }], maxTokens: 128, sleep: async () => {} }
const usage = { prompt_tokens: 5, completion_tokens: 2 }
const chat = { choices: [{ message: { content: '晚安' } }], usage }
const reply = { text: '晚安', promptTokens: 5, completionTokens: 2 }
function streamOf(events) {
  const bytes = new TextEncoder().encode(events.map(e => 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\r\n\r\n').join(''))
  const stream = new ReadableStream({ start(c) {
    for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3))
    c.close()
  } })
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
}

it.each(['chat', 'completion', 'responses'])('sends the correct output limit and payload for %s', async protocol => {
  const responses = { output: [{ type: 'message', content: [{ type: 'output_text', text: '晚安' }] }],
    status: 'completed', usage: { input_tokens: 5, output_tokens: 2 } }
  const fetchImpl = vi.fn(async () => Response.json(protocol === 'responses' ? responses : chat))
  expect(await chatCompletion({ ...input, protocol, fetchImpl })).toEqual(reply)
  const [url, init] = fetchImpl.mock.calls[0]
  const body = JSON.parse(init.body)
  expect(url).toBe(input.provider.baseUrl + (protocol === 'responses' ? '/responses' : '/chat/completions'))
  if (protocol === 'responses') expect(body).toEqual({ input: input.messages, model: 'primary', store: false, max_output_tokens: 128 })
  if (protocol === 'completion') expect(body).toEqual({ messages: input.messages, model: 'primary', max_completion_tokens: 128 })
  if (protocol === 'chat') expect(body).toEqual({ messages: input.messages, model: 'primary', max_tokens: 128, temperature: 0.9 })
})
it.each(['chat', 'responses'])('reassembles fragmented multibyte %s streams with usage', async protocol => {
  const data = protocol === 'chat'
    ? [...['晚', '安'].map(content => ({ choices: [{ delta: { content } }] })), { usage }, '[DONE]']
    : [...['晚', '安'].map(delta => ({ type: 'response.output_text.delta', delta })),
      { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 5, output_tokens: 2 } } }]
  const seen = []
  const fetchImpl = vi.fn(async () => streamOf(data))
  const result = await chatCompletion({ ...input, protocol, fetchImpl, stream: true, onDelta: d => seen.push(d) })
  expect(result).toEqual(reply)
  expect(seen).toEqual(['晚', '安'])
  expect(JSON.parse(fetchImpl.mock.calls[0][1].body).stream).toBe(true)
})
it('never retries or delivers partial text from a truncated or corrupted stream', async () => {
  for (const event of ['broken', { choices: [{ delta: { content: 'partial' } }] }]) {
    const fetchImpl = vi.fn(async () => streamOf([event]))
    await expect(chatCompletion({ ...input, fetchImpl, stream: true, fallbackModel: 'spare' })).rejects.toMatchObject({ kind: 'bad-response' })
    expect(fetchImpl).toHaveBeenCalledOnce()
  }
})
it('does not post length-limited fragments and keeps billed usage across protocols', async () => {
  const truncated = { choices: [{ message: { content: '半句' }, finish_reason: 'length' }], usage }
  for (const [protocol, stream, response] of [
    ['chat', false, Response.json(truncated)],
    ['chat', true, streamOf([{ choices: [{ delta: { content: '半句' } }] }, truncated, '[DONE]'])],
    ['responses', true, streamOf([{ type: 'response.incomplete', response: { usage } }])],
  ]) {
    const fetchImpl = vi.fn(async () => response)
    await expect(chatCompletion({ ...input, protocol, stream, fetchImpl })).rejects.toMatchObject({
      kind: 'bad-response', usage: { promptTokens: 5, completionTokens: 2 },
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
  }
})
it.each([429, 503])('uses a configured same-endpoint spare after HTTP %i', async status => {
  const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status })).mockResolvedValueOnce(Response.json(chat))
  const result = await chatCompletion({ ...input, fetchImpl, fallbackModel: 'spare' })
  expect(result).toEqual(reply)
  expect(fetchImpl.mock.calls.map(([, init]) => JSON.parse(init.body).model)).toEqual(['primary', 'spare'])
  expect(new Set(fetchImpl.mock.calls.map(([url]) => url)).size).toBe(1)
})
it('never fails over on bad credentials or ambiguous transport errors', async () => {
  for (const attempt of [async () => new Response(null, { status: 401 }), async () => { throw new TypeError() }]) {
    const fetchImpl = vi.fn(attempt)
    await expect(chatCompletion({ ...input, fetchImpl, fallbackModel: 'spare' })).rejects.toThrow()
    expect(fetchImpl.mock.calls.every(([, init]) => JSON.parse(init.body).model === 'primary')).toBe(true)
  }
})
it('cancels a pending stream read without another attempt', async () => {
  const cancel = vi.fn()
  const ac = new AbortController()
  const stream = new ReadableStream({ start(c) {
    c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'))
  }, cancel })
  const fetchImpl = vi.fn(async () => new Response(stream))
  await expect(chatCompletion({ ...input, stream: true, fetchImpl, signal: ac.signal, onDelta: () => ac.abort() }))
    .rejects.toMatchObject({ kind: 'cancelled' })
  expect(fetchImpl).toHaveBeenCalledOnce()
  expect(cancel).toHaveBeenCalledOnce()
})
