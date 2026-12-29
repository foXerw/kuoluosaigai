<template>
  <div v-focus-dialog class="deck" role="dialog" aria-modal="true" aria-label="BOT DECK">
    <header class="deck__top">
      <span class="deck__title">&gt; BOT DECK // 个人 AI Bot 控制台</span>
      <span v-if="store.saving" role="status">正在保存…</span>
      <button class="deck__close" aria-label="关闭" @click="$emit('close')">✕</button>
    </header>

    <nav v-if="remote" class="deck__nav">
      <button class="deck__nav-btn" :class="{ 'deck__nav-btn--on': deckMode === 'local' }" @click="deckMode = 'local'">
        本浏览器
      </button>
      <button
        v-for="d in remote.devices"
        :key="d.deviceId"
        class="deck__nav-btn"
        :class="{ 'deck__nav-btn--on': deckMode === 'remote' && remote.selectedId === d.deviceId }"
        @click="openRemote(d.deviceId)"
      >{{ d.name }}</button>
      <button class="deck__nav-btn" @click="deckMode = 'remote'">＋ 配对设备</button>
    </nav>

    <div v-if="deckMode === 'local'" class="deck__body">
      <p v-if="store.storageConflict" role="alert" class="deck__warn deck__warn--yellow">
        其他页面修改了配置。冲突的内容未写入，请复制需要保留的修改，再刷新核对。
      </p>
      <p v-if="store.storageDegraded" class="deck__warn deck__warn--yellow">
        &gt; ⚠ 本地存储不可用，本次配置仅存内存，刷新即丢。
      </p>
      <p v-if="store.leaseDegraded" class="deck__warn deck__warn--yellow">
        &gt; ⚠ 存储异常，跨标签互斥降级——多标签同开一个 bot 会双份烧 token。
      </p>

      <section class="deck__sec">
        <h3 class="deck__sec-title">&gt; PROVIDERS</h3>
        <div class="deck__presets">
          <button v-for="p in presets" :key="p.name" class="deck__preset" @click="usePreset(p)">
            {{ p.name }}
          </button>
        </div>
        <form class="deck__pform" @submit.prevent="submitProvider">
          <input v-model="prov.name" class="deck__name-input" placeholder="名称" />
          <input v-model="prov.baseUrl" class="deck__baseurl-input" placeholder="https://api.example.com/v1" spellcheck="false" />
          <input v-model="prov.apiKey" class="deck__key-input" type="password" placeholder="API key" autocomplete="off" spellcheck="false" />
          <button class="deck__prov-add" type="button" @click="submitProvider">+ ADD</button>
        </form>
        <p class="deck__note">&gt; token 只存本机浏览器，页面直连 AI 服务商。同源脚本可读取本地密钥，请使用限额专用密钥，勿在共享设备保存。</p>
        <p v-if="provError" class="deck__errline">&gt; {{ provError }}</p>
        <ul class="deck__plist">
          <li v-for="p in store.providers" :key="p.id" class="deck__prov">
            ▸ {{ p.name }} · {{ p.baseUrl }} · key {{ p.apiKey ? '●●● 已设' : '未设' }}
            <button class="deck__prov-del" type="button" aria-label="删除该 provider" @click="removeProvider(p.id)">✕</button>
          </li>
          <li v-if="!store.providers.length" class="deck__empty">&gt; 还没有 provider——上面选个预设加一个。</li>
        </ul>
      </section>

      <section class="deck__sec">
        <h3 class="deck__sec-title">
          &gt; BOTS <span class="deck__count">[{{ store.bots.length }}/{{ maxBots }}]</span>
        </h3>
        <p v-if="atMax" class="deck__warn">&gt; MAX · {{ store.bots.length }}/{{ maxBots }} 已满，删一个才能再建。</p>
        <SharedBudget :store="store" editable />
        <BotCard
          v-for="bot in store.bots"
          :key="bot.id"
          :bot="bot"
          :providers="store.providers"
          :get-tools="store.tools"
          @start="store.startBot(bot.id)"
          @cancel-generation="store.cancelGeneration(bot.id)"
          @stop="store.stopBot(bot.id)"
          @request-stop="store.requestStop(bot.id)"
          @switch-room="(rid) => store.switchBotRoom(bot.id, rid)"
          @clear-buffer="store.clearBotBuffer(bot.id)"
          @update="(patch) => store.updateBot(bot.id, patch)"
          @remove="store.removeBot(bot.id)"
        />
        <p v-if="!store.bots.length" class="deck__empty">&gt; 空船坞——下面 NEW BOT 造一个。</p>
      </section>

      <section class="deck__sec">
        <h3 class="deck__sec-title">&gt; NEW BOT</h3>
        <form class="deck__bform" @submit.prevent="submitBot">
          <label>
            人格名 {{ form.name.length }}/12
            <input v-model="form.name" class="deck__bot-name-input" maxlength="12" placeholder="≤12 字" />
          </label>
          <label>
            性格描述
            <textarea v-model="form.persona" class="deck__persona-input" rows="2" placeholder="它是什么路数的嘴替"></textarea>
          </label>
          <label>
            话痨度 {{ form.chattiness }}
            <input v-model.number="form.chattiness" class="deck__chattiness-input" type="range" min="0" max="100" />
          </label>
          <label>
            Provider
            <select v-model="form.providerId" class="deck__provider-select">
              <option :value="null">（未选——可先建后编辑）</option>
              <option v-for="p in store.providers" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </label>
          <label>
            Model
            <input v-model="form.model" class="deck__model-input" placeholder="deepseek-chat 等" spellcheck="false" />
          </label>
          <label>
            Temperature {{ form.temperature }}
            <input v-model.number="form.temperature" class="deck__temp-input" type="range" min="0" max="2" step="0.1" />
          </label>
          <label>
            初始房间
            <input v-model="form.roomId" class="deck__room-input" placeholder="房间 ID" spellcheck="false" />
          </label>
          <button class="deck__create" type="button" :disabled="atMax" @click="submitBot">+ 新建 BOT</button>
          <p v-if="createError" class="deck__errline">&gt; {{ createError }}</p>
        </form>
      </section>

      <section class="deck__sec">
        <h3 class="deck__sec-title">&gt; EXPORT</h3>
        <label class="deck__target">常驻端连接的聊天服务器
          <input v-model.trim="targetUrl" class="deck__server-url" spellcheck="false" placeholder="wss://chat.example.com" />
        </label>
        <p v-if="endpointWarning" class="deck__warn">{{ endpointWarning }}</p>
        <label v-if="groups.length > 1" class="deck__target">按服务商和模型分别导出
          <select v-model="groupId" class="deck__export-group">
            <option value="">请选择一组</option>
            <option v-for="g in groups" :key="g.id" :value="g.id">
              {{ g.provider?.name || '未选服务商' }} · {{ g.model || '未选模型' }} · {{ g.bots.map(b => b.name).join('、') }}
            </option>
          </select>
        </label>
        <p v-if="exportError" role="alert" class="deck__errline">{{ exportError }}</p>
        <button class="deck__export" :disabled="store.saving || !groups.length" type="button" @click="exportConfig">⇩ 导出 saigai-bot.config.js</button>
        <p class="deck__note">&gt; 仅在本机内存里生成文件并触发下载，全程无任何网络请求；API key 写成 process.env.KUO_LLM_KEY 占位，额外路由使用 KUO_ROUTE_KEY_1 等环境变量。请核对导出的知识库、地址和各路由对应的密钥。</p>
      </section>

      <p class="deck__foot">&gt; badge（BOT·人格名）公开可被仿造 · 标签页后台时定时器节流，回复迟到属预期（B14）。[ESC] 关面板，bot 照跑。</p>
    </div>
    <RemoteDeck v-else :store="remote" />
  </div>
