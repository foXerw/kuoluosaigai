<template>
  <div v-focus-dialog class="chat" role="dialog" aria-modal="true" aria-label="聊天室">
    <div class="chat__top">
      <span class="chat__chan" :style="roomStyle">● ROOM {{ roomLabel }}</span>
      <button
        class="chat__btn chat__btn--rooms"
        :class="{ 'chat__btn--on': drawerOpen }"
        @click="toggleDrawer"
      >[ROOMS ▤]</button>
      <button
        class="chat__btn chat__btn--rules"
        :class="{ 'chat__btn--on': rulesOpen }"
        @click="toggleRules"
      >[RULES ?]</button>
      <span class="chat__meta" title="连接数包含多个标签页，BOT 为自行标记的机器人">
        <template v-if="joined">{{ online }} online<span v-if="botsHere"> · {{ botsHere }} BOT（自报）</span> · </template>
        {{ statusLabel }}
      </span>
      <button class="chat__close" aria-label="关闭聊天室" @click="requestClose">✕</button>
    </div>

    <div v-if="!url" class="chat__offline">频道离线 · channel offline</div>

    <template v-else>
      <div ref="listEl" v-memo="[messages, historyNotice, opinions, canSend]" class="chat__msgs" @scroll="onScroll">
        <p v-if="historyNotice" class="chat__history" role="status">{{ historyNotice }}</p>
        <div v-for="m in messages" :key="rowKey(m)" class="chat__row">
          <span class="chat__time">{{ fmt(m.ts) }}</span>
          <template v-if="m.type === 'message'">
            <span v-if="m.badge" class="chat__badge">{{ m.badge }}</span>
            <button type="button" class="chat__nick" :aria-label="'回复 ' + m.nick"
              title="点击昵称回复" @mousedown.prevent @click="address(m.nick, m.id)">{{ m.nick }}</button>
            <span v-if="m.replyTo?.nick" class="chat__target"> ↪ {{ m.replyTo.nick }}</span>
            <span class="chat__body"> &gt; {{ m.text }}</span>
            <details v-if="canSend && m.id && String(m.badge || '').startsWith('BOT·')" class="chat__opinion">
              <summary>评价回复</summary>
              <button type="button" @click="vote(m.id,'good')">有用</button>
              <button type="button" @click="vote(m.id,'bad')">需改进</button>
              <button type="button" @click="vote(m.id,'clear')">撤销</button>
              <button type="button" @click="address(m.nick,m.id)">引用纠正</button>
              <small>{{ opinions[m.id] ? (({good:'已生效 · 有用',bad:'已生效 · 需改进',clear:'已撤销',expired:'该回复已过期或无法接收评价'})[opinions[m.id]] || '已转交，等待机器人确认') : '仅向仍在本房的机器人转交评价。引用纠正会公开发送。' }}</small>
            </details>
          </template>
          <span v-else class="chat__sys">{{ sysText(m) }}</span>
        </div>
      </div>
      <button v-if="!atBottom" class="chat__latest" @click="scrollToBottom">
        ↓ 回到最新<span v-if="unreadBelow"> · {{ unreadBelow > 99 ? '99+' : unreadBelow }} 条新消息</span>
      </button>
      <p v-if="status !== 'open' && error" class="chat__err">{{ error.startsWith('入房') || error.startsWith('服务切换') ? error : `连接失败（${error}），正在重试` }}</p>
      <div v-if="roomError" class="chat__delivery" role="alert">
        <span>{{ roomError === 'ROOM FULL' ? '房间已满' : roomError === 'NO SUCH ROOM' ? '房间不存在' : '暂时无法入房' }} · {{ roomError }}</span>
        <button type="button" @click="retryJoin">重新加入</button>
        <button type="button" @click="toggleDrawer">选择其他房间</button>
      </div>
      <p v-if="joined && joinNotice && !drawerOpen" class="chat__delivery" role="alert">
        {{ joinNotice === 'ROOM FULL' ? '目标房间已满' : joinNotice === 'NO SUCH ROOM' ? '目标房间不存在' : '暂时无法切换' }}，仍在 {{ roomLabel }}
      </p>
      <div v-if="alone" class="chat__alone">
        <span>{{ botsHere ? '仅你和已标记的 BOT · 找其他频道' : '频道待机 · 这里只有你' }}</span>
        <span v-if="!messages.length" class="chat__topic">{{ topic }}</span>
        <button v-if="activeChannel" type="button" @click="join(activeChannel.roomId)">
          前往 {{ activeChannel.prefix }} · {{ counts[activeChannel.roomId] }} 个连接<span v-if="botCounts[activeChannel.roomId]"> · {{ botCounts[activeChannel.roomId] }} BOT（自报）</span>
          <span class="chat__hint">{{ activeChannel.hint }}</span>
        </button>
        <button type="button" @click="toggleDrawer">查看频道人数</button>
        <button type="button" @click="createPrivate">新建房间并邀请</button>
      </div>
      <p class="chat__privacy">持码可入房 · 服务端不保存聊天正文。在场设备可转发历史，AI 机器人可能把近期对话发给模型服务商。</p>
      <div v-if="editor.error || editor.sending || editor.recovery.length || length > limit" class="chat__delivery" role="status">
        <span>{{ length > limit ? '消息超过 280 字，请缩短后发送' : editor.sending ? '等待确认…' : editor.error }}</span>
        <button v-if="editor.recovery.length" type="button" @click="recover">
          {{ draft ? '切换草稿' : '找回草稿' }} ({{ editor.recovery.length }})
        </button>
      </div>
      <div v-if="responding" role="status" class="chat__delivery">{{ responding.nick }} {{ ({queued:'排队中…',failed:'本轮未能生成回复',limit:'本轮发送额度不足',waiting:'等待发送额度…',partial:'只确认了部分内容，请勿据此行动',unconfirmed:'送达未确认',cancelled:'已取消',rejected:'发送失败','too-long':'内容过长，请要求简短回答'})[responding.phase] || '正在回复你…' }}
        <span v-if="responding.preview" class="chat__preview">临时预览 · {{ responding.preview }}</span>
        <button v-if="responding.active && responding.bot" type="button" @click="stopReply">停止回复</button></div>
      <form class="chat__input" @submit.prevent="!composing && onSubmit()">
        <span class="chat__prompt">&gt;</span>
        <input
          ref="fieldEl" v-model="draft"
          aria-label="聊天消息"
          enterkeyhint="send"
          @compositionstart="composing = true"
          @compositionend="composing = false"
          @blur="composing = false"
          class="chat__field"
          :disabled="!canSend"
          :placeholder="canSend ? '输入消息，回车发送' : statusLabel"
          :aria-invalid="length > limit"
        />
        <span class="chat__counter" :class="{ over: length > limit }">{{ length }}/{{ limit }}</span>
        <button
          class="chat__send" type="submit"
          :disabled="!canSend || composing || editor.sending || !length || length > limit"
          @mousedown.prevent
        >发送</button>
      </form>
    </template>

    <!-- R4：抽屉(90)/规则(110)必须挂在本组件根(100)的 stacking context 内，
         挂到 App 层会被整屏不透明的 .chat 盖住；v-if 保证关闭时不夺焦点 -->
    <RoomDrawer
      v-if="drawerOpen"
      class="chat__drawer"
      :class="{ 'chat__drawer--offline': status !== 'open' }"
      :rooms="rooms"
      :current="currentRoom ?? ''"
      :counts="counts"
      :bot-counts="botCounts"
      :alerts="alerts"
      @toggle-alerts="toggleAlerts"
      :notice="joinNotice"
      :busy="joining || status !== 'open'"
      :room-cap="roomCap"
      :draft-rooms="draftRooms"
      :read-draft="readDraft"
      @discard="discardDraft"
      @join="join"
      @create="create"
      @remove="removeRoom"
      @close="drawerOpen = false"
    />
    <RulesModal v-if="rulesOpen" @close="rulesOpen = false" />
  </div>
