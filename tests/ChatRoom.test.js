import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ChatRoom from '../src/components/ChatRoom.vue'
import RoomDrawer from '../src/components/RoomDrawer.vue'
import RulesModal from '../src/components/RulesModal.vue'
import { CHANNELS } from '../src/theme/channels'
import { __resetFallbackForTest } from '../src/chat/roomList'

class MockSocket {
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.sent = []
    this.onopen = null
    this.onmessage = null
    this.onclose = null
    this.onerror = null
    MockSocket.instances.push(this)
    setTimeout(() => {
      this.readyState = 1
      if (this.onopen) this.onopen()
    }, 0)
  }
  send(data) {
    this.sent.push(data)
  }
  close() {
    this.readyState = 3
    if (this.onclose) this.onclose()
  }
  emit(frame) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(frame) })
  }
}
MockSocket.instances = []

function flush() {
  return new Promise((r) => setTimeout(r, 0))
}

function framesOf(s) {
  return s.sent.map((d) => JSON.parse(d))
}

const PUBLIC = ['setsubun', 'nebula', 'magenta', 'amber']

// 统一卸载（useChat.test.js 同款模式）：disconnect 清掉重连/历史窗口/notice 定时器，
// 同时摘掉 window keydown 监听并触发色随房的落地色恢复，避免跨用例串扰
const mountedWrappers = []

