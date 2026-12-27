<template>
  <aside v-focus-dialog class="drawer" role="dialog" aria-modal="true" aria-label="房间列表">
    <div class="drawer__head">
      <span class="drawer__title">▚ ROOMS · 在线连接</span>
      <button class="drawer__close" aria-label="关闭房间列表" @click="$emit('close')">✕</button>
    </div>

    <div class="drawer__body">
      <button type="button" class="drawer__action" :aria-pressed="alerts" @click="$emit('toggle-alerts')">
        后台消息提醒 · {{ alerts ? '开' : '关' }}
      </button>
      <section class="drawer__section">
        <h3 class="drawer__label">PUBLIC</h3>
        <template v-for="id in publicRooms" :key="id">
          <button type="button"
            class="drawer__row drawer__row--public"
            :class="{ 'is-current': id === current }"
            :disabled="busy"
            @click="join(id)"
          >
            <span class="drawer__dot" :style="{ color: dotColor(id) }">●</span>
            <span class="drawer__name">{{ displayName(id) }}<small v-if="draftRooms.includes(id)"> · 草稿</small></span>
            <span class="drawer__count">{{ countOf(id) }}<span v-if="botCounts[id]"> · {{ botCounts[id] }} BOT</span></span>
          </button>
          <DraftPreview v-if="draftRooms.includes(id)" :room-id="id" :read-draft="readDraft"
            @discard="$emit('discard', id)" />
        </template>
      </section>

      <section v-if="privateRooms.length" class="drawer__section">
        <h3 class="drawer__label">MY ROOMS</h3>
        <p class="drawer__privacy">分享前请留意，持码者都能进入，机器人可能将对话发给模型服务商。</p>
        <div
          v-for="id in privateRooms"
          :key="id"
          class="drawer__row drawer__row--private"
          :class="{ 'is-current': id === current }"
          @click="join(id)"
        >
          <span class="drawer__dot">●</span>
          <button type="button" class="drawer__name" :disabled="busy" @click.stop="join(id)" :aria-label="'加入房间 ' + id">{{ id }}<small v-if="draftRooms.includes(id)"> · {{ rooms.includes(id) ? '草稿' : '临时草稿' }}</small></button>
          <span class="drawer__count">{{ countOf(id) }}<span v-if="botCounts[id]"> · {{ botCounts[id] }} BOT</span></span>
          <div class="drawer__actions">
            <button type="button" class="drawer__copy" :disabled="copyingId === id" :aria-label="'复制房间码 ' + id" :title="id" @click.stop="copyId(id)">
              {{ copiedId === id ? 'COPIED' : '⧉' }}
            </button>
            <button type="button" class="drawer__share" :aria-label="'邀请加入 ' + id" @click.stop="share(id)">邀请</button>
            <button
              class="drawer__remove" :aria-label="'移除房间 ' + id"
              :disabled="draftRooms.includes(id)"
              :title="draftRooms.includes(id) ? '请先处理该房间的草稿或待确认消息' : '移除房间'"
              @click.stop="remove(id)"
            >✕</button>
          </div>
          <label v-if="manualId === id" class="drawer__manual" @click.stop>
            请手动复制房间码
            <input readonly :value="id" @focus="$event.target.select()" />
          </label>
          <DraftPreview v-if="draftRooms.includes(id)" :room-id="id" :read-draft="readDraft"
            @discard="$emit('discard', id)" />
        </div>
      </section>

      <section v-if="inviteId && privateRooms.includes(inviteId)" ref="invitePanel" class="drawer__invite">
        <p>邀请加入 {{ inviteId }} · 请仅分享给信任的人</p>
        <img v-if="qr" :src="qr" alt="房间邀请二维码" width="152" height="152">
        <input readonly :value="inviteUrl" aria-label="房间邀请链接" @focus="$event.target.select()">
        <button type="button" class="drawer__action" @click="copyInvite">{{ linkState }}</button>
        <button type="button" class="drawer__action" @click="inviteId = ''">收起</button>
      </section>
      <p v-if="notice" role="alert" class="drawer__notice">! {{ notice }}</p>
    </div>

    <form class="drawer__foot" @submit.prevent="onSubmit">
      <span class="drawer__prompt">&gt;</span>
      <input v-model="idDraft" class="drawer__field" aria-label="房间码" placeholder="id" spellcheck="false" />
      <button type="submit" class="drawer__go" :disabled="busy" aria-label="加入房间">⏎</button>
      <button type="button" class="drawer__new" :disabled="busy" @click="$emit('create')">[+ NEW]</button>
    </form>
  </aside>
</template>

<script>
import { focusDialog } from '../focusDialog'
import DraftPreview from './DraftPreview.vue'
import { copyText } from '../clipboard'
import { ref, computed, nextTick, onBeforeUnmount } from 'vue'
import { PUBLIC_ROOM_IDS, channelByRoomId } from '../theme/channels'

