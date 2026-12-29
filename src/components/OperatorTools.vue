<template>
  <details class="tools">
    <summary>授权工具 · 计算 / 天气 / 本机向量检索</summary>
    <p>仅手动运行。结果先在本机预览，勾选后才随下一次问题提交。群聊消息不能启动工具。</p>
    <label>工具<select v-model="kind">
      <option value="calc">本机计算</option><option value="weather">天气 · Open-Meteo</option>
      <option value="vectors">知识库 · 本机 Embedding 混合检索</option>
    </select></label>
    <label v-if="kind==='calc'">算式<input v-model="expression" placeholder="(12 + 8) / 5" maxlength="100"></label>
    <label v-if="kind==='weather'">城市（名称和匹配的坐标会发送给 Open-Meteo）<input v-model="city" maxlength="50"></label>
    <template v-if="kind==='vectors'">
      <label>本机地址<input v-model.trim="origin"></label>
      <label>向量模型<input v-model.trim="model" maxlength="100"></label>
      <p>将下方提问和 {{ candidates.rows.length }} 条知识资料发送至本机 /v1/embeddings。不附带密钥、房间记录或附件。仅连接你信任的本地服务，检查是否会转发。最多 40 条候选。</p>
      <details><summary>查看候选内容</summary><p v-for="text in candidates.rows" :key="text">{{ text }}</p></details>
    </template>
    <button type="button" :disabled="busy" @click="run">允许本次运行</button>
    <button v-if="busy" type="button" @click="reset">取消</button>
    <p role="status">{{ status }}</p>
    <div v-if="result">
      <p class="result">{{ result.text }}</p>
      <label><input type="checkbox" v-model="use"> 本次提问附上工具结果</label>
      <button type="button" @click="reset">清除结果</button>
    </div>
  </details>
</template>
<script setup>
import {ref,computed,watch,onBeforeUnmount} from 'vue'
import {calculate,weather,hybrid} from '../bots/operatorTools.js'
const props=defineProps({tools:Object,question:String})
const attachment=defineModel()
const kind=ref('calc'),city=ref(''),expression=ref(''),use=ref(false)
const origin=ref('http://localhost:11434'),model=ref('nomic-embed-text')
const status=ref(''),result=ref(null),busy=ref(false)
const candidates=computed(()=>props.tools.candidates(props.question))
let controller
function reset() {
  controller?.abort()
  controller=null
  result.value=null
  use.value=false
  status.value=''
  attachment.value=null
  busy.value=false
}
watch([kind,city,expression,model,origin],reset)
watch(()=>props.question,()=>{if(kind.value==='vectors') reset()})
watch(use,v=>{attachment.value=v ? result.value : null})
onBeforeUnmount(reset)
defineExpose({reset})
async function run() {
  reset()
  const current=controller=new AbortController()
  const signal=AbortSignal.any([current.signal,AbortSignal.timeout(15000)])
  busy.value=true
  try {
    let text,rows
    if(kind.value==='calc') text=expression.value+' = '+calculate(expression.value)
    if(kind.value==='weather') text=await weather(city.value,signal)
    if(kind.value==='vectors') {
      rows=await hybrid({origin:origin.value,model:model.value,query:props.question,...candidates.value},signal)
      if(!rows.length) throw Error('没有足够相关的资料')
      text=rows.join('\n')
    }
    if(current===controller) result.value={kind:kind.value,text,rows}
  }catch(e){if(current===controller) status.value=e.message||'工具暂不可用'}
  finally{if(current===controller) busy.value=false}
}
</script>
<style scoped>
.tools{margin-top:.5rem;border-top:1px solid #345548}
summary{cursor:pointer;padding:12px 0}
label{display:block;margin:5px 0}
button,input:not([type=checkbox]),select{font:inherit;color:inherit;background:#091910;border:1px solid #478869;min-height:44px;width:100%;padding:6px;box-sizing:border-box}
.result{white-space:pre-wrap}
</style>
