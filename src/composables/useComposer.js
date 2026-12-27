import { computed, reactive, shallowRef, onBeforeUnmount, watch } from 'vue'
import { requestId } from 'kuoluosaigai-bot-core'

const LIMIT = 280

// One in-flight message per room. Keep the editor free while waiting. Retain
// rejected messages separately if the user has already written another draft.
export function useComposer(chat) {
  const rooms = reactive(new Map())
  const inflight = new Map()
  const editor = shallowRef()
  watch(chat.currentRoom, id => {
    for (const [key, state] of rooms) {
      if (!state.draft && !state.sending && !state.recovery.length) rooms.delete(key)
    }
    if (!rooms.has(id)) {
      rooms.set(id, reactive({ draft: '', sending: false, recovery: [], error: '', errorId: null, retry: null }))
    }
    editor.value = rooms.get(id)
  }, { immediate: true, flush: 'sync' })

  const draft = computed({
    get: () => editor.value.draft,
    set(value) {
      // Once edited this is a new draft, even if the user later types the
      // original text again. An old receipt must never erase that edit.
      if (value !== editor.value.draft) editor.value.retry = null
      editor.value.draft = value
      editor.value.error = ''
    },
  })
  const length = computed(() => Array.from(draft.value.trim()).length)

  // A timeout returns the text to the editor or recovery queue. A late
  // receipt still belongs to that exact request, possibly in another room.
  function confirmRecovered(id) {
    for (const state of rooms.values()) {
      if (state.retry?.id === id) {
        if (state.draft === state.retry.text) state.draft = ''
        state.retry = null
      }
      const index = state.recovery.findIndex(entry => entry.id === id)
      if (index !== -1) state.recovery.splice(index, 1)
      if (state.errorId === id) {
        state.error = ''
        state.errorId = null
      }
    }
  }

  function settle({ requestId: id, type, msg }) {
    const item = inflight.get(id)
    if (!item) {
      if (id && type === 'sent') confirmRecovered(id)
      return
    }
    const { state, text, timer } = item
    clearTimeout(timer)
    inflight.delete(id)
    state.sending = false
    if (type === 'sent') return
    state.errorId = id
    state.error = type === 'rate' ? '发送太快，请稍后重试' :
      msg === 'too long' ? '消息超过 280 字' : '未确认送达，重发可能重复，请先检查聊天记录'
    if (!state.draft) {
      state.draft = text
      state.retry = { text, id }
    } else {
      state.recovery.push({ text, id })
    }
  }

  function recover() {
    const state = editor.value
    const item = state.recovery.shift()
    if (!item) return
    if (state.draft) state.recovery.push({
      text: state.draft,
      id: state.retry?.text === state.draft ? state.retry.id : null,
    })
    state.draft = item.text
    state.retry = item
    state.error = ''
  }

  function onSubmit() {
    const state = editor.value
    const text = state.draft
    if (!chat.canSend.value || !length.value || length.value > LIMIT || state.sending || !chat.currentRoom.value) return
    const retryId = state.retry?.text === text && state.retry.id
    const id = retryId || requestId()
    const timer = setTimeout(() => settle({ requestId: id }), 10000)
    inflight.set(id, { state, text, timer })
    state.sending = true
    state.draft = ''
    state.retry = null
    state.error = ''
    const ref = state.reply
    state.reply = null
    const replyTo = ref?.id && text.startsWith('@' + ref.nick + ' ') ? [ref.id] : []
    if (!chat.send(text.trim(), id, !!retryId, ...replyTo)) settle({ requestId: id })
  }

  function interrupt() {
    for (const id of inflight.keys()) settle({ requestId: id })
  }
  watch(chat.status, status => { if (status !== 'open') interrupt() }, { flush: 'sync' })
  onBeforeUnmount(interrupt)
  // The drawer requests a read-only snapshot only when the user opens
  // a preview. Never move text between editors or expose receipt IDs.
  function readDraft(roomId) {
    const state = rooms.get(roomId)
    if (!state) return null
    const texts = state.recovery.map(item => item.text)
    if (state.draft) texts.unshift(state.draft)
    return { texts, sending: state.sending }
  }
  function discardDraft(roomId) {
    const state = rooms.get(roomId)
    if (!state || state.sending) return
    state.draft = ''
    state.retry = null
    state.recovery.length = 0
    state.error = ''
    state.errorId = null
    if (state !== editor.value) rooms.delete(roomId)
  }

  const draftRooms = computed(() => [...rooms]
    .filter(([, state]) => state.draft.trim() || state.sending || state.recovery.length)
    .map(([id]) => id))
  const hasUnsent = () => draftRooms.value.length > 0
  function beforeUnload(event) {
    event.preventDefault()
    event.returnValue = true
  }
  watch(hasUnsent, pending => {
    if (pending) window.addEventListener('beforeunload', beforeUnload)
    else window.removeEventListener('beforeunload', beforeUnload)
  }, { flush: 'sync' })
  onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
  return { hasUnsent, draftRooms, readDraft, discardDraft, draft, editor, length, limit: LIMIT, onSubmit, settle, recover }
}