</template>

<script>
import { focusDialog } from '../focusDialog'
// BotDeck（Task 9 / spec §8.4）：BOT 控制台覆盖层——providers 配置 + 卡片列表 + 新建表单。
// 唯一数据入口是 props.store（Task 8 createBotStore 单例）：卡片只 emit，本组件负责接线
// startBot/stopBot/switchBotRoom/clearBotBuffer/updateBot/removeBot/removeProvider。
// otherTab 刷新路径（审查轮 1 Finding #1 收口 + 终审 #8）：spec §7 明文「打开时 +
// storage 事件时检查」——mounted 即 store.refreshLeases()（他 tab 状态在面板关着时
// 错过的 storage 事件靠打开补齐），window 'storage'(LEASE_KEY) 只作触发信号；判定
// 全部交给 store.refreshLeases()——组件不复刻租约解析器/tabId 排除/新鲜度计算。
import BotCard from './BotCard.vue'
import SharedBudget from './SharedBudget.vue'
import RemoteDeck from './RemoteDeck.vue'
import { MAX_BOTS, PROVIDER_PRESETS } from '../bots/store'
// R18(2)：新建表单的拟人参数默认取 core 权威常量——写死字面量会让 core 默认日后改动
// 传不到 UI 新建的 bot（表单初值作为显式值流进 addBot，绕开 normalizeCfg 缺省）。
import { DEFAULT_CHATTINESS, DEFAULT_TEMPERATURE, validSharedBudget } from 'kuoluosaigai-bot-core'
import { buildConfigFile, exportGroups, exportEndpoint, checkExport } from '../bots/export'
import { LEASE_KEY } from '../bots/lease'
import { PUBLIC_ROOM_IDS } from '../theme/channels'

