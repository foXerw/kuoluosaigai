<template>
  <section class="studio" v-if="snapshot.room">
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <details v-if="answer">
      <summary>评价最近一次已送达的回复</summary>
      <label>选择已送达的消息
        <select v-model.number="selected"><option v-for="a in snapshot.answers" :key="a.id" :value="a.id">#{{ a.id }} {{ a.question?.slice(0,24) }}</option></select>
      </label>
      <pre>{{ answer.text }}</pre>
      <button type="button" @click="copyAnswer">复制完整回复</button>
      <p v-if="answer.calls">原问题累计 {{ answer.calls }} 次模型请求 · {{ answer.cost==null ? '费用未知' : '已知用量估算 '+answer.cost }} · 本回答已完整回显</p>
      <p>房间反馈 · 有用 {{ answer.positive }} · 需改进 {{ answer.negative }}</p>
      <p v-for="fact in answer.matches" :key="fact">{{ answer.references.includes(fact) ? '已发送资料' : '仅匹配，超出上下文未发' }} · {{ fact }}</p>
      <p v-if="answer.evidence?.missing">引用编号没有对应资料，请核对。</p>
      <p v-if="answer.evidence?.unsupported.length">材料中未找到这些数值，请核对 · {{ answer.evidence.unsupported.join('、') }}</p>
      <small v-if="answer.evidence">仅检查数字和资料序号，请另行核对结论。</small>
      <a v-if="answer.source" :href="answer.source" target="_blank" rel="noreferrer">本轮引用 ↗</a>
      <button v-if="canSpeak" type="button" @click="speak">朗读回复</button>
      <button v-if="canSpeak" type="button" @click="interrupt">停止朗读</button>
      <p v-if="answer.requiresFile">本轮使用了文件或工具。重答请在下方重新选择，可引用本次回答追问。</p>
      <p v-if="answer.rating">已标记{{ answer.rating === 'good' ? '有用' : '需改进' }}。反馈仅在本次运行中使用。</p>
      <label>纠正内容或表达建议<input maxlength="240" v-model="advice"></label>
      <div class="row">
        <button type="button" @click="rate('good')">有用</button>
        <button type="button" @click="rate('bad')">需改进</button>
        <button type="button" @click="rate('')">撤销评价</button>
        <button type="button" :disabled="busy || answer.requiresFile" @click="rate('bad', true)">重新生成并发到房间</button>
      </div>
      <p>重新生成会再次调用模型，原消息保留。建议将作为本轮参考发给服务商。</p>
    </details>
    <details>
      <summary>本房记忆 · {{ snapshot.notes.length }} 条摘录 · {{ snapshot.pins.length }} 条手动保存</summary>
      <p>短期摘录可修改或忘记。聊天记录仍在房间中。清空缓冲会清除短期摘录和反馈。</p>
      <p>行程需主动保存才跨重启保留。新更正需要再次确认保存。保存内容会作为本房上下文发给模型。</p>
      <label>行程有效期<select v-model.number="days"><option :value="1">1 天</option><option :value="7">7 天</option><option :value="30">30 天</option></select></label>
      <div v-for="row in snapshot.events" :key="row.source" class="item">
        <p>已存行程 · {{ row.nick }} · {{ row.text }}</p>
        <small>来源 {{ row.sources.join(' → ') }} · 到期 {{ new Date(row.expires).toLocaleString() }}</small>
        <button type="button" @click="act(()=>tools.forgetEvent(snapshot.room,row.source))">删除已存行程</button>
      </div>
      <div v-for="note in snapshot.notes" :key="note.key" class="item">
        <p>{{ note.nick }} · {{ note.text }}</p>
        <small>{{ note.type }} {{ note.date }} {{ note.ambiguous ? '待确认' : '' }} {{ note.source ? '来源 '+note.source : '' }} {{ note.replaces ? '替换 '+note.replaces : '' }}</small>
        <button v-if="note.type==='行程' && note.source && !note.ambiguous && !note.cancelled" type="button"
          @click="act(()=>tools.remember(snapshot.room,note.key,days),'已保存行程')">保存或更新行程</button>
        <button type="button" @click="edit(note)">编辑</button>
        <button type="button" @click="act(() => tools.revise(snapshot.room, note.key, ''))">忘记</button>
      </div>
      <p>仅在你手动保存时写入此浏览器。开启房间记忆后，资料会随本房对话发送给机器人配置的模型。请勿保存他人的个人信息。每房最多 12 条。</p>
      <button v-if="snapshot.pins.length" type="button" @click="clearPins">清空手动保存的本房资料</button>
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
      <p>仅向所选网站发送检索词，摘要可能过时。请查阅原文后选择一条作为参考。</p>
      <form @submit.prevent="search">
        <label>公开来源<select v-model="site"><option value="zh.wikipedia">中文维基百科</option><option value="en.wikipedia">英文维基百科</option><option value="zh.wikibooks">中文维基教科书</option></select></label>
        <label>检索词<input v-model="keywords" maxlength="90" required></label>
        <button type="submit" :disabled="loading">联网检索</button>
      </form>
      <p v-if="noResults">没有找到资料，请更换关键词。</p>
      <div v-for="row in results" :key="row.url" class="item">
        <label><input type="radio" v-model="source" :value="row">{{ row.text }}</label>
        <a :href="row.url" target="_blank" rel="noreferrer">查看原文 ↗</a>
      </div>
      <button v-if="source" type="button" @click="source = null">取消引用</button>
      <OperatorTools v-model="tool" ref="operator" :tools="tools" :question="question" />
      <form @submit.prevent="ask">
        <label>给机器人的问题<textarea v-model="question" rows="2" required maxlength="280"></textarea></label>
        <label v-if="answer"><input type="checkbox" v-model="follow"> 引用上面选中的 #{{ answer.id }} 公开回答追问</label>
        <p v-if="recognizer || canSpeak">听写和朗读由浏览器提供，可能将音频或文字发送给系统语音服务。听写仅填入草稿，请确认后再发布。</p>
        <button type="button" v-if="recognizer" @click="dictate">{{ listening ? '结束听写' : '语音输入' }}</button>
        <p v-if="partial">{{ partial }}</p>
        <label>最多四张图片、一段音频或一份文档，总计 3 MiB
          <input type="file" ref="file" multiple @change="preview" accept=".pdf,.txt,.md,.markdown,.csv,.tsv,image/png,image/jpeg,image/webp,audio/wav,audio/mpeg,audio/x-wav">
        </label>
        <div v-for="row in files" :key="row.url || row.name">
          <span>{{ row.name }}</span><img v-if="row.url" :src="row.url" alt="所选图片预览">
        </div>
        <template v-if="files.length">
          <label><input type="checkbox" v-model="retain"> 临时保留本次文件，允许继续提问（最多 10 分钟，关闭控制台即清理）</label>
          <button type="button" @click="dropFiles">移除文件</button>
        </template>
        <p>支持 TXT、Markdown、文字型 PDF、CSV、TSV。文档提取文字后发送，最多 12000 字。图片和音频理解需要相应模型。音频请用 Chat 模式。问题、选中资料和附件会直接发给服务商，可能计费。只把回答和选中来源链接发到当前房间。请确认有权使用附件并公开回答。</p>
        <div class="outbound">
          <strong>发送前核对</strong>
          <p v-if="plan.error" role="alert">{{ plan.error }}</p>
          <p v-for="(route,i) in plan.routes" :key="i">{{ i ? '可能切换至' : '预计使用' }} {{ route.host }} · {{ route.model }}</p>
          <p>发往模型 · 问题{{ source ? '、所选网站摘要' : '' }}{{ tool ? '、勾选的工具结果' : '' }}{{ follow ? '、上轮公开回复' : '' }}
            {{ files.length ? '、'+files.map(f=>f.name).join('、') : '' }}。不附带本房聊天记录。</p>
          <details v-if="plan.matches?.length"><summary>候选本地资料 {{ plan.matches.length }} 条</summary><p v-for="item in plan.matches" :key="item">{{ item }}</p></details>
          <p>公开范围 · {{ snapshot.room }} 全体成员可见回答和引用链接。回答可能复述文件内容。</p>
        </div>
        <button type="submit" :disabled="busy || uploading || listening || plan.error || !question.trim()">调用模型并发布到 {{ snapshot.room }}</button>
      </form>
    </details>
  </section>
