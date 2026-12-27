<template>
  <section class="studio" v-if="snapshot.room">
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <details v-if="snapshot.answer">
      <summary>评价最近一次已送达的回复</summary>
      <p>{{ snapshot.answer.text }}</p>
      <p v-if="snapshot.answer.rating">已标记{{ snapshot.answer.rating === 'good' ? '有用' : '需改进' }}。反馈仅在本次运行中使用。</p>
      <label>纠正内容或表达建议<input maxlength="240" v-model="advice"></label>
      <div class="row">
        <button type="button" @click="rate('good')">有用</button>
        <button type="button" @click="rate('bad')">需改进</button>
        <button type="button" :disabled="busy" @click="rate('bad', true)">重新生成并发到房间</button>
      </div>
      <p>重新生成会再次调用模型，原消息保留。建议将作为本轮参考发给服务商。</p>
    </details>
    <details>
      <summary>本房记忆 · {{ snapshot.notes.length }} 条摘录 · {{ snapshot.pins.length }} 条手动保存</summary>
      <p>短期摘录可修改或忘记。聊天记录仍在房间中。清空缓冲会清除短期摘录和反馈。</p>
      <div v-for="note in snapshot.notes" :key="note.key" class="item">
        <p>{{ note.nick }} · {{ note.text }}</p>
        <button type="button" @click="edit(note)">编辑</button>
        <button type="button" @click="act(() => tools.revise(snapshot.room, note.key, ''))">忘记</button>
      </div>
      <p>仅在你手动保存时写入此浏览器。开启房间记忆后，资料会随本房对话发送给机器人配置的模型。请勿保存他人的个人信息。每房最多 12 条。</p>
      <div v-for="(pin, i) in snapshot.pins" :key="i" class="item">
        <p>{{ pin }}</p>
        <button type="button" @click="edit({ text: pin, index: i })">编辑资料</button>
        <button type="button" @click="act(() => tools.pin(snapshot.room, '', i, pin))">删除资料</button>
      </div>
      <form @submit.prevent="save">
        <label>{{ editing?.key ? '修改短期摘录' : '手动保存的本房资料' }}
          <textarea v-model="memory" :maxlength="editing?.key ? 128 : 160" rows="2" required></textarea>
        </label>
        <button type="submit" :disabled="!memory.trim()">{{ editing?.key ? '更新摘录' : '确认保存到本机' }}</button>
        <button v-if="editing" type="button" @click="edit(null)">取消编辑</button>
      </form>
    </details>
    <details>
      <summary>资料检索与图片、语音提问</summary>
      <p>检索只向中文维基百科提交检索词。请查看结果后选择一条作为参考。</p>
      <form @submit.prevent="search">
        <label>检索词<input v-model="keywords" maxlength="90" required></label>
        <button type="submit" :disabled="loading">联网检索</button>
      </form>
      <p v-if="noResults">没有找到资料，请更换关键词。</p>
      <div v-for="row in results" :key="row.url" class="item">
        <label><input type="radio" v-model="source" :value="row">{{ row.text }}</label>
        <a :href="row.url" target="_blank" rel="noreferrer">查看原文 ↗</a>
      </div>
      <button v-if="source" type="button" @click="source = null">取消引用</button>
      <form @submit.prevent="ask">
        <label>给机器人的问题<textarea v-model="question" rows="2" required maxlength="280"></textarea></label>
        <label>可选附件，最大 3 MiB
          <input type="file" ref="file" accept="image/png,image/jpeg,image/webp,audio/wav,audio/mpeg,audio/x-wav">
        </label>
        <p>图片和音频理解需要相应模型。音频请用 Chat 模式。问题、选中资料和附件会直接发给服务商，可能计费。只把回答和选中来源链接发到当前房间。请确认有权使用附件并公开回答。</p>
        <button type="submit" :disabled="busy || uploading || !question.trim()">调用模型并发布到 {{ snapshot.room }}</button>
      </form>
    </details>
  </section>
</template>

<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { mediaLimit } from 'kuoluosaigai-bot-core'
import { research } from '../bots/research.js'
const props = defineProps({ tools: { type: Object, required: true }, rev: Number, busy: Boolean })
const snapshot = computed(() => {
  void props.rev
  return props.tools.snapshot()
})
const error = ref(''), status = ref(''), advice = ref(''), memory = ref(''), editing = ref(null)
const keywords = ref(''), loading = ref(false), noResults = ref(false), source = ref(null), results = ref([])
const question = ref(''), file = ref(null), uploading = ref(false)
let controller
let disposed = false
onBeforeUnmount(() => { disposed = true; controller?.abort() })
watch(() => snapshot.value.answer?.id, () => { advice.value = '' })
watch(keywords, () => { controller?.abort(); results.value = []; source.value = null; noResults.value = false })
function act(fn, message = '已更新') {
  status.value = error.value = ''
  try { fn(); status.value = message; return true }
  catch (e) { error.value = e.message; return false }
}
function edit(note) { editing.value = note; memory.value = note?.text || '' }
function save() {
  const note = editing.value
  const room = snapshot.value.room
  if (act(() => note?.key ? props.tools.revise(room, note.key, memory.value) :
    props.tools.pin(room, memory.value, note?.index, note?.text))) edit(null)
}
function rate(rating, retry = false) {
  const s = snapshot.value
  act(() => props.tools.feedback(s.room, s.answer.id, rating, advice.value, retry), retry ? '已提交重新生成' : '已记录反馈')
}
async function search() {
  controller?.abort()
  controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
  error.value = status.value = ''
  results.value = []
  source.value = null
  loading.value = true
  try {
    const rows = await research(keywords.value, signal)
    if (!signal.aborted) { results.value = rows; noResults.value = !rows.length }
  } catch { if (!controller.signal.aborted) error.value = '检索失败，请稍后重试' }
  finally { loading.value = false }
}
async function ask() {
  const room = snapshot.value.room
  const payload = { question: question.value, source: source.value }
  const attachment = file.value.files[0]
  uploading.value = true
  try {
    if (attachment) {
      if (attachment.size > mediaLimit || !attachment.size) throw Error()
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = reject
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.readAsDataURL(attachment)
      })
      payload.media = { type: attachment.type, data }
    }
    if (disposed) return
    if (act(() => props.tools.ask(room, payload), '已提交，发送前可以取消生成')) {
      file.value.value = ''
      question.value = ''
      keywords.value = ''
      source.value = null
    }
  } catch { error.value = '读取附件失败，请选择 3 MiB 以内的非空文件' }
  finally { uploading.value = false }
}
</script>

<style scoped>
.studio { overflow-wrap: anywhere; line-height: 1.6; }
details { margin-top: 7px; border-top: 1px solid #345548; }
summary { cursor: pointer; padding: 11px 0; }
.item { border-left: 2px solid currentColor; padding: 3px 9px; margin: 10px 0; }
.row { display: flex; flex-wrap: wrap; gap: 6px; }
form { margin: 14px 0; }
p { margin: 6px 0; }
input:not([type=radio]), textarea { width: 100%; display: block; }
input, textarea, button { min-height: 44px; max-width: 100%; box-sizing: border-box; font: inherit; color: inherit; background: #071109; border: 1px solid currentColor; padding: 7px; }
input[type=radio] { min-height: auto; }
button { cursor: pointer; margin: 4px 5px 4px 0; }
button:disabled { opacity: .45; }
a { color: inherit; }
[role=alert] { color: #ffb978; }
</style>