</template>

<script>
import { focusDialog } from '../focusDialog'
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { useComposer } from '../composables/useComposer'
import { useChat } from '../composables/useChat'
import { CHANNELS, PUBLIC_ROOM_IDS, channelByRoomId } from '../theme/channels'
import RoomDrawer from './RoomDrawer.vue'
import RulesModal from './RulesModal.vue'

function pad(n) {
  return String(n).padStart(2, '0')
}

// 色随房：把主题色写到 documentElement（公共房 = 频道色；私房/空 = 移除内联覆盖，
// 让 terminal.css :root 的默认绿 #39ff14 生效）
function applyThemeColor(color, glow) {
  if (typeof document === 'undefined') return
  const el = document.documentElement
  if (color) {
    el.style.setProperty('--app-color', color)
    el.style.setProperty('--app-glow', glow || color)
  } else {
    el.style.removeProperty('--app-color')
    el.style.removeProperty('--app-glow')
  }
}

export default {
  directives: { focusDialog },
  name: 'ChatRoom',
  components: { RoomDrawer, RulesModal },
  props: {
    url: { type: String, default: '' },
    channel: { type: Object, default: null },
  },
  emits: ['close'],
  setup(props, { emit }) {
    // Opt in for this view only. Never put a room code, nick or message
    // content on a lock screen. The title also works without OS permission.
    const alerts = ref(false)
    const unreadBelow = ref(0)
    const composing = ref(false)
    const title = document.title
    let unread = 0
    let notification
    function resetAlerts() {
      if (unread) document.title = title
      unread = 0
      notification?.close()
      notification = null
    }
    async function toggleAlerts() {
      alerts.value = !alerts.value
      if (!alerts.value) return resetAlerts()
      if (window.Notification?.permission === 'default') {
        try { await window.Notification.requestPermission() } catch { /* title only */ }
      }
    }
    function onMessage() {
      if (!atBottom.value) unreadBelow.value++
      if (!alerts.value || !document.hidden) return
      document.title = `(${++unread}) ${title}`
      if (unread === 1 && window.Notification?.permission === 'granted') {
        try { notification = new window.Notification('KUOLUOSAIGAI · 有新消息', { tag: 'kuo-chat' }) } catch { /* title only */ }
      }
    }
    onBeforeUnmount(resetAlerts)
    const chat = useChat(props.url, {
      onMessage,
      badge: props.channel?.prefix || '',
      onReceipt: frame => composer.settle(frame),
    })
    const composer = useComposer(chat)
    const fieldEl = ref(null)
    function address(nick, id) {
      if (!chat.canSend.value || composing.value || !/^ANON-[A-Z0-9]{4}$/.test(nick)) return
      // Keep the draft. A different target replaces only the leading mention.
      const body = composer.draft.value.replace(/^@ANON-[A-Z0-9]{4}\s+/, '')
      composer.draft.value = '@' + nick + ' ' + body
      composer.editor.value.reply = { id, nick }
      nextTick(() => fieldEl.value?.focus())
    }
    const topic = computed(() => channelByRoomId(chat.currentRoom.value)?.hint)
    const alone = computed(() => chat.canSend.value && chat.online.value - chat.botsHere.value === 1 &&
      PUBLIC_ROOM_IDS.includes(chat.currentRoom.value))
    const activeChannel = computed(() => CHANNELS
      .filter(({ roomId }) => roomId !== chat.currentRoom.value &&
        chat.counts.value[roomId] > 0 && chat.counts.value[roomId] < chat.roomCap.value)
      .sort((a, b) => {
        const others = id => chat.counts.value[id] - (chat.botCounts.value[id] || 0)
        return others(b.roomId) - others(a.roomId)
      })[0])

    const listEl = ref(null)
    const drawerOpen = ref(false)
    const rulesOpen = ref(false)

    // 顶栏 ROOM 指示：公共房显示频道 prefix + 频道色；私房显示原始 id（默认色）
    const roomLabel = computed(() => {
      const id = chat.currentRoom.value
      if (!id) return '--'
      return channelByRoomId(id)?.prefix || id
    })
    const roomStyle = computed(() => {
      const ch = channelByRoomId(chat.currentRoom.value)
      return ch ? { color: ch.color } : {}
    })

    const statusLabel = computed(() => {
      if (!props.url) return 'offline'
      if (chat.status.value === 'open' && !chat.canSend.value) {
        if (chat.roomError.value) return '未入房'
        if (chat.joined.value && chat.joining.value) return '正在切换…'
        return chat.currentRoom.value ? '正在回房…' : '正在入房…'
      }
      return { connecting: 'connecting…', open: 'connected', closed: 'offline' }[chat.status.value] || 'offline'
    })

    function fmt(ts) {
      if (!ts) return ''
      const d = new Date(ts)
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    function sysText(m) {
      if (m.type === 'join') return `${m.nick} joined`
      if (m.type === 'leave') return `${m.nick} left`
      if (m.type === 'rate') return 'rate limit — slow down'
      return ''
    }

    // Esc 优先级（单一处理器，有序）：规则 → 抽屉 → 关闭聊天
    function onKey(e) {
      if (e.key !== 'Escape' || e.isComposing || composing.value) return
      if (rulesOpen.value) {
        rulesOpen.value = false
        return
      }
      if (drawerOpen.value) {
        drawerOpen.value = false
        return
      }
      requestClose()
    }

    function requestClose() {
      if (composer.hasUnsent() && !window.confirm('尚有草稿或未确认的消息。关闭后无法找回，仍要退出吗？')) return
      emit('close')
    }

    function toggleDrawer() {
      drawerOpen.value = !drawerOpen.value
    }

    // One timer for both surfaces. Stop on hide, disconnect, room switch or unmount.
    const visible = ref(!document.hidden)
    function visibilityChanged() {
      chat.clearCounts()
      visible.value = !document.hidden
      if (visible.value) resetAlerts()
    }
    document.addEventListener('visibilitychange', visibilityChanged)
    onBeforeUnmount(() => document.removeEventListener('visibilitychange', visibilityChanged))
    watch([alone, chat.currentRoom, drawerOpen, visible, chat.status], (_, __, cleanup) => {
      if (!visible.value || chat.status.value !== 'open') {
        chat.clearCounts()
        return
      }
      if (!alone.value && !drawerOpen.value) return
      const refresh = () => chat.refreshCounts(drawerOpen.value ? chat.rooms.value : PUBLIC_ROOM_IDS)
      refresh()
      const timer = setInterval(refresh, 15000)
      cleanup(() => clearInterval(timer))
    })

    function createPrivate() {
      drawerOpen.value = true
      chat.create()
    }

    function toggleRules() {
      rulesOpen.value = !rulesOpen.value
    }

    // 缓存和历史合并保留帧引用。系统行没有 id，同一毫秒还可能有多条；
    // 给每个对象独立的键，窗口滚动时只移除淘汰行，不重写其余 DOM。
    const keys = new WeakMap()
    let sequence = 0
    function rowKey(frame) {
      if (!keys.has(frame)) keys.set(frame, ++sequence)
      return keys.get(frame)
    }

    const atBottom = ref(true)
    function onScroll() {
      const el = listEl.value
      if (el) atBottom.value = el.scrollHeight - el.clientHeight - el.scrollTop < 24
      if (atBottom.value) unreadBelow.value = 0
    }
    function scrollToBottom() {
      unreadBelow.value = 0
      atBottom.value = true
      if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
    }

    onMounted(() => {
      const invite = /^#room=([a-z0-9]{6})$/.exec(window.location.hash)
      if (invite) window.history.replaceState(null, '', window.location.pathname + window.location.search)
      chat.connect(invite?.[1] || props.channel?.roomId) // open 后自动 join 落地房；重连时 useChat 优先回断开前的房间
      window.addEventListener('keydown', onKey)
      nextTick(scrollToBottom)
    })
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onKey)
      // 色随房收尾：卸载时恢复落地频道色（App.closeChat 也会显式恢复，双保险同值）
      applyThemeColor(props.channel?.color, props.channel?.glow)
    })
    // 色随房：切房即换主题色；私房/未入房移除内联覆盖回默认绿
    watch(chat.currentRoom, (roomId) => {
      const ch = roomId ? channelByRoomId(roomId) : null
      applyThemeColor(ch?.color, ch?.glow)
    })
    // 消息达到上限后长度不再变化。只在原本贴底或切房时跟随，读旧消息时不抢滚动。
    watch([chat.currentRoom, chat.messages], ([room], [previous]) => {
      if (room !== previous || atBottom.value) scrollToBottom()
    }, { flush: 'post' })

    return {
      status: chat.status, responding:chat.responding, opinions:chat.opinions, vote:chat.vote, stopReply:chat.stopReply,
      alerts, toggleAlerts, topic, joined: chat.joined, canSend: chat.canSend, roomError: chat.roomError, retryJoin: chat.retryJoin,
      error: chat.error,
      nick: chat.nick,
      currentRoom: chat.currentRoom,
      joining: chat.joining,
      roomCap: chat.roomCap,
      messages: chat.messages,
      historyNotice: chat.historyNotice,
      online: chat.online,
      rooms: chat.rooms,
      counts: chat.counts,
      botsHere: chat.botsHere,
      botCounts: chat.botCounts,
      requestClose,
      joinNotice: chat.joinNotice,
      cache: chat.cache, // 集成测试校验用（removeRoom 后 cache.get 为空）；模板不消费
      ...composer,
      unreadBelow, composing, fieldEl, address,
      alone,
      activeChannel,
      listEl,
      atBottom,
      onScroll,
      scrollToBottom,
      rowKey,
      drawerOpen,
      rulesOpen,
      roomLabel,
      roomStyle,
      statusLabel,
      fmt,
      sysText,
      toggleDrawer,
      createPrivate,
      toggleRules,
      join: chat.join,
      create: chat.create,
      removeRoom(id) {
        if (!composer.draftRooms.value.includes(id)) chat.removeRoom(id)
      },
    }
  },
}
</script>