const COPIED_MS = 1000 // ⧉ → COPIED 的回显窗口，兼作防重复点击护栏

export default {
  directives: { focusDialog },
  name: 'RoomDrawer',
  components: { DraftPreview },
  props: {
    rooms: { type: Array, default: () => [] }, // string[]：全部房间 id（含公共房）
    current: { type: String, default: '' },
    alerts: Boolean,
    busy: Boolean,
    draftRooms: { type: Array, default: () => [] },
    readDraft: { type: Function, default: () => null },
    roomCap: { type: Number, default: 100 },
    botCounts: { type: Object, default: () => ({}) },
    counts: { type: Object, default: () => ({}) }, // roomId → 在线数（缺 key 显示 --）
    notice: { type: String, default: '' }, // '' | 'NO SUCH ROOM' | ...
  },
  emits: ['discard', 'toggle-alerts', 'join', 'create', 'remove', 'close'],
  setup(props, { emit }) {
    const idDraft = ref('')
    const copiedId = ref('')
    const manualId = ref('')
    const copyingId = ref('')
    let copySeq = 0
    let copyTimer = null

    // 公共区按 PUBLIC_ROOM_IDS 固定顺序；MY ROOMS 收纳其余 id（保持存储序）
    const publicRooms = computed(() => PUBLIC_ROOM_IDS.filter((id) => props.rooms.includes(id)))
    // 移除当前私房后仍可输入。仅在有待处理内容时提供临时入口，不重新收藏。
    const privateRooms = computed(() => [...new Set([...props.rooms, ...props.draftRooms])]
      .filter((id) => !PUBLIC_ROOM_IDS.includes(id)))

    function displayName(id) {
      return channelByRoomId(id)?.prefix || id
    }

    function dotColor(id) {
      return channelByRoomId(id)?.color || 'var(--app-color, #39ff14)'
    }

    function countOf(id) {
      const c = props.counts[id]
      return c == null ? '--' : String(c) + (c >= props.roomCap ? ' · 已满' : '')
    }

    function join(roomId) {
      if (props.busy) return
      emit('join', roomId)
    }

    function remove(roomId) {
      if (props.draftRooms.includes(roomId)) return
      emit('remove', roomId)
    }

    function onSubmit() {
      const id = idDraft.value.trim()
      if (!id || props.busy) return
      emit('join', id)
      idDraft.value = ''
    }

    const invitePanel = ref(null)
    const inviteId = ref('')
    const qr = ref('')
    const linkState = ref('复制邀请链接')
    const inviteUrl = computed(() => window.location.origin + window.location.pathname + '#room=' + inviteId.value)
    async function share(id) {
      inviteId.value = id
      linkState.value = '复制邀请链接'
      qr.value = ''
      try {
        // Local-only generation: no room IDs are sent to an external QR service.
        const { default: QRCode } = await import('qrcode')
        const image = await QRCode.toDataURL(inviteUrl.value, { width: 304, margin: 4 })
        if (inviteId.value === id) qr.value = image
      } catch { /* keep the link available */ }
      await nextTick()
      if (inviteId.value === id) invitePanel.value?.scrollIntoView?.({ block: 'nearest' })
    }
    async function copyInvite() {
      const link = inviteUrl.value
      const ok = await copyText(link)
      if (link === inviteUrl.value) linkState.value = ok ? '已复制' : '请手动复制链接'
    }

    function markCopied(roomId) {
      copiedId.value = roomId
      if (copyTimer) clearTimeout(copyTimer)
      copyTimer = setTimeout(() => {
        copiedId.value = ''
        copyTimer = null
      }, COPIED_MS)
    }

    async function copyId(roomId) {
      if (copiedId.value === roomId || copyingId.value === roomId) return
      const seq = ++copySeq
      copyingId.value = roomId
      manualId.value = ''
      copiedId.value = ''
      const ok = await copyText(roomId)
      if (seq !== copySeq) return
      copyingId.value = ''
      if (ok) markCopied(roomId)
      else manualId.value = roomId
    }

    onBeforeUnmount(() => {
      copySeq++
      if (copyTimer) {
        clearTimeout(copyTimer)
        copyTimer = null
      }
    })

    return {
      invitePanel, inviteId, qr, inviteUrl, share, copyInvite, linkState,
      idDraft,
      copiedId, copyingId, manualId,
      publicRooms,
      privateRooms,
      displayName,
      dotColor,
      countOf,
      join,
      remove,
      onSubmit,
      copyId,
    }
  },
}
</script>

