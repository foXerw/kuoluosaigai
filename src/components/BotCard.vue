<template>
  <article class="bot-card" :class="{ 'bot-card--other': bot.rt.otherTab }">
    <header class="bot-card__head">
      <span class="bot-card__lamp" :class="`bot-card__lamp--${bot.rt.status}`" :title="statusLabel"></span>
      <span class="bot-card__name">{{ bot.name }}</span>
      <span class="bot-card__badge">BOT·{{ bot.name }}</span>
      <span v-if="!bot.rt.otherTab" class="bot-card__state">{{ statusLabel }}</span>
      <span v-if="bot.rt.otherTab" class="bot-card__tabhint">在另一标签运行中<span v-if="bot.rt.leaseSeconds"> · 若未续约，{{ bot.rt.leaseSeconds }} 秒后可接管</span></span>
    </header>

    <p v-if="bot.rt.error" class="bot-card__error">&gt; {{ bot.rt.error }}</p>
    <p v-else-if="reason" class="bot-card__error" role="status">{{ reason }}</p>
    <p v-if="providerPending" role="status" class="bot-card__hint">服务商或模型已修改（含对话设置），请重新启动机器人。</p>
    <p v-if="resumeTime && !providerPending && !budgetPending" class="bot-card__hint">暂停调用 · 预计 {{ resumeTime }} UTC 恢复</p>

    <div class="bot-card__meta">
      <label class="bot-card__room">
        &gt; 当前房 {{ currentRoom || '—' }}
        <input
          v-model="roomDraft"
          class="bot-card__room-input"
          :placeholder="currentRoom || '房间 ID'"
          spellcheck="false"
          @keyup.enter="confirmRoom"
        />
        <button class="bot-card__room-go" :disabled="!canSwitch || bot.rt.otherTab" @click="confirmRoom">切房</button>
      </label>
      <span class="bot-card__stat">
        本次会话 {{ bot.rt.session.promptTokens + bot.rt.session.completionTokens }} tokens ·
        输入 {{ bot.rt.session.promptTokens }} / 输出 {{ bot.rt.session.completionTokens }} ·
        发言 {{ bot.rt.session.messages }}
      </span>
      <span v-if="hourlyCap == null" class="bot-card__stat">小时额度未知</span>
      <span v-else-if="hourlyCap === 0" class="bot-card__stat">仅响应点名</span>
      <span v-else class="bot-card__stat">普通发言小时余量 {{ hourLeft }}/{{ hourlyCap }}
        <meter aria-label="每小时发言剩余额度" min="0" :max="hourlyCap" :value="hourLeft" :low="hourlyCap * 0.2" :optimum="hourlyCap"></meter></span>
    </div>

    <p v-if="activeBudget && uncertain" class="bot-card__hint">用量待核对，请检查服务商账单。</p>
    <p v-else-if="activeBudget" class="bot-card__hint">
      估算费用 {{ cost }} / {{ activeBudget.limit }} · 每次启动最多 {{ activeBudget.requests }} 次请求
    </p>
    <p v-if="!uncertain && (activeBudget?.dailyLimit || activeBudget?.monthlyLimit)" class="bot-card__hint">
      UTC 费用
      <span v-if="activeBudget.dailyLimit"> · 今日 {{ displayAmount(period?.today) }} / {{ activeBudget.dailyLimit }}</span>
      <span v-if="activeBudget.monthlyLimit"> · 本月 {{ displayAmount(period?.month) }} / {{ activeBudget.monthlyLimit }}</span>
    </p>
    <p v-if="budgetWarning" role="status" class="bot-card__hint">{{ budgetWarning }}</p>
    <p v-if="bot.rt.spendingError" class="bot-card__error">用量未能持久保存，请检查存储和服务商账单。</p>
    <p v-if="budgetPending" class="bot-card__hint">预算已修改，重新启动后生效。</p>
    <p v-if="!showWatch && bot.rt.attempts == null" class="bot-card__hint">此设备未提供预算和请求计数。</p>
    <p v-if="bot.rt.attempts" class="bot-card__hint">
      已请求 {{ bot.rt.attempts }} 次（含重试）
      <span v-if="bot.rt.lastLatencyMs != null"> · 最近成功耗时 {{ bot.rt.lastLatencyMs }} ms</span>
      <span v-if="bot.rt.lastErrorKind"> · 最近错误 {{ bot.rt.lastErrorKind }}</span>
      <span v-if="bot.rt.consecutiveFailures"> · 连续失败 {{ bot.rt.consecutiveFailures }} 次</span>
      <span v-if="utc(bot.rt.lastSuccessAt)"> · 最近成功 {{ utc(bot.rt.lastSuccessAt) }} UTC</span>
    </p>
    <p v-if="bot.rt.waitingUntil" role="status">等待分钟额度，整轮暂未发送，可取消。</p>
    <p v-if="bot.rt.deliveryError"  role="status">{{ ({room:'当前房间未获准调用模型。',partial:'只确认了部分回答，请检查房间后再决定是否重发。',unconfirmed:'回执未齐，不会自动重发。',rejected:'消息未获服务端确认。',estimate:'预估费用超过可用额度，本轮未调用。',limit:'本轮发言额度不足。',provider:'路由服务商不可用，请检查配置。'})[bot.rt.deliveryError] || '回复过长，本轮未发出，请缩小问题范围。' }}</p>
    <p v-if="showWatch && bot.rt.intent" class="bot-card__hint">
      {{ bot.rt.intent }} · {{ bot.rt.modelUsed || '正在选择模型' }}
      <span v-if="bot.rt.estimatedRequest != null"> · 预估 {{ displayAmount(bot.rt.estimatedRequest) }}</span>
      <span v-if="bot.rt.visibleLatencyMs != null"> · 上次送达 {{ bot.rt.visibleLatencyMs }} ms</span>
    </p>
    <p v-if="bot.rt.references || bot.rt.advanced" class="bot-card__hint">
      {{ bot.rt.advanced ? '已选进阶模型' : '已选主模型' }} · 命中知识库 {{ bot.rt.references || 0 }} 条
    </p>
    <p v-if="bot.rt.contextSize" class="bot-card__hint">
      <span v-if="showWatch && bot.rt.tone">{{ bot.rt.tone }} · </span>本轮上下文 {{ bot.rt.contextSize }} 条 · 话题摘录 {{ bot.rt.noteCount }} 条 · 此前互动 {{ bot.rt.turnCount }} 轮
      <span v-if="bot.rt.fallback"> · 已切换备用模型</span>
    </p>
    <p v-if="bot.rt.retryAfter > clock" class="bot-card__hint">模型连续失败，{{ utc(bot.rt.retryAfter) }} UTC 后再试。</p>
    <p v-if="bot.rt.queued" role="status">待回复 {{ bot.rt.queued }} 条 · 取消生成也会清除队列</p>
    <div v-if="bot.rt.generating" class="bot-card__progress">
      <span role="status">正在生成{{ bot.rt.generatedChars ? ' · ' + bot.rt.generatedChars + ' 字' : '' }}</span>
      <p v-if="showWatch && bot.rt.partial">{{ bot.rt.partial }}</p>
      <small>取消会停止本轮回复，已提交的请求可能计费。</small>
    </div>
    <p v-if="bot.rt.unbudgeted" class="bot-card__hint" role="status">
      未设置费用上限，小时发言限制不能限制模型费用。
      <span v-if="bot.rt.unbudgeted === 'blocked'">请先由设备主人配置默认预算，再重新创建。</span>
    </p>
    <div v-if="confirmCost && bot.rt.unbudgeted === 'confirm' && !startDisabled" class="bot-card__ops">
      <button type="button" @click="confirmCost = false">取消</button>
      <button type="button" class="bot-card__confirm-cost" @click="confirmCost = false; $emit('start-unbudgeted')">确认无金额上限启动</button>
    </div>
    <footer class="bot-card__ops">
      <button class="bot-card__start" :disabled="startDisabled || bot.rt.unbudgeted === 'blocked'" @click="bot.rt.unbudgeted ? confirmCost = true : $emit('start')">▶ 启动</button>
      <button v-if="bot.rt.generating || bot.rt.queued" class="bot-card__cancel" @click="$emit('cancel-generation')">取消生成</button>
      <button v-if="!showWatch && running" @click="$emit('clear-buffer')">清空记忆</button>
      <button class="bot-card__stop" :disabled="stopDisabled" @click="$emit('stop')">■ 停止</button>
      <button v-if="showWatch" class="bot-card__expand" @click="expanded = !expanded">
        {{ expanded ? '收起观战' : '展开观战' }}
      </button>
      <button class="bot-card__edit-toggle" @click="toggleEdit">{{ editing ? '取消编辑' : '编辑' }}</button>
      <button v-if="bot.rt.otherTab" class="bot-card__request-stop" :disabled="bot.rt.stopRequested"
        @click="$emit('request-stop')">{{ bot.rt.stopRequested ? '等待对方停止…' : '请求另一页停止' }}</button>
      <button ref="removeButton" class="bot-card__remove" :disabled="bot.rt.otherTab" @click="askRemove">✕ 删除</button>
    </footer>

    <div v-if="confirming && !bot.rt.otherTab" class="bot-card__ops bot-card__confirm" role="group"
      aria-label="确认删除机器人" @keydown.esc.stop.prevent="cancelRemove">
      <span>确认{{ running ? '停止并' : '' }}删除「{{ bot.name }}」？</span>
      <button ref="cancelButton" type="button" @click="cancelRemove">取消</button>
      <button type="button" class="bot-card__confirm-remove" @click="confirmRemove">确认删除</button>
    </div>

    <BotStudio v-if="showWatch && bot.rt.status === 'open' && getTools?.(bot.id)" :key="bot.rt.roomId"
      :tools="getTools(bot.id)" :rev="bot.rt.rev" :busy="bot.rt.generating" />
    <div v-if="expanded && showWatch" class="bot-card__watch">
      <div class="bot-card__frames">
        <p v-for="(f, i) in frames" :key="i" class="bot-card__frame">
          <span v-if="f.badge" class="bot-card__frame-badge">[{{ f.badge }}]</span>
          <span class="bot-card__frame-nick">{{ f.nick }}</span>
          <span class="bot-card__frame-text">{{ f.text }}</span>
        </p>
        <p v-if="!frames.length" class="bot-card__empty">&gt; 缓冲为空——进房开聊或等 bot 自己开口。</p>
      </div>
      <button class="bot-card__clear" @click="$emit('clear-buffer')">清空缓冲与记忆</button>
    </div>

    <form v-if="editing" class="bot-card__edit" @submit.prevent="saveEdit">
      <p v-if="running || bot.rt.otherTab" class="bot-card__hint">&gt; 运行中：实例持创建时快照，保存后需重启才生效。切换本地服务商将停止旧实例。</p>
      <label>人格名 <input v-model="draft.name" class="bot-card__name-input" maxlength="12" /></label>
      <label>性格 <textarea v-model="draft.persona" class="bot-card__persona-input" rows="2"></textarea></label>
      <label>
        话痨度 {{ draft.chattiness }}
        <input v-model.number="draft.chattiness" class="bot-card__chattiness-input" type="range" min="0" max="100" />
      </label>
      <p class="bot-card__hint" v-if="showWatch">自动回复可能向 {{ destinations }} 发送本房近期发言、启用的记忆和匹配资料。回复会在房间公开。</p>
      <details class="model-access">
        <summary>服务商与基础模型 · {{ draft.model || '未选择' }}</summary>
      <label>
        Provider
        <select v-model="draft.providerId" class="bot-card__provider-select">
          <option :value="null">（未选）</option>
          <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </label>
      <label>Model <input v-model="draft.model" class="bot-card__model-input" spellcheck="false" /></label>
      <label>
        Temperature {{ draft.temperature }}
        <input v-model.number="draft.temperature" class="bot-card__temp-input" type="range" min="0" max="2" step="0.1" />
      </label>
      </details>
      <fieldset v-if="showWatch">
        <label><input type="checkbox" v-model="limitEnabled"> 启用单次运行预算</label>
        <details v-if="limitEnabled" open>
          <summary>费用、请求次数与周期上限</summary>
          <label>费用上限 <input type="number" min="0" step="any" v-model.number="pricing.limit"></label>
          <label>输入单价 / 百万 tokens <input type="number" min="0" step="any" v-model.number="pricing.input"></label>
          <label>输出单价 / 百万 tokens <input type="number" min="0" step="any" v-model.number="pricing.output"></label>
          <label>请求次数上限（含重试）<input type="number" min="1" v-model.number="pricing.requests"></label>
          <label>每日费用上限（可选）<input type="number" min="0" step="any" v-model.number="pricing.dailyLimit"></label>
          <label>每月费用上限（可选）<input type="number" min="0" step="any" v-model.number="pricing.monthlyLimit"></label>
          <label v-if="pricing.dailyLimit || pricing.monthlyLimit"><input type="checkbox" v-model="pricing.autoResume"> 周期额度重置后自动恢复（UTC，不重置单次运行额度）</label>
          <small>日、月额度按 UTC 结算，同一机器人重启后继续累计。请用同一币种。估算达到上限后阻止下次调用，末次可能超额。单次额度每次启动重新计算。</small>
        </details>
      </fieldset>
      <div v-if="showWatch" class="bot-card__ops">
        <button type="button" class="bot-card__generation" :aria-expanded="generationOpen" @click="generationOpen = !generationOpen">对话与模型设置</button>
      </div>
      <fieldset v-if="showWatch && generationOpen" class="generation-settings">
        <ModelOptions v-model="generation" :providers="providers" />
        <details>
          <summary>协议、上下文与模型切换</summary>
        <label>模型接口
          <select v-model="generation.protocol">
            <option value="chat">Chat · max_tokens</option>
            <option value="completion">Chat · max_completion_tokens</option>
            <option value="responses">Responses</option>
          </select>
        </label>
        <label>允许调用模型的房间 <input v-model.trim="generation.allowedRooms" maxlength="512" placeholder="房间 ID，以空格分隔。留空不限制"></label>
        <small>适用于主模型、进阶和备用接口，配置导出会包含此房间列表。</small>
        <label>上下文字符预算 <input v-model.number="generation.contextChars" type="number" min="512" max="16000"></label>
        <label>进阶模型 <input v-model.trim="generation.advancedModel" maxlength="128" placeholder="复杂问题、图片、音频和检索，可留空"></label>
        <label>备用模型 <input v-model.trim="generation.fallbackModel" maxlength="128" placeholder="可选独立接口，可留空"></label>
        </details>
        <label>输出 token 上限 <input v-model.number="generation.maxTokens" type="number" min="16" max="8192"></label>
        <details>
          <summary>知识库与文档 · {{ generation.knowledge.length }} 字</summary>
        <label>知识库（每行一条，最多 12000 字）
          <textarea v-model="generation.knowledge" rows="3" maxlength="12000" placeholder="例如 周六活动集合地点在西湖东门"></textarea>
        </label>
        <label>追加本地资料 · TXT / MD / CSV / TSV / PDF
          <input type="file" accept=".txt,.md,.markdown,.pdf,.csv,.tsv" @change="importText" :disabled="reading">
        </label>
        <small v-if="fileNotice" role="status">{{ fileNotice }}</small>
        <small>此机器人各房间共享资料，命中内容发给选中的服务商，导出包含知识库。导入后请检查内容再保存。</small>
        </details>
        <label><input type="checkbox" v-model="generation.stream"> 流式预览</label>
        <label v-if="generation.stream"><input type="checkbox" v-model="generation.shareDraft"> 向点名者实时显示草稿（最多 280 字，未完成的内容也会经过聊天服务）</label>
        <label><input type="checkbox" v-model="generation.memory"> 房间独立记忆</label>
        <small>话题摘录仅存内存，空闲 20 分钟后失效。备用模型用于限流、服务错误或输入能力不匹配。设置在下次启动后生效。</small>
        <p v-if="!generationValid" role="alert">请核对生成参数和成对单价。上下文 512 至 16000 字符，输出 16 至 8192 tokens。</p>
      </fieldset>
      <button :disabled="(limitEnabled && !budgetValid) || !generationValid || reading" class="bot-card__save"  type="button" @click="saveEdit">保存</button>
    </form>
  </article>