<style scoped>
.chat {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: var(--app-bg, #0a0e0a);
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  display: flex;
  flex-direction: column;
}
.chat__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid #1f2a1f;
  font-size: 12px;
  letter-spacing: 1px;
}
.chat__btn {
  background: none;
  border: 1px solid #1f2a1f;
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  font-size: 11px;
  letter-spacing: 1px;
  cursor: pointer;
  padding: 2px 6px;
  margin-left: 10px;
  opacity: 0.65;
}
.chat__btn:hover,
.chat__btn--on {
  border-color: var(--app-color, #39ff14);
  opacity: 1;
}
.chat__meta {
  margin-left: auto;
  margin-right: 12px;
  opacity: 0.8;
}
/* R5：离线时抽屉底部输入/NEW 视觉禁用（置灰 + 禁点）；
   房行与 ✕ 删除保持可点——removeRoom 是纯本地操作，join/create 在 useChat 内静默 no-op */
.chat__drawer--offline :deep(.drawer__foot) {
  opacity: 0.4;
  pointer-events: none;
}
.chat__close {
  background: none;
  border: 1px solid var(--app-color, #39ff14);
  color: var(--app-color, #39ff14);
  cursor: pointer;
  padding: 2px 8px;
}
.chat__msgs {
  flex: 1;
  overflow-y: auto;
  padding: 12px 16px;
  font-size: 13px;
  line-height: 1.6;
}
.chat__latest {
  align-self: center;
  margin-bottom: 6px;
  border: 1px solid currentColor;
  color: var(--app-color);
  padding: 4px 12px;
  background: var(--app-bg);
  cursor: pointer;
  font-size: 12px;
}
.chat__row {
  margin-bottom: 4px;
  word-break: break-word;
}
.chat__time {
  opacity: 0.4;
  margin-right: 8px;
}
.chat__badge {
  display: inline-block;
  border: 1px solid var(--app-color, #39ff14);
  padding: 0 4px;
  font-size: 10px;
  margin-right: 6px;
  opacity: 0.85;
}
.chat__nick {
  background: none;
  font: inherit;
  cursor: pointer;
  border: 0;
  padding: 0;
  color: #7cfc7c;
}
.chat__nick:hover, .chat__nick:focus-visible { text-decoration: underline; text-underline-offset: 3px; }
@media (pointer: coarse) { .chat__nick { min-height: 32px; } }
.chat__sys {
  opacity: 0.5;
  font-style: italic;
}
.chat__offline {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.7;
  letter-spacing: 2px;
}
.chat__input {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border-top: 1px solid #1f2a1f;
}
.chat__alone, .chat__delivery, .chat__privacy, .chat__counter {
  font-size: 12px; line-height: 1.6; letter-spacing: 0;
}
.chat__alone, .chat__delivery {
  display: flex; align-items: center; gap: 8px 16px; flex-wrap: wrap; padding: 10px 16px;
}
.chat__alone button, .chat__delivery button {
  font: inherit; color: inherit; background: none; cursor: pointer;
  padding: 5px 8px; border: 1px solid currentColor;
}
.chat__topic { flex-basis: 100%; opacity: .8; }
.chat__hint { display: block; opacity: .85; }
.chat__history { margin: 0 0 8px; font-size: 12px; color: #a1b3a8; }
@media (max-height: 440px) {
  .chat__alone { max-height: 26dvh; overflow-y: auto; gap: 4px 8px; padding: 4px 10px; }
  .chat__privacy { font-size: 11px; padding: 3px 10px; }
  .chat__top, .chat__input { padding-block: 5px; }
  .chat__msgs { padding-block: 6px; }
}
.chat__privacy { color: #a1b3a8; margin: 0; padding: 6px 16px; }
.chat__delivery, .chat__counter.over { color: #ffac80; }
.chat__counter { opacity: .8; }
.chat__send {
  flex-shrink: 0;
  font: inherit;
  font-size: 13px;
  color: var(--app-color, #39ff14);
  background: transparent;
  border: 1px solid currentColor;
  min-height: 36px;
  padding: 0 12px;
  cursor: pointer;
}
.chat__send:enabled:is(:hover, :focus-visible) {
  background: var(--app-color, #39ff14);
  color: #061006;
}
.chat__send:disabled { opacity: .45; cursor: default; }
.chat__field:focus-visible { outline: 1px solid currentColor; }
.chat__prompt {
  opacity: 0.6;
}
.chat__field {
  flex: 1;
  min-width: 0;
  background: #061006;
  border: 1px solid #1f2a1f;
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  font-size: 13px;
  padding: 6px 10px;
  outline: none;
}
.chat__field:disabled {
  opacity: 0.4;
}
.chat__err {
  margin: 0;
  padding: 6px 16px;
  font-size: 11px;
  color: #ff6b6b;
  opacity: 0.85;
}
@media (max-width: 540px) {
  .chat__top { flex-wrap: wrap; gap: 8px; padding: 10px 12px; }
  .chat__btn { margin: 0; }
  .chat__chan { flex: 1; white-space: nowrap; }
  .chat__meta { order: 1; width: 100%; margin: 0; font-size: 11px; }
  .chat__field { font-size: 16px; }
  .chat__input { padding: 8px; gap: 6px; }
  .chat__send, .chat__field { min-height: 44px; }
  .chat__counter { white-space: nowrap; }
}
@media (max-width: 370px) {
  .chat__top { gap: 6px; padding-inline: 8px; letter-spacing: 0; }
  .chat__btn { padding-inline: 4px; letter-spacing: 0; }
}
@media (pointer: coarse), (max-width: 600px) {
  .chat__top button, .chat__alone button, .chat__input button, .chat__delivery button, .chat__latest, .chat__input input { min-height: 44px; min-width: 44px; box-sizing: border-box; }
  .chat__top { flex-wrap: wrap; }
  .chat__alone { max-height: 34dvh; overflow-y: auto; }
}
</style>

<style scoped>
.chat__body,.chat__preview {white-space:pre-wrap;overflow-wrap:anywhere}
.chat__preview {display:block;max-height:6em;overflow:auto}
.chat__opinion { display:inline-block; font-size:12px; max-width:100%; color:#9ac4b0 }
.chat__opinion summary { cursor:pointer; padding:4px 7px }
.chat__opinion button { background:#0b1813; color:inherit; min-height:40px; margin:3px 6px 3px 0; border:1px solid currentColor }
.chat__opinion small { display:block }
</style>