describe('ChatRoom', () => {
  let channel
  beforeEach(() => {
    MockSocket.instances = []
    global.WebSocket = MockSocket
    sessionStorage.clear()
    localStorage.clear()
    __resetFallbackForTest()
    channel = CHANNELS.find((c) => c.prefix === 'SETSUBUN')
  })
  afterEach(() => {
    while (mountedWrappers.length) {
      try {
        mountedWrappers.pop().unmount()
      } catch {
        // 用例内已手动 unmount
      }
    }
    delete global.WebSocket
    document.documentElement.style.removeProperty('--app-color')
    document.documentElement.style.removeProperty('--app-glow')
  })

  function mountRoom(overrides = {}) {
    const w = mount(ChatRoom, { props: { url: 'ws://x', channel, ...overrides } })
    mountedWrappers.push(w)
    return w
  }

  it('shows a temporary draft entry after removing the still-connected private room', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'abc123', online: 1 })
    await w.vm.$nextTick()
    await w.get('.chat__btn--rooms').trigger('click')
    await w.get('.drawer__row--private .drawer__remove').trigger('click')
    expect(w.find('.drawer__row--private').exists()).toBe(false)
    const field = w.get('.chat__field')
    await field.setValue('original draft')
    s.emit({ type: 'joined', roomId: 'amber', online: 1 })
    await w.vm.$nextTick()
    await field.setValue('current draft')
    expect(w.get('.drawer__row--private').text()).toContain('临时草稿')
    await w.get('.drawer__row--private .draft button').trigger('click')
    expect(w.get('.drawer__row--private textarea').element.value).toBe('original draft')
    w.vm.discardDraft('abc123')
    await w.vm.$nextTick()
    expect(w.find('.drawer__row--private').exists()).toBe(false)
    expect(field.element.value).toBe('current draft')
  })

  it('keeps pending sends protected and reconciles late receipts while viewing a draft', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'abc123', online: 1 })
    await w.vm.$nextTick()
    const field = w.get('.chat__field')
    await field.setValue('first draft')
    await w.get('.chat__input').trigger('submit')
    const { requestId } = framesOf(s).find(f => f.type === 'message')
    await field.setValue('new draft')
    s.emit({ type: 'joined', roomId: 'amber', online: 1 })
    await w.vm.$nextTick()
    await field.setValue('other room')
    await w.get('.chat__btn--rooms').trigger('click')
    await w.get('.drawer__row--private .draft button').trigger('click')
    expect(w.get('.drawer__row--private .draft').text()).toContain('等待确认')
    expect(w.find('.draft .danger').exists()).toBe(false)
    w.vm.discardDraft('abc123')
    s.emit({ type: 'rate', requestId })
    await w.vm.$nextTick()
    const texts = () => w.findAll('.draft textarea').map(el => el.element.value)
    expect(texts()).toEqual(['new draft', 'first draft'])
    await w.get('.draft .danger').trigger('click')
    s.emit({ type: 'sent', requestId })
    await w.vm.$nextTick()
    expect(texts()).toEqual(['new draft'])
    expect(w.get('.drawer__row--private .draft').text()).not.toContain('确认丢弃')
    expect(field.element.value).toBe('other room')
  })


  it('keeps suggestions after talking, refreshes on visibility and expires stale counts', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    const requests = () => framesOf(s).filter(f => f.type === 'counts').length
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get')
    try {
      s.emit({ type: 'joined', roomId: 'setsubun', online: 1 })
      await w.vm.$nextTick()
      s.emit({ type: 'message', roomId: 'setsubun', id: 'first', text: 'hello', ts: 1 })
      s.emit({ type: 'counts', counts: { nebula: 1 }, bots: { nebula: 1 } })
      await w.vm.$nextTick()
      expect(w.get('.chat__alone').text()).toContain('1 BOT')
      expect(w.get('.chat__alone').text()).toContain('星云深处')
      await vi.advanceTimersByTimeAsync(15000)
      expect(requests()).toBe(2)
      await vi.advanceTimersByTimeAsync(15000)
      expect(w.get('.chat__alone').text()).not.toContain('NEBULA')
      hidden.mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(30000)
      expect(requests()).toBe(3)
      hidden.mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
      await w.vm.$nextTick()
      expect(requests()).toBe(4)
      s.emit({ type: 'joined', roomId: 'abc123', online: 1 })
      await vi.advanceTimersByTimeAsync(30000)
      expect(w.find('.chat__alone').exists()).toBe(false)
      expect(requests()).toBe(4)
    } finally {
      hidden.mockRestore()
      vi.useRealTimers()
    }
  })

  it('prefers a channel with other connections and keeps bot disclosure before speech', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'amber', online: 1 })
    s.emit({ type: 'counts', counts: { nebula: 4, magenta: 1 }, bots: { nebula: 4 } })
    await w.vm.$nextTick()
    expect(w.get('.chat__alone').text()).toContain('MAGENTA')
    await w.get('.chat__btn--rooms').trigger('click')
    expect(w.get('.drawer').text()).toContain('4 BOT')
    s.emit({ type: 'presence', roomId: 'amber', online: 2, bots: 1 })
    await w.vm.$nextTick()
    expect(w.get('.chat__meta').text()).toContain('1 BOT')
    expect(w.get('.chat__alone').text()).toContain('MAGENTA')
    expect(w.get('.chat__alone').text()).not.toContain('这里只有你')
    s.emit({ type: 'presence', roomId: 'amber', online: 3, bots: 1 })
    await w.vm.$nextTick()
    expect(w.find('.chat__alone').exists()).toBe(false)
  })

  it('honors custom room caps and explains a race for the last place outside the drawer', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'amber', online: 1 })
    s.emit({ type: 'counts', counts: { magenta: 2, nebula: 1 }, roomCap: 2 })
    await w.vm.$nextTick()
    expect(w.get('.chat__alone button').text()).toContain('NEBULA')
    await w.get('.chat__alone button').trigger('click')
    s.emit({ type: 'join-error', roomId: 'nebula', reason: 'full' })
    await w.vm.$nextTick()
    expect(w.get('[role=alert]').text()).toContain('仍在 AMBER')
    expect(w.get('.chat__alone').text()).not.toContain('NEBULA')
    expect(w.get('.chat__field').element.disabled).toBe(false)
    await w.get('.chat__btn--rooms').trigger('click')
    expect(w.get('.drawer__body').text()).toContain('2 · 已满')
  })

  it('protects open drafts on navigation and marks the original room without revealing text', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    const canLeave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    s.emit({ type: 'joined', roomId: 'amber', online: 1 })
    await w.vm.$nextTick()
    expect(canLeave()).toBe(true)
    await w.get('.chat__field').setValue('only in amber')
    expect(canLeave()).toBe(false)
    s.emit({ type: 'joined', roomId: 'nebula', online: 1 })
    await w.get('.chat__btn--rooms').trigger('click')
    expect(w.get('.drawer').text()).toContain('AMBER · 草稿')
    expect(w.get('.drawer').text()).not.toContain('only in amber')
    expect(w.get('.chat__field').element.value).toBe('')
    s.emit({ type: 'joined', roomId: 'amber', online: 1 })
    await w.vm.$nextTick()
    expect(w.get('.chat__field').element.value).toBe('only in amber')
    await w.get('.chat__field').setValue('')
    expect(canLeave()).toBe(true)
    await w.get('.chat__field').setValue('another')
    w.unmount()
    expect(canLeave()).toBe(true)
  })

  it('requires a new room acknowledgement after reconnect; full rooms do not consume drafts', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'setsubun', online: 1 })
    await w.vm.$nextTick()
    await w.get('.chat__field').setValue('draft')
    vi.useFakeTimers()
    try {
      s.close()
      await vi.advanceTimersByTimeAsync(1100)
      const next = MockSocket.instances[1]
      expect(w.get('.chat__field').element.disabled).toBe(true)
      next.emit({ type: 'join-error', reason: 'full', roomId: 'setsubun' })
      await vi.advanceTimersByTimeAsync(6000)
      expect(w.get('[role=alert]').text()).toContain('ROOM FULL')
      expect(w.get('.chat__meta').text()).not.toContain('connected')
      await w.get('form').trigger('submit')
      expect(framesOf(next).some(f => f.type === 'message')).toBe(false)
      await w.get('[role=alert] button').trigger('click')
      expect(framesOf(next).at(-1)).toEqual({ type: 'join', roomId: 'setsubun' })
      next.emit({ type: 'joined', roomId: 'setsubun', online: 1 })
      await w.vm.$nextTick()
      expect(w.get('.chat__field').element.disabled).toBe(false)
      expect(w.get('.chat__field').element.value).toBe('draft')
      expect(w.find('[role=alert]').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('joins a shared room only on entry, then removes the code from the URL', async () => {
    window.location.hash = 'room=abc123'
    mountRoom()
    await flush()
    expect(framesOf(MockSocket.instances[0])[0]).toEqual({ type: 'join', roomId: 'abc123' })
    expect(window.location.hash).toBe('')
  })

  it('guards Esc and the close button with a draft in another room', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      s.emit({ type: 'joined', roomId: 'setsubun', online: 1 })
      await w.vm.$nextTick()
      await w.get('.chat__field').setValue('keep me')
      s.emit({ type: 'joined', roomId: 'amber', online: 1 })
      await w.vm.$nextTick()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(w.emitted('close')).toBeUndefined()
      confirm.mockReturnValue(true)
      await w.get('.chat__close').trigger('click')
      expect(w.emitted('close')).toHaveLength(1)
    } finally {
      confirm.mockRestore()
    }
  })

  it('shows offline copy and does not connect when url is empty', () => {
    const w = mountRoom({ url: '' })
    expect(w.text()).toContain('channel offline')
    expect(MockSocket.instances).toHaveLength(0)
  })

  it('mount connects and sends a join frame for the channel room', async () => {
    const w = mountRoom()
    await flush()
    // open 后即发出频道 roomId 的 join 帧（v2：连接 ≠ 入房）
    expect(framesOf(MockSocket.instances[0])).toEqual([{ type: 'join', roomId: 'setsubun' }])
    expect(w.text()).toContain('ROOM --') // 尚未 joined：占位
  })

  it('joined frame drives the room indicator and online count; messages render with badge', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'setsubun', online: 5, selfId: 1 })
    s.emit({
      type: 'message',
      id: 'x1',
      ts: Date.now(),
      roomId: 'setsubun',
      nick: 'ANON-7K2Q',
      badge: 'SETSUBUN',
      text: 'hello world',
    })
    await w.vm.$nextTick()
    expect(w.text()).toContain('connected')
    expect(w.text()).toContain('ROOM SETSUBUN') // v2：公共房显示频道 prefix
    expect(w.text()).toContain('hello world')
    expect(w.text()).toContain('5 online')
    expect(w.text()).toContain('SETSUBUN')
    w.unmount() // 清掉 online>1 触发的 2s 历史窗口定时器
  })

  it('addresses the selected nickname without losing a written draft', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'assign', nick: 'ANON-AAAA' })
    s.emit({ type: 'joined', roomId: 'setsubun', online: 1, selfId: 1 })
    s.emit({ type: 'message', roomId: 'setsubun', text: 'hello', nick: 'ANON-BBBB', id: 'm1', ts: 123 })
    await w.vm.$nextTick()
    const field = w.get('.chat__field')
    await field.setValue('@ANON-CCCC 稍等')
    await w.get('.chat__nick').trigger('click')
    expect(field.element.value).toBe('@ANON-BBBB 稍等')
    w.unmount()
  })

  it('treats a private self echo as acceptance without leaking the request ID into history', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'assign', nick: 'ANON-AAAA' })
    s.emit({ type: 'joined', roomId: 'setsubun', online: 1, selfId: 1 })
    await w.vm.$nextTick()
    await w.get('.chat__field').setValue('hello')
    await w.get('form').trigger('submit')
    const frame = framesOf(s).find(f => f.type === 'message')
    expect(frame.privateEcho).toBe(true)
    s.emit({ type: 'message', roomId: 'setsubun', text: 'hello', nick: 'ANON-AAAA',
      requestId: frame.requestId, ts: Date.now(), id: 'a1' })
    await w.vm.$nextTick()
    expect(w.find('.chat__delivery').exists()).toBe(false)
    s.emit({ type: 'history-req', roomId: 'setsubun', from: 7 })
    const reply = framesOf(s).find(f => f.type === 'history-res')
    expect(JSON.stringify(reply)).toContain('hello')
    expect(JSON.stringify(reply)).not.toContain(frame.requestId)
  })

  it('submits on enter, sends a message frame with badge, and clears the field', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'setsubun', online: 1, selfId: 1 })
    await w.vm.$nextTick()
    await w.find('input').setValue('hi there')
    await w.find('form').trigger('submit')
    const sent = framesOf(s)
    expect(sent[0]).toEqual({ type: 'join', roomId: 'setsubun' })
    const frame = sent.find(f => f.type === 'message')
    expect(frame).toMatchObject({ type: 'message', roomId: 'setsubun', text: 'hi there', badge: 'SETSUBUN' })
    expect(frame.requestId).toBeTruthy()
    s.emit({ type: 'sent', requestId: frame.requestId })
    await w.vm.$nextTick()
    expect(w.find('.chat__delivery').exists()).toBe(false)
    expect(w.find('input').element.value).toBe('')
  })

  it('offers a populated public channel without automatically moving a lone visitor', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'setsubun', online: 1, selfId: 1 })
    await w.vm.$nextTick()
    expect(framesOf(s).at(-1)).toEqual({ type: 'counts', roomIds: PUBLIC })
    s.emit({ type: 'counts', counts: { nebula: 3, amber: 0, magenta: 100 } })
    await w.vm.$nextTick()
    expect(w.get('.chat__alone button').text()).toContain('NEBULA')
    expect(framesOf(s).filter(f => f.type === 'join')).toHaveLength(1)
    await w.get('.chat__alone button').trigger('click')
    expect(framesOf(s).at(-1)).toEqual({ type: 'join', roomId: 'nebula' })
  })

  it('counts code points, refuses oversize input, preserves unsent text and the next draft', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'setsubun', online: 1, selfId: 1 })
    await w.vm.$nextTick()
    expect(w.text()).toContain('模型服务商')
    expect(w.text()).toContain('查看频道人数')
    const field = w.get('input')
    await field.setValue('🌙'.repeat(281))
    await w.get('form').trigger('submit')
    expect(w.text()).toContain('281/280')
    expect(framesOf(s).some(f => f.type === 'message')).toBe(false)
    await field.setValue('first')
    await w.get('form').trigger('submit')
    const frame = framesOf(s).at(-1)
    await field.setValue('second')
    s.emit({ type: 'rate', requestId: frame.requestId, ts: 1 })
    await w.vm.$nextTick()
    expect(field.element.value).toBe('second')
    await w.get('.chat__delivery button').trigger('click')
    expect(field.element.value).toBe('first')
    await w.get('.chat__delivery button').trigger('click')
    expect(field.element.value).toBe('second')
  })

  it('restores rate-limited and disconnected drafts in their original room only', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    const join = async roomId => {
      s.emit({ type: 'joined', roomId, online: 1, selfId: 1 })
      await w.vm.$nextTick()
    }
    await join('setsubun')
    const input = w.get('input')
    await input.setValue('original')
    await w.get('form').trigger('submit')
    const { requestId } = framesOf(s).at(-1)
    s.emit({ type: 'rate', requestId, ts: 1 })
    await w.vm.$nextTick()
    expect(input.element.value).toBe('original')
    await join('amber')
    expect(input.element.value).toBe('')
    await join('setsubun')
    await w.get('form').trigger('submit')
    expect(framesOf(s).at(-1).requestId).toBe(requestId)
    s.close()
    await w.vm.$nextTick()
    expect(input.element.value).toBe('original')
  })

  it('reconciles late receipts across rooms without clearing edits or newer drafts', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    const join = async roomId => {
      s.emit({ type: 'joined', roomId, online: 1, selfId: 1 })
      await w.vm.$nextTick()
    }
    await join('abc123')
    const field = w.get('.chat__field')
    vi.useFakeTimers()
    try {
      const submit = async text => {
        await field.setValue(text)
        await w.get('form').trigger('submit')
        return framesOf(s).at(-1).requestId
      }
      const first = await submit('delayed')
      await field.setValue('second')
      await vi.advanceTimersByTimeAsync(10001)
      expect(w.vm.editor.recovery).toHaveLength(1)
      await join('amber')
      await field.setValue('in amber')
      await w.get('.chat__btn--rooms').trigger('click')
      expect(w.get('.drawer__remove').element.disabled).toBe(true)
      s.emit({ type: 'sent', requestId: first })
      expect(field.element.value).toBe('in amber')
      await join('abc123')
      expect(w.vm.editor.recovery).toHaveLength(0)
      expect(field.element.value).toBe('second')
      const second = await submit('second')
      await vi.advanceTimersByTimeAsync(10001)
      s.emit({ type: 'sent', requestId: second })
      await w.vm.$nextTick()
      expect(field.element.value).toBe('')
      expect(w.get('.drawer__remove').element.disabled).toBe(false)
      const third = await submit('same')
      await vi.advanceTimersByTimeAsync(10001)
      await field.setValue('changed')
      await field.setValue('same')
      s.emit({ type: 'sent', requestId: third })
      expect(w.vm.draft).toBe('same')
      expect(await submit('same')).not.toBe(third)
    } finally {
      vi.useRealTimers()
    }
  })

  it('avoids submitting during IME composition and disables duplicate taps', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'amber', online: 1, selfId: 1 })
    await w.vm.$nextTick()
    const field = w.get('.chat__field')
    const button = w.get('.chat__send')
    expect(button.element.disabled).toBe(true)
    await field.setValue('输入')
    await field.trigger('compositionstart')
    await w.get('form').trigger('submit')
    expect(framesOf(s).some(f => f.type === 'message')).toBe(false)
    await field.trigger('compositionend')
    expect(button.element.disabled).toBe(false)
    await w.get('form').trigger('submit')
    await field.setValue('下一条')
    expect(button.element.disabled).toBe(true)
    expect(framesOf(s).filter(f => f.type === 'message')).toHaveLength(1)
  })

  it('times out without a receipt and retries with the same ID', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'setsubun', online: 1, selfId: 1 })
    await w.vm.$nextTick()
    vi.useFakeTimers()
    try {
      await w.get('input').setValue('maybe delivered')
      await w.get('form').trigger('submit')
      const { requestId } = framesOf(s).at(-1)
      await vi.advanceTimersByTimeAsync(10001)
      expect(w.get('input').element.value).toBe('maybe delivered')
      await w.get('form').trigger('submit')
      expect(framesOf(s).at(-1).requestId).toBe(requestId)
      s.emit({ type: 'sent', requestId })
      await vi.advanceTimersByTimeAsync(10001)
      expect(w.get('input').element.value).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not send empty input', async () => {
    const w = mountRoom()
    await flush()
    await w.find('input').setValue('   ')
    await w.find('form').trigger('submit')
    // 只有 mount 时的 join 帧，没有 message
    expect(framesOf(MockSocket.instances[0])).toEqual([{ type: 'join', roomId: 'setsubun' }])
  })

  it('keeps existing rows and follows new messages after the 500-message cap', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    s.emit({ type: 'joined', roomId: 'nebula', online: 1, selfId: 1 })
    const list = w.get('.chat__msgs').element
    Object.defineProperty(list, 'scrollHeight', { get: () => 10000 })
    const append = i => s.emit({ type: 'message', roomId: 'nebula', id: 'm' + i, ts: i, text: 'line ' + i })
    for (let i = 1; i <= 500; i++) append(i)
    await w.vm.$nextTick()
    const second = list.children[1]
    list.scrollTop = 9995
    append(501)
    await w.vm.$nextTick()
    expect(list.children).toHaveLength(500)
    expect(list.firstElementChild === second).toBe(true)
    expect(list.lastElementChild.textContent).toContain('line 501')
    expect(list.scrollTop).toBe(10000)
  })

  it('keeps the reading position until jump to latest or a room change', async () => {
    const w = mountRoom()
    await flush()
    const s = MockSocket.instances[0]
    const list = w.get('.chat__msgs')
    Object.defineProperties(list.element, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 200 },
    })
    s.emit({ type: 'joined', roomId: 'nebula', online: 1, selfId: 1 })
    s.emit({ type: 'join', roomId: 'nebula', ts: 1, nick: 'ANON-A' })
    await w.vm.$nextTick()
    list.element.scrollTop = 75
    await list.trigger('scroll')
    s.emit({ type: 'join', roomId: 'nebula', ts: 1, nick: 'ANON-B' })
    await w.vm.$nextTick()
    expect(list.element.scrollTop).toBe(75)
    expect(w.get('.chat__latest').text()).not.toContain('条新消息')
    s.emit({ type: 'message', id: 'first', nick: 'A', text: 'first', roomId: 'nebula', ts: 2 })
    s.emit({ type: 'message', id: 'second', nick: 'B', text: 'second', roomId: 'nebula', ts: 3 })
    await w.vm.$nextTick()
    expect(w.get('.chat__latest').text()).toContain('2 条新消息')
    expect(list.element.scrollTop).toBe(75)
    await w.get('.chat__latest').trigger('click')
    expect(list.element.scrollTop).toBe(1000)
    expect(w.find('.chat__latest').exists()).toBe(false)
    list.element.scrollTop = 50
    await list.trigger('scroll')
    s.emit({ type: 'joined', roomId: 'amber', online: 1, selfId: 1 })
    await w.vm.$nextTick()
    expect(list.element.scrollTop).toBe(1000)
    expect(w.find('.chat__latest').exists()).toBe(false)
  })

  it('retains a draft if the transport closes just before submit', async () => {
    const w = mountRoom()
    await flush()
    MockSocket.instances[0].emit({ type: 'joined', roomId: 'setsubun', online: 1, selfId: 1 })
    await w.vm.$nextTick()
    await w.get('input').setValue('keep me')
    MockSocket.instances[0].readyState = 2
    await w.get('form').trigger('submit')
    expect(w.get('input').element.value).toBe('keep me')
  })

  it('emits close on close button and on Escape', async () => {
    const w = mountRoom()
    await flush()
    await w.find('.chat__close').trigger('click')
    expect(w.emitted('close')).toBeTruthy()

    const w2 = mountRoom()
    await flush()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(w2.emitted('close')).toBeTruthy()
  })

  describe('multi-room integration (Task 10)', () => {
    it('top bar shows channel prefix + color for public rooms, raw id for private', async () => {
      const w = mountRoom()
      await flush()
      const s = MockSocket.instances[0]
      s.emit({ type: 'joined', roomId: 'nebula', online: 1, selfId: 1 })
      await w.vm.$nextTick()
      const chan = w.find('.chat__chan')
      expect(chan.text()).toContain('ROOM NEBULA')
      // 公共房：指示器带频道色（jsdom 把内联 #22d3ee 归一成 rgb）
      expect(chan.element.style.color).toBe('rgb(34, 211, 238)')

      s.emit({ type: 'joined', roomId: 'abc123', online: 1, selfId: 1 })
      await w.vm.$nextTick()
      const priv = w.find('.chat__chan')
      expect(priv.text()).toContain('ROOM abc123') // 私房：原始 id
      expect(priv.element.style.color).toBe('') // 私房：默认色（无内联覆盖）
    })

    it('[ROOMS] opens RoomDrawer inside the ChatRoom root with props wired; [RULES] opens RulesModal', async () => {
      const w = mountRoom()
      await flush()
      expect(w.findComponent(RoomDrawer).exists()).toBe(false)
      expect(w.findComponent(RulesModal).exists()).toBe(false)

      await w.find('.chat__btn--rooms').trigger('click')
      const drawer = w.findComponent(RoomDrawer)
      expect(drawer.exists()).toBe(true)
      // R4：抽屉必须挂在 ChatRoom 根（z:100 stacking context）内部，否则会被整屏盖住
      expect(w.element.contains(drawer.element)).toBe(true)
      expect(drawer.props('rooms')).toEqual(PUBLIC)
      expect(drawer.props('current')).toBe('') // currentRoom null → ''（prop 是 String，避免 dev warning）
      expect(drawer.props('counts')).toEqual({})
      expect(drawer.props('notice')).toBe('')

      // joinNotice 直通抽屉 notice
      const s = MockSocket.instances[0]
      s.emit({ type: 'join-error', reason: 'unknown' })
      await w.vm.$nextTick()
      expect(drawer.props('notice')).toBe('NO SUCH ROOM')

      await w.find('.chat__btn--rules').trigger('click')
      const rules = w.findComponent(RulesModal)
      expect(rules.exists()).toBe(true)
      expect(w.element.contains(rules.element)).toBe(true)
      expect(w.text()).toContain('RULES')
      await w.find('.rules__close').trigger('click')
      expect(w.findComponent(RulesModal).exists()).toBe(false)
      await w.get('.drawer__close').trigger('click')
      expect(w.findComponent(RoomDrawer).exists()).toBe(false)
      expect(w.emitted('close')).toBeFalsy()
    })

    it('Esc priority: rules first, then drawer, then close', async () => {
      const w = mountRoom()
      await flush()
      await w.find('.chat__btn--rooms').trigger('click')
      await w.find('.chat__btn--rules').trigger('click')
      expect(w.findComponent(RulesModal).exists()).toBe(true)
      expect(w.findComponent(RoomDrawer).exists()).toBe(true)

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await w.vm.$nextTick()
      expect(w.findComponent(RulesModal).exists()).toBe(false) // 规则开着 → 只关规则
      expect(w.findComponent(RoomDrawer).exists()).toBe(true)
      expect(w.emitted('close')).toBeFalsy()

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await w.vm.$nextTick()
      expect(w.findComponent(RoomDrawer).exists()).toBe(false) // 抽屉开着 → 只关抽屉
      expect(w.emitted('close')).toBeFalsy()

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await w.vm.$nextTick()
      expect(w.emitted('close')).toBeTruthy() // 都关着 → 关聊天
    })

    it('drawer join/create events drive socket frames', async () => {
      const w = mountRoom()
      await flush()
      const s = MockSocket.instances[0]
      await w.find('.chat__btn--rooms').trigger('click')
      const drawer = w.findComponent(RoomDrawer)
      expect(drawer.props('busy')).toBe(true)
      s.emit({ type: 'joined', roomId: 'setsubun', online: 2, selfId: 1 })
      await w.vm.$nextTick()
      expect(drawer.props('busy')).toBe(false)
      drawer.vm.$emit('join', 'abc123')
      drawer.vm.$emit('create')
      expect(framesOf(s).at(-1)).toEqual({ type: 'join', roomId: 'abc123' })
      s.emit({ type: 'joined', roomId: 'abc123', online: 1, selfId: 1 })
      drawer.vm.$emit('create')
      expect(framesOf(s)).toEqual([
        { type: 'join', roomId: 'setsubun' },
        { type: 'counts', roomIds: PUBLIC }, // 在线打开抽屉 → refreshCounts
        { type: 'history-req' },
        { type: 'counts', roomIds: PUBLIC },
        { type: 'join', roomId: 'abc123' },
        { type: 'create' },
      ])
    })

    it('drawer remove drops the room from list, storage and cache', async () => {
      const w = mountRoom()
      await flush()
      const s = MockSocket.instances[0]
      s.emit({ type: 'joined', roomId: 'abc123', online: 1, selfId: 1 })
      s.emit({ type: 'message', id: 'm1', ts: 1, roomId: 'abc123', nick: 'ANON-PEER', badge: '', text: 'kept?' })
      await w.vm.$nextTick()
      await w.find('.chat__btn--rooms').trigger('click')
      const drawer = w.findComponent(RoomDrawer)
      expect(drawer.props('rooms')).toContain('abc123')
      expect(w.vm.cache.get('abc123')).toHaveLength(1) // 前置：缓存里确实有货

      drawer.vm.$emit('remove', 'abc123')
      await w.vm.$nextTick()
      expect(drawer.props('rooms')).not.toContain('abc123')
      expect(w.vm.cache.get('abc123')).toEqual([]) // Task 7 removeRoom 贯通：缓存同删
      expect(JSON.parse(localStorage.getItem('kuoluosaigai:rooms'))).not.toContain('abc123')
    })

    it('color follows room: channel color for public, base default for private, landing color on unmount', async () => {
      const w = mountRoom() // 落地 setsubun（#39ff14）
      await flush()
      const s = MockSocket.instances[0]
      s.emit({ type: 'joined', roomId: 'nebula', online: 1, selfId: 1 })
      await w.vm.$nextTick()
      expect(document.documentElement.style.getPropertyValue('--app-color')).toBe('#22d3ee')
      expect(document.documentElement.style.getPropertyValue('--app-glow')).toBe('#22d3ee')

      s.emit({ type: 'joined', roomId: 'abc123', online: 1, selfId: 1 })
      await w.vm.$nextTick()
      // 私房：内联覆盖被移除 → 基础样式 :root 的默认绿 #39ff14 生效（jsdom 不加载 CSS，断言内联为空）
      expect(document.documentElement.style.getPropertyValue('--app-color')).toBe('')
      expect(document.documentElement.style.getPropertyValue('--app-glow')).toBe('')

      w.unmount()
      // 卸载恢复落地频道色（setsubun = #39ff14；若误用 removeProperty 这里会是 ''）
      expect(document.documentElement.style.getPropertyValue('--app-color')).toBe('#39ff14')
      expect(document.documentElement.style.getPropertyValue('--app-glow')).toBe('#39ff14')
    })

    it('unmount restores the landing channel color, not a hardcoded green', async () => {
      const nebula = CHANNELS.find((c) => c.prefix === 'NEBULA')
      const w = mountRoom({ channel: nebula })
      await flush()
      const s = MockSocket.instances[0]
      s.emit({ type: 'joined', roomId: 'magenta', online: 1, selfId: 1 })
      await w.vm.$nextTick()
      expect(document.documentElement.style.getPropertyValue('--app-color')).toBe('#ff2d95')
      w.unmount()
      expect(document.documentElement.style.getPropertyValue('--app-color')).toBe('#22d3ee')
      expect(document.documentElement.style.getPropertyValue('--app-glow')).toBe('#22d3ee')
    })

    it('opening the drawer refreshes counts each time while connected', async () => {
      const w = mountRoom()
      await flush()
      const s = MockSocket.instances[0]
      await w.find('.chat__btn--rooms').trigger('click')
      expect(framesOf(s).at(-1)).toEqual({ type: 'counts', roomIds: PUBLIC })
      // 关上再开 → 再来一帧 counts
      await w.find('.chat__btn--rooms').trigger('click')
      await w.find('.chat__btn--rooms').trigger('click')
      expect(framesOf(s).filter((f) => f.type === 'counts')).toHaveLength(2)
    })

    it('offline (R5): drawer opens silently with disabled foot class; rows and remove still work', async () => {
      localStorage.setItem('kuoluosaigai:rooms', JSON.stringify(['abc123']))
      const w = mountRoom({ url: '' })
      expect(MockSocket.instances).toHaveLength(0)
      await w.find('.chat__btn--rooms').trigger('click')
      const drawer = w.findComponent(RoomDrawer)
      expect(drawer.exists()).toBe(true)
      // 包装类挂钩：ChatRoom 用 :deep() CSS 把底部输入/NEW 置灰禁点（jsdom 只钉类名）
      expect(drawer.classes()).toContain('chat__drawer--offline')
      expect(drawer.props('rooms')).toEqual([...PUBLIC, 'abc123'])
      expect(MockSocket.instances).toHaveLength(0) // 离线打开抽屉不发任何帧（无 counts）

      // removeRoom 是纯本地操作：离线仍可删
      await drawer.find('.drawer__remove').trigger('click')
      expect(drawer.props('rooms')).not.toContain('abc123')
      expect(JSON.parse(localStorage.getItem('kuoluosaigai:rooms'))).not.toContain('abc123')

      // 在线时抽屉不带 offline 类
      const w2 = mountRoom()
      await flush()
      await w2.find('.chat__btn--rooms').trigger('click')
      expect(w2.findComponent(RoomDrawer).classes()).not.toContain('chat__drawer--offline')
    })
  })
})