</template>

<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { mediaLimit } from 'kuoluosaigai-bot-core'
import { readDocument } from '../bots/documents.js'
import OperatorTools from './OperatorTools.vue'
import { research } from '../bots/research.js'
const props = defineProps({ tools: { type: Object, required: true }, rev: Number, busy: Boolean })
const snapshot = computed(() => {
  void props.rev
  return props.tools.snapshot()
})
const tool=ref(null), operator=ref(null), days=ref(7), retain=ref(false)
let expires=0, timer
async function copyAnswer(){
  try { await navigator.clipboard.writeText(answer.value.text); status.value='已复制' }
  catch { error.value='无法写入剪贴板，请手动复制' }
}
function dropFiles(){
  clearTimeout(timer)
  expires=0
  retain.value=false
  if(file.value) file.value.value=''
  release()
}
const selected = ref(null), follow = ref(false), site = ref('zh.wikipedia')
const answer = computed(()=>snapshot.value.answers.find(a=>a.id===selected.value) || snapshot.value.answer)
const files = ref([]), listening = ref(false), partial = ref('')
const recognizer = window.SpeechRecognition || window.webkitSpeechRecognition
const canSpeak = !!window.speechSynthesis
let recognition, speech
function interrupt() {
  if (speech) window.speechSynthesis.cancel()
  speech = null
}
function speak() {
  interrupt()
  speech = new SpeechSynthesisUtterance(answer.value.text)
  speech.lang = 'zh-CN'
  window.speechSynthesis.speak(speech)
}
function dictate() {
  if (listening.value) return recognition.stop()
  interrupt()
  const r = recognition = new recognizer()
  r.lang = 'zh-CN'
  r.continuous = true
  r.interimResults = true
  r.onresult = event => {
    partial.value = ''
    for (let i=event.resultIndex;i<event.results.length;i++) {
      const row = event.results[i]
      if (row.isFinal) question.value = (question.value + row[0].transcript).slice(0,280)
      else partial.value += row[0].transcript
    }
  }
  r.onend = () => { listening.value = false; partial.value = '' }
  r.onerror = () => { error.value = '听写不可用，请检查语音权限或手动输入' }
  try { r.start(); listening.value = true } catch { r.onerror() }
}
function clearPins() {
  if (window.confirm('确认删除此机器人手动保存的全部本房资料？')) act(()=>props.tools.clearPins(snapshot.value.room))
}
function release() {
  files.value.forEach(f=>{ if (f.url) URL.revokeObjectURL(f.url) })
  files.value = []
}
function preview() {
  clearTimeout(timer)
  expires=0
  retain.value=false
  release()
  const chosen = [...file.value.files]
  if (chosen.length>4 || chosen.reduce((n,f)=>n+f.size,0)>mediaLimit ||
      (chosen.length>1 && chosen.some(f=>!f.type.startsWith('image/')))) {
    file.value.value = ''
    error.value = '最多四张图片，其他格式限单份，总计 3 MiB'
    return
  }
  files.value = chosen.map(f=>({name:f.name,type:f.type,url:/^image\/(png|jpeg|webp)$/.test(f.type) ? URL.createObjectURL(f) : null}))
}
const error = ref(''), status = ref(''), advice = ref(''), memory = ref(''), editing = ref(null)
const keywords = ref(''), loading = ref(false), noResults = ref(false), source = ref(null), results = ref([])
const question = ref(''), file = ref(null), uploading = ref(false)
const plan=computed(()=>{
  void props.rev
  const documentText=files.value.some(f=>/\.(md|markdown|pdf|txt|csv|tsv)$/i.test(f.name))
  try {
    const job={question:question.value,source:source.value,documentText,
      media:files.value.length&&!documentText ? files.value : null}
    return {routes:props.tools.destinations(job),matches:tool.value?.rows || props.tools.candidates(question.value).lexical}
  } catch(e) { return {error:e.message} }
})
let controller
let disposed = false
onBeforeUnmount(() => { disposed = true; controller?.abort(); dropFiles(); recognition?.abort(); interrupt() })
watch(() => snapshot.value.answer?.id, id => { selected.value = id }, {immediate:true})
watch(() => answer.value?.id, () => { advice.value = ''; follow.value = false; interrupt() })
watch([keywords,site], () => { controller?.abort(); results.value = []; source.value = null; noResults.value = false })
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
  act(() => props.tools.feedback(s.room, answer.value.id, rating, advice.value, retry), retry ? '已提交重新生成' : '已记录反馈')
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
    const rows = await research(keywords.value, signal, fetch, site.value)
    if (!signal.aborted) { results.value = rows; noResults.value = !rows.length }
  } catch { if (!controller.signal.aborted) error.value = '检索失败，请稍后重试' }
  finally { loading.value = false }
}
async function ask() {
  const room = snapshot.value.room
  if(expires && Date.now()>=expires) { dropFiles(); error.value='临时文件已过期'; return }
  const payload = { question: question.value, source: source.value, tool:tool.value }
  const chosen = [...file.value.files]
  if (follow.value && answer.value) payload.followId = answer.value.id
  uploading.value = true
  try {
    if (chosen.length === 1 && /\.(md|markdown|pdf|txt|csv|tsv)$/i.test(chosen[0].name)) {
      payload.documentText = await readDocument(chosen[0])
    } else if (chosen.length) {
      payload.media = await Promise.all(chosen.map(async attachment => {
      if (attachment.size > mediaLimit || !attachment.size) throw Error('附件为空或超过 3 MiB')
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = reject
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.readAsDataURL(attachment)
      })
      return { type: attachment.type, data }
      }))
    }
    if (disposed || room!==snapshot.value.room || chosen.length!==file.value.files.length ||
        chosen.some((item,i)=>item!==file.value.files[i]) || payload.source!==source.value ||
        payload.question!==question.value || payload.tool!==tool.value ||
        payload.followId!==(follow.value ? answer.value?.id : undefined)) return
    if (act(() => props.tools.ask(room, payload), '已提交，发送前可以取消生成')) {
      if(!retain.value) dropFiles()
      else if(!expires){
        expires=Date.now()+600000
        timer=setTimeout(dropFiles,600000)
      }
      operator.value?.reset()
      follow.value = false
      question.value = ''
      keywords.value = ''
      source.value = null
    }
  } catch (e) { error.value = e?.message || '读取附件失败' }
  finally { uploading.value = false }
}
</script>

<style scoped>
pre {white-space:pre-wrap;font:inherit;user-select:text}
.outbound {padding:10px;margin:8px 0;border:1px solid #38735c;color:#b9ead1}
.studio { overflow-wrap: anywhere; line-height: 1.6; }
details { margin-top: 7px; border-top: 1px solid #345548; }
summary { cursor: pointer; padding: 11px 0; }
.item { border-left: 2px solid currentColor; padding: 3px 9px; margin: 10px 0; }
.row { display: flex; flex-wrap: wrap; gap: 6px; }
form { margin: 14px 0; }
p { margin: 6px 0; }
input:not([type=radio]):not([type=checkbox]), textarea { width: 100%; display: block; }
img { display: block; max-width: 100%; max-height: 130px; }
select { display: block; width: 100%; }
select, input, textarea, button { min-height: 44px; max-width: 100%; box-sizing: border-box; font: inherit; color: inherit; background: #071109; border: 1px solid currentColor; padding: 7px; }
input[type=radio] { min-height: auto; }
button { cursor: pointer; margin: 4px 5px 4px 0; }
button:disabled { opacity: .45; }
a { color: inherit; }
[role=alert] { color: #ffb978; }
</style>