</template>

<script>
// BotCard（Task 9 / spec §8.4）：单 bot 卡片——纯展示 + 操作 emit，
// store 调用归 BotDeck（props 只有 {bot, providers}，不摸 store）。
// 观战窗数据 = bot.bufferFrames()（store.getBuffer 的委托糖），rt.rev 是刷新信号；
// B9：error 文案按 runner 契约永不含 key，卡片也只渲染 provider 的 name，不碰 apiKey。
import { readDocument } from '../bots/documents.js'
import ModelOptions from './ModelOptions.vue'
import BotStudio from './BotStudio.vue'
import { generationDefaults, validGeneration, sameGeneration, RHYTHM_DEFAULTS, estimatedCost, validBudget, restartState, periodAmounts, nearLimit, reasonText } from 'kuoluosaigai-bot-core'

const RUNNING_STATUSES = ['connecting', 'open', 'cooling'] // 本 tab 在跑（error 不算）
const STATUS_LABELS = {
  stopped: 'STOPPED',
  connecting: 'CONNECTING…',
  open: 'RUNNING',
  cooling: 'COOLING（冷却后自动恢复）',
  error: 'ERROR',
}

export default {
  name: 'BotCard',
  components: { BotStudio, ModelOptions },
  props: {
    getTools: Function,
    bot: { type: Object, required: true },
    providers: { type: Array, default: () => [] },
    // P3c：远端观战缓冲不经过中继（dev-state 只有运行态），远端面板隐藏观战区
    showWatch: { type: Boolean, default: true },
  },
  emits: ['cancel-generation', 'start', 'start-unbudgeted', 'stop', 'request-stop', 'switch-room', 'clear-buffer', 'update', 'remove'],
  data() {
    return {
      clock: Date.now(),
      expanded: false,
      confirming: false,
      reading:false, fileNotice:'', generationOpen: false, generation: { ...generationDefaults },
      confirmCost: false,
      limitEnabled: false, pricing: {},
      editing: false,
      roomDraft: '',
      draft: { name: '', persona: '', chattiness: 50, providerId: null, model: '', temperature: 0.7 },
    }
  },
  mounted() {
    this.clockTimer = setInterval(() => { this.clock = Date.now() }, 15000)
  },
  beforeUnmount() { clearInterval(this.clockTimer) },
  computed: {
    period() { return periodAmounts(this.bot.rt.spending, this.clock) },
    providerPending() {
      return this.showWatch ? restartState(this.bot).providerPending : this.bot.rt.providerPending
    },
    reason() { return reasonText(this.bot.rt.reasonCode) },
    uncertain() {
      return this.bot.rt.spendingError ||
        ['unpriced', 'unsettled', 'storage', 'unknown-day', 'unknown-month'].includes(this.bot.rt.reasonCode)
    },
    resumeTime() { return this.utc(this.bot.rt.resumeAt) },
    normalizedPricing() {
      const prices = { ...this.pricing }
      for (const key of ['dailyLimit', 'monthlyLimit']) {
        if (prices[key] === '') delete prices[key]
      }
      if (!prices.dailyLimit && !prices.monthlyLimit) delete prices.autoResume
      return prices
    },
    destinations() {
      const ids=[this.draft.providerId]
      for(const key of ['advanced','fallback'])
        if(this.generation[key+'Model'] && this.generation[key+'Provider']) ids.push(this.generation[key+'Provider'])
      return [...new Set(ids)].map(id=>{
        const p=this.providers.find(p=>p.id===id)
        try { return p.name+' ('+new URL(p.baseUrl).origin+')' } catch { return '未配置的服务商' }
      }).join('、')
    },
    generationValid() { return validGeneration(this.generation) },
    budgetValid() { return validBudget(this.normalizedPricing) },
    activeBudget() {
      return 'activeBudget' in this.bot.rt ? this.bot.rt.activeBudget : this.bot.budget
    },
    budgetPending() {
      if (!this.showWatch) return this.bot.rt.budgetPending
      return restartState(this.bot).pending
    },
    budgetWarning() {
      const budget = this.activeBudget
      if (!budget || this.uncertain || this.reason) return ''
      const { attempts, session } = this.bot.rt
      const spending = this.period
      const caps = [
        ['本月费用', spending?.month, budget.monthlyLimit],
        ['今日费用', spending?.today, budget.dailyLimit],
        ['本次费用', estimatedCost(budget, session), budget.limit],
        ['请求次数', attempts, budget.requests],
      ]
      const reached = caps.find(([, used, limit]) => used >= limit)
      if (reached) return reached[0] + '已达上限，下一次请求将被阻止。'
      const near = caps.find(([, used, limit]) => nearLimit(used, limit))
      return near ? near[0] + '已使用至少 80%，请留意剩余额度。' : ''
    },
    cost() { return this.displayAmount(estimatedCost(this.activeBudget, this.bot.rt.session)) },
    running() {
      return RUNNING_STATUSES.includes(this.bot.rt.status)
    },
    statusLabel() {
      if (this.resumeTime) return 'PAUSED'
      return STATUS_LABELS[this.bot.rt.status] || this.bot.rt.status
    },
    currentRoom() {
      return this.bot.rt.roomId || this.bot.roomId || ''
    },
    canSwitch() {
      return !!this.roomDraft.trim() && this.roomDraft.trim() !== this.currentRoom
    },
    startDisabled() {
      return this.bot.rt.otherTab || this.running
    },
    stopDisabled() {
      return this.bot.rt.otherTab || !this.running
    },
    hourlyCap() {
      if (!this.showWatch) return this.bot.hourlyBudget
      return this.bot.rt.activeHourlyCap ?? this.bot.hourlyBudget ?? RHYTHM_DEFAULTS.hourlyCap
    },
    hourLeft() {
      return Math.max(0, this.hourlyCap - (this.bot.rt.hourCount || 0))
    },
    frames() {
      this.bot.rt.rev // rev 变化即重读缓冲（裁定 F3：getBuffer 权威）
      return typeof this.bot.bufferFrames === 'function' ? this.bot.bufferFrames() : []
    },
  },
  methods: {
    utc(time) {
      return Number.isFinite(time) && Math.abs(time) <= 8.64e15
        ? new Date(time).toISOString().slice(0, 16).replace('T', ' ') : ''
    },
    displayAmount(value) {
      if (!Number.isFinite(value)) return '—'
      return Number(value.toFixed(5)) === value ? value.toFixed(5) : String(value)
    },
    askRemove() {
      this.confirming = true
      this.$nextTick(() => this.$refs.cancelButton?.focus())
    },
    cancelRemove() {
      this.confirming = false
      this.$refs.removeButton?.focus()
    },
    confirmRemove() {
      this.confirming = false
      if (!this.bot.rt.otherTab) this.$emit('remove')
    },
    confirmRoom() {
      const roomId = this.roomDraft.trim()
      if (!roomId) return
      this.$emit('switch-room', roomId)
    },
    async importText(event) {
      const file = event.target.files[0]
      if (!file) return
      const target = this.generation
      this.reading = true
      this.fileNotice = ''
      try {
        const text = await readDocument(file)
        const next = [target.knowledge, text].filter(Boolean).join('\n')
        if (next.length > 12000) throw Error('资料超过 12000 字，请先节选')
        if (this.generation === target) target.knowledge = next
        this.fileNotice = '已读入草稿，请检查后保存'
      } catch (e) { this.fileNotice = e.message }
      finally { this.reading = false; event.target.value = '' }
    },
    toggleEdit() {
      this.editing = !this.editing
      if (this.editing) {
        const b = this.bot
        this.generation = { ...generationDefaults, ...b.generation }
        this.generationOpen = false
        this.limitEnabled = !!b.budget && this.showWatch
        this.pricing = { ...(b.budget || { limit: '', input: '', output: '', requests: 50 }) }
        this.draft = {
          name: b.name,
          persona: b.persona,
          chattiness: b.chattiness,
          providerId: b.providerId,
          model: b.model,
          temperature: b.temperature,
        }
      }
    },
    saveEdit() {
      if (!this.generationValid || (this.limitEnabled && !this.budgetValid)) return
      this.$emit('update', {
        name: this.draft.name,
        persona: this.draft.persona,
        chattiness: Number(this.draft.chattiness),
        providerId: this.draft.providerId,
        model: this.draft.model,
        temperature: Number(this.draft.temperature),
        ...(this.showWatch && !sameGeneration(this.generation, this.bot.generation)
          ? { generation: { ...this.generation } } : {}),
        ...(this.showWatch && (this.limitEnabled || this.bot.budget)
          ? { budget: this.limitEnabled ? this.normalizedPricing : null } : {}),
      })
      this.editing = false
    },
  },
}
</script>