// Two tabs can create their first bot before either has seen the other's ID.
function localId(prefix) {
  const bytes = globalThis.crypto?.getRandomValues?.(new Uint8Array(10))
  if (bytes) return prefix + '-' + Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

export default {
  directives: { focusDialog },
  name: 'BotDeck',
  components: { BotCard, SharedBudget, RemoteDeck },
  props: {
    store: { type: Object, required: true },
    // 新建表单默认房间：App 传落地房；缺省时退回首个公共房（向后兼容）
    initialRoomId: { type: String, default: '' },
    // P3c：远端设备 store（App 注入）；缺省时不显示 deck 切换，纯本地行为零变化
    remote: { type: Object, default: null },
  },
  emits: ['close'],
  data() {
    return {
      deckMode: 'local',
      presets: PROVIDER_PRESETS,
      maxBots: MAX_BOTS,
      prov: { name: '', baseUrl: '', apiKey: '' },
      form: {
        name: '',
        persona: '',
        chattiness: DEFAULT_CHATTINESS, // R18(2)：core 权威常量，杜绝 UI 侧第二份默认
        providerId: null,
        model: '',
        temperature: DEFAULT_TEMPERATURE, // spec §7 钉死默认（终审 M1）——R18(2) 同上收口 core
        roomId: this.initialRoomId || PUBLIC_ROOM_IDS[0] || '',
      },
      createError: '',
      exportError: '',
      groupId: '',
      targetUrl: exportEndpoint(this.store.serverUrl),
      provError: '', // 终审 #9：provider 删除被拒时的行内提示
    }
  },
  computed: {
    groups() {
      return exportGroups(this.store.providers, this.store.bots)
    },
    endpointWarning() {
      if (!exportEndpoint(this.targetUrl)) return '请确认常驻端可访问的聊天服务器地址。'
      if (exportEndpoint(this.targetUrl) !== exportEndpoint(this.store.serverUrl)) {
        return '此地址与当前聊天服务器不同，导出前请核对。'
      }
      if (/[?#@]/.test(this.store.serverUrl)) return '已移除凭据或临时参数，请核对目标地址。'
      if (['localhost', '127.0.0.1', '[::1]'].includes(new URL(this.targetUrl).hostname)) {
        return '这是本机地址。若常驻端运行在另一台设备，请改成它能访问的地址。'
      }
      return ''
    },
    atMax() {
      return this.store.bots.length >= MAX_BOTS
    },
  },
  mounted() {
    // 终审 #8：spec §7「打开时 + storage 事件时检查」——面板关着时错过他 tab 的
    // storage 事件（如他 tab 已停），挂载即重查一次，过期 otherTab 不会永挂禁启动钮
    this.checkExpiry()
    this._onKey = (e) => {
      if (e.key === 'Escape') this.$emit('close')
    }
    this._onStorage = (e) => {
      if (e.key !== LEASE_KEY) return
      this.checkExpiry()
    }
    window.addEventListener('keydown', this._onKey)
    window.addEventListener('storage', this._onStorage)
  },
  beforeUnmount() {
    clearTimeout(this._leaseTimer)
    window.removeEventListener('keydown', this._onKey)
    window.removeEventListener('storage', this._onStorage)
  },
  methods: {
    checkExpiry() {
      clearTimeout(this._leaseTimer)
      this.store.refreshLeases()
      if (this.store.bots.some(bot => bot.rt.otherTab)) {
        this._leaseTimer = setTimeout(this.checkExpiry, 1000)
      }
    },
    openRemote(deviceId) {
      this.deckMode = 'remote'
      if (this.remote) this.remote.select(deviceId)
    },
    usePreset(p) {
      this.prov.name = p.name
      this.prov.baseUrl = p.baseUrl
    },
    submitProvider() {
      const name = this.prov.name.trim()
      const baseUrl = this.prov.baseUrl.trim()
      if (!name || !baseUrl) return // 名称/baseUrl 缺一不提交
      this.store.addProvider({ id: localId('provider'), name, baseUrl, apiKey: this.prov.apiKey })
      this.prov = { name: '', baseUrl: '', apiKey: '' } // key 输入即清（不回显残留）
    },
    // 同时检查编辑中的引用和持有页实际使用的服务商。
    // 拦截放 UI 层：被 bot 引用时拒删并提示，防止 bot 静默悬空 providerId
    removeProvider(id) {
      if (this.store.bots.some(b=>[b.providerId,b.generation?.advancedProvider,b.generation?.fallbackProvider].includes(id))) {
        this.provError = '该 provider 正被 bot 引用——请先调整 bot 的 Provider 或删除对应 bot'
        return
      }
      this.provError = this.store.removeProvider(id) === false
        ? '运行实例仍在使用此服务商，请先请求停止，等另一页释放后再删除。' : ''
    },
    submitBot() {
      if (this.atMax) return
      const name = this.form.name.trim()
      const roomId = this.form.roomId.trim()
      if (!name) {
        this.createError = '人格名必填（≤12 字）'
        return
      }
      if (!roomId) {
        this.createError = '初始房间 ID 必填'
        return
      }
      const res = this.store.addBot({
        id: localId('bot'),
        name,
        persona: this.form.persona,
        chattiness: Number(this.form.chattiness),
        providerId: this.form.providerId,
        model: this.form.model.trim(),
        temperature: Number(this.form.temperature),
        roomId,
      })
      if (res && res.error === 'MAX_BOTS') {
        this.createError = `MAX · 上限 ${MAX_BOTS} 个 bot`
        return
      }
      this.createError = ''
      this.form.name = ''
      this.form.persona = ''
    },
    // Task 13 / §8.1.1 配置桥：deck → daemon 手写配置文件。硬约束「全程本地」——序列化
    // 产物只进 Blob 再走 a.download 触发浏览器本地存盘，不碰 fetch/XHR/WebSocket。
    // apiKey 由序列化器统一写 process.env.KUO_LLM_KEY 占位（A1），store 里的明文 key
    // 在 buildConfigFile 层就没有导出面。
    async exportConfig() {
      this.exportError = ''
      if (this.store.saving) await this.store.whenSaved()
      if (!this.store.canExport()) {
        this.exportError = '配置已在其他页面修改，未下载旧版本。请保留本页修改并刷新后导出。'
        return
      }
      const group = this.groups.length === 1 ? this.groups[0] : this.groups.find(g => g.id === this.groupId)
      this.exportError = checkExport(group, this.targetUrl)
      if (this.exportError) return
      if (this.store.sharedBudget != null && !validSharedBudget(this.store.sharedBudget)) {
        this.exportError = '共享预算无效，请先检查额度和单价。'
        return
      }
      let text
      try {
        text = buildConfigFile({
          sharedBudget:this.store.sharedBudget, providers:[group.provider,...this.store.providers.filter(p=>p.id!==group.provider.id)],
          bots:group.bots, serverUrl:this.targetUrl,
        })
      } catch (e) { this.exportError=e.message; return }
      const blob = new Blob([text], { type: 'text/javascript;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'saigai-bot.config.js'
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    },
  },
}
</script>

<style scoped>
.deck {
  position: fixed;
  inset: 0;
  z-index: 120; /* 盖过 RulesModal(110)；与聊天室弹窗互不嵌套可同时开 */
  background: rgba(6, 16, 6, 0.97);
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  display: flex;
  flex-direction: column;
}
.deck__top {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid #1f2a1f;
  font-size: 12px;
  letter-spacing: 1px;
}
.deck__close {
  background: none;
  border: 1px solid var(--app-color, #39ff14);
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  cursor: pointer;
  padding: 2px 8px;
}
.deck__close:hover {
  border-color: #ff6b6b;
  color: #ff6b6b;
}
.deck__body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 16px 32px;
  max-width: 860px;
  width: 100%;
  margin: 0 auto;
}
.deck__sec {
  margin-bottom: 24px;
}
.deck__sec-title {
  margin: 0 0 10px;
  font-size: 12px;
  font-weight: normal;
  letter-spacing: 1px;
  border-bottom: 1px dashed #1f2a1f;
  padding-bottom: 4px;
}
.deck__count {
  opacity: 0.6;
}
.deck__warn {
  margin: 0 0 12px;
  color: #ffb000;
  border: 1px solid #3a2f10;
  padding: 4px 8px;
}
.deck__presets {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.deck__preset {
  background: none;
  border: 1px solid #1f2a1f;
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  cursor: pointer;
  padding: 2px 10px;
}
.deck__preset:hover {
  border-color: var(--app-color, #39ff14);
}
.deck__target,
.deck__pform,
.deck__bform {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.deck__target {
  margin-bottom: 12px;
}
.deck__target select {
  max-width: 100%;
}
.deck__pform {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
}
.deck__pform input {
  flex: 1;
  min-width: 140px;
}
.deck__bform label {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.deck input,
.deck textarea,
.deck select {
  background: none;
  border: 1px solid #1f2a1f;
  color: inherit;
  font-family: var(--app-mono);
  padding: 3px 8px;
  flex: 1;
  min-width: 120px;
}
.deck input[type="range"] {
  padding: 0;
  border: none;
  accent-color: var(--app-color, #39ff14);
}
.deck__create,
.deck__prov-add,
.deck__export {
  align-self: flex-start;
  background: none;
  border: 1px solid var(--app-color, #39ff14);
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  cursor: pointer;
  padding: 3px 14px;
}
.deck__create:disabled,
.deck__prov-add:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.deck__note {
  margin: 8px 0;
  opacity: 0.75;
  font-size: 11px;
}
.deck__plist {
  list-style: none;
  margin: 0;
  padding: 0;
}
.deck__prov {
  padding: 2px 0;
  word-break: break-word;
}
.deck__prov-del {
  background: none;
  border: 1px solid #1f2a1f;
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  cursor: pointer;
  padding: 0 6px;
  margin-left: 6px;
}
.deck__prov-del:hover {
  border-color: #ff6b6b;
  color: #ff6b6b;
}
.deck__empty {
  margin: 4px 0;
  opacity: 0.5;
}
.deck__errline {
  margin: 0;
  color: #ff6b6b;
}
.deck__foot {
  margin: 0;
  font-size: 11px;
  letter-spacing: 1px;
  opacity: 0.5;
}

/* P3c deck 切换 */
.deck__nav {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 18px;
  border-bottom: 1px solid rgba(57, 255, 20, 0.25);
}
.deck__nav-btn {
  background: transparent;
  border: 1px solid rgba(57, 255, 20, 0.4);
  color: inherit;
  font: inherit;
  font-size: 11px;
  padding: 3px 9px;
  cursor: pointer;
}
.deck__nav-btn--on {
  background: rgba(57, 255, 20, 0.18);
}
@media (pointer: coarse), (max-width: 600px) {
  .deck button {
    min-width: 44px;
    min-height: 44px;
  }
  .deck__prov-del { margin-inline-start: 6px; }
}
</style>