<style scoped>
.drawer {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 90;
  width: min(280px, 100%);
  background: #061006;
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  border-left: 1px solid #1f2a1f;
  display: flex;
  flex-direction: column;
}
.drawer__close {
  background: none;
  border: 1px solid currentColor;
  padding: 4px 8px;
  cursor: pointer;
}
.drawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid #1f2a1f;
  font-size: 12px;
  letter-spacing: 1px;
}
.drawer__title {
  opacity: 0.9;
}
.drawer__body {
  flex: 1;
  overflow-y: auto;
  padding: 12px 16px;
  font-size: 13px;
}
.drawer__section {
  margin-bottom: 14px;
}
.drawer__share, .drawer__action {
  cursor: pointer; background: transparent; color: inherit; font: inherit; border: 1px solid currentColor;
  padding: 4px 6px; font-size: 11px;
}
.drawer__action { margin: 6px 8px 14px 0; }
.drawer__invite { text-align: center; line-height: 1.6; }
.drawer__invite input { box-sizing: border-box; width: 100%; padding: 6px; background: #061006; color: inherit; border: 1px solid #1f2a1f; }
.drawer__label {
  margin: 0 0 6px;
  font-size: 10px;
  font-weight: normal;
  letter-spacing: 2px;
  opacity: 0.45;
}
.drawer__row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 2px;
  cursor: pointer;
  border: 1px solid transparent;
}
button.drawer__row, button.drawer__name {
  background: none; font: inherit; text-align: left; color: inherit;
  width: 100%; cursor: pointer;
}
button.drawer__name { border: 0; padding: 4px 0; }
.drawer__row--private {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 4px 8px; padding-block: 8px; border-bottom-color: #1f2a1f;
}
.drawer__row--private .drawer__name { white-space: normal; overflow-wrap: anywhere; }
.drawer__row--private .drawer__count { max-width: 104px; text-align: right; }
.drawer__actions, .drawer__manual, .drawer__row--private .draft { grid-column: 1 / -1; }
.drawer__actions { display: flex; gap: 8px; }
.drawer__actions button { min-height: 34px; min-width: 38px; font-size: 12px; }
.drawer__actions .drawer__remove { margin-left: auto; }
.drawer__manual { font-size: 12px; color: #ffac80; cursor: text; }
.drawer__manual input {
  display: block; box-sizing: border-box; width: 100%; padding: 6px;
  color: inherit; background: transparent; border: 1px solid currentColor;
}
@media (pointer: coarse) {
  .drawer__actions button, .drawer__row--public, button.drawer__name { min-height: 44px; }
}
.drawer__privacy { color: #a1b3a8; line-height: 1.6; font-size: 12px; }
.drawer button:disabled { opacity: .55; cursor: wait; }
.drawer .drawer__remove:disabled { cursor: not-allowed; }
.drawer__row:hover {
  background: #0a0e0a;
  border-color: #1f2a1f;
}
.drawer__row.is-current {
  background: #0a0e0a;
  border-color: #1f2a1f;
}
.drawer__row.is-current .drawer__name::before {
  content: '▸ ';
}
.drawer__dot {
  font-size: 10px;
}
.drawer__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.drawer__count {
  opacity: 0.6;
  font-size: 11px;
}
.drawer__copy {
  background: none;
  border: 1px solid #1f2a1f;
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  font-size: 10px;
  cursor: pointer;
  padding: 1px 6px;
  min-width: 26px;
}
.drawer__copy:hover {
  border-color: var(--app-color, #39ff14);
}
.drawer__remove {
  background: none;
  border: 1px solid #1f2a1f;
  color: var(--app-color, #39ff14);
  font-size: 11px;
  cursor: pointer;
  padding: 1px 6px;
}
.drawer__remove:hover {
  border-color: #ff6b6b;
  color: #ff6b6b;
}
.drawer__notice {
  margin: 0;
  padding: 6px 8px;
  font-size: 11px;
  color: #ff6b6b;
  opacity: 0.85;
  letter-spacing: 1px;
}
.drawer__foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 16px;
  border-top: 1px solid #1f2a1f;
}
.drawer__prompt {
  opacity: 0.6;
}
.drawer__field {
  flex: 1;
  min-width: 0;
  background: #0a0e0a;
  border: 1px solid #1f2a1f;
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  font-size: 12px;
  padding: 5px 8px;
  outline: none;
}
.drawer__go {
  background: none;
  border: 1px solid #1f2a1f;
  color: var(--app-color, #39ff14);
  cursor: pointer;
  padding: 4px 8px;
}
.drawer__new {
  background: none;
  border: 1px solid var(--app-color, #39ff14);
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  font-size: 11px;
  cursor: pointer;
  padding: 4px 6px;
  letter-spacing: 1px;
}
.drawer__new:hover {
  background: #0a0e0a;
}
@media (pointer: coarse), (max-width: 600px) {
  .drawer button, .drawer__field { min-height: 44px; min-width: 44px; box-sizing: border-box; }
}
</style>