<style scoped>
.bot-card {
  border: 1px solid #1f2a1f;
  padding: 10px 12px;
  margin-bottom: 12px;
  font-family: var(--app-mono);
  font-size: 12px;
  color: var(--app-color, #39ff14);
  background: rgba(10, 18, 10, 0.6);
}
.bot-card--other {
  border-color: #3a2f10;
}
.bot-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.bot-card__lamp {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1px solid #1f2a1f;
  flex: none;
}
.bot-card__lamp--stopped {
  background: #333;
}
.bot-card__lamp--connecting {
  background: #ffb000;
}
.bot-card__lamp--open {
  background: #39ff14;
}
.bot-card__lamp--cooling {
  background: #22d3ee;
}
.bot-card__lamp--error {
  background: #ff6b6b;
}
.bot-card__name {
  font-size: 14px;
}
.bot-card__badge {
  opacity: 0.6;
  border: 1px dashed #1f2a1f;
  padding: 0 6px;
}
.bot-card__state {
  opacity: 0.8;
  letter-spacing: 1px;
}
.bot-card__tabhint {
  color: #ffb000;
}
.bot-card__error {
  margin: 6px 0 0;
  color: #ff6b6b;
  word-break: break-word;
}
.bot-card__meta {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  margin: 8px 0;
  opacity: 0.9;
}
.bot-card__room {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.bot-card__room-input {
  background: none;
  border: 1px solid #1f2a1f;
  color: inherit;
  font-family: var(--app-mono);
  padding: 1px 6px;
  width: 120px;
}
.bot-card__room-go,
.bot-card__ops button,
.bot-card__clear,
.bot-card__save {
  background: none;
  border: 1px solid var(--app-color, #39ff14);
  color: var(--app-color, #39ff14);
  font-family: var(--app-mono);
  cursor: pointer;
  padding: 1px 8px;
  font-size: 11px;
}
.bot-card__room-go:disabled,
.bot-card__ops button:disabled,
.bot-card__clear:disabled,
.bot-card__save:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.bot-card__ops {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.bot-card__confirm {
  margin-top: 8px;
  align-items: center;
}
.bot-card__confirm-remove,
.bot-card__remove {
  border-color: #ff6b6b !important;
  color: #ff6b6b !important;
}
.bot-card__watch {
  margin-top: 10px;
  border-top: 1px dashed #1f2a1f;
  padding-top: 8px;
}
.bot-card__frames {
  max-height: 180px;
  overflow-y: auto;
  background: rgba(0, 0, 0, 0.45);
  padding: 6px 8px;
}
.bot-card__frame {
  margin: 0 0 4px;
  line-height: 1.5;
  word-break: break-word;
}
.bot-card__frame-badge {
  opacity: 0.7;
}
.bot-card__frame-nick {
  opacity: 0.85;
}
.bot-card__frame-nick::after {
  content: ':';
  margin: 0 4px;
}
.bot-card__empty {
  margin: 0;
  opacity: 0.5;
}
.bot-card__progress { margin: 8px 0; padding: 8px; border-left: 2px solid currentColor; overflow-wrap: anywhere; }
.bot-card__progress p { white-space: pre-wrap; margin: 5px 0; }
.bot-card__edit input[type=checkbox] { flex: none; width: 18px; min-width: 18px; height: 18px; accent-color: var(--app-color); }
.bot-card__edit {
  margin-top: 10px;
  border-top: 1px dashed #1f2a1f;
  padding-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bot-card__edit label {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.bot-card__edit input,
.bot-card__edit textarea,
.bot-card__edit select {
  background: none;
  border: 1px solid #1f2a1f;
  color: inherit;
  font-family: var(--app-mono);
  padding: 2px 6px;
  flex: 1;
  min-width: 120px;
}
.bot-card__hint {
  margin: 0;
  color: #ffb000;
}
@media (pointer: coarse), (max-width: 600px) {
  .bot-card__ops button, .bot-card__room-go, .bot-card__save, .bot-card__clear {
    min-height: 44px;
    min-width: 44px;
    padding: 6px 10px;
    font-size: 13px;
  }
  .bot-card__room { flex-wrap: wrap; }
  .bot-card__edit details { min-width:0; width:100% }
  .bot-card__edit fieldset { min-width: 0; }
  .bot-card__edit input, .bot-card__edit select { max-width: 100%; }
}
.bot-card__edit summary { cursor:pointer; padding:12px 0; overflow-wrap:anywhere }
.bot-card__edit .bot-card__save { position:sticky;bottom:0;background:#092313;z-index:1;min-height:44px }
.bot-card__edit .generation-settings { display: grid; gap: 10px; min-width: 0; }
.bot-card__edit .generation-settings label { display: block; min-height: 44px; line-height: 1.65; }
.bot-card__edit .generation-settings input:not([type=checkbox]),
.bot-card__edit .generation-settings textarea,
.bot-card__edit .generation-settings select { display: block; box-sizing: border-box; width: 100%; min-width: 0; max-width: 100%; padding: 7px; min-height: 44px; font-size: 16px; }
.bot-card__edit .generation-settings input[type=checkbox] { width: 20px; height: 20px; margin: 12px 6px; vertical-align: middle; }
</style>
