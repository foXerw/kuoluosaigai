<template>
  <div class="audit">
    <button type="button" @click="open">核对未结算请求</button>
    <section v-if="visible">
      <p>共享账本待核对时，所有本机机器人都会暂停模型调用。请先停止各标签页的机器人，等待请求结束，核实服务商账单。单独额度和共享额度可能需要分别核对。</p>
      <form v-if="entries.length" @submit.prevent="preview" @input="reset">
        <label>账本 · UTC 日期 · 本地编号
          <select v-model="id" @change="reset">
            <option v-for="item in entries" :key="item.id" :value="item.id">{{ item.label }}</option>
          </select>
        </label>
        <label>已查证的账单结果
          <select v-model="mode" @change="reset">
            <option value="">请选择</option>
            <option value="charged">已计费</option>
            <option value="unbilled">服务商确认未计费</option>
          </select>
        </label>
        <template v-if="mode === 'charged'">
          <label>账单日期（UTC）<input v-model="date" type="date" required></label>
          <label>输入 token<input v-model="input" type="number" min="0" required></label>
          <label>输出 token<input v-model="output" type="number" min="0" required></label>
          <label>实际费用<input v-model="cost" inputmode="decimal" required></label>
        </template>
        <button :disabled="!mode" type="submit">预览变更</button>
        <div v-if="plan">
          <p>{{ plan.summary }}</p>
          <button type="button" :disabled="busy" @click="confirm">确认账单无误，备份并结算</button>
        </div>
      </form>
      <p v-else-if="!error">暂无待结算请求。缺失 token 用量的周期标记不会被清除。</p>
      <button type="button" @click="visible = false">关闭核账</button>
    </section>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="success" role="status">已备份并结算。请核对剩余额度后启动机器人。</p>
  </div>
</template>

<script setup>
import { ref, shallowRef } from 'vue'
const props = defineProps({ store: { type: Object, required: true } })
const entries = ref([])
const visible = ref(false)
const mode = ref(''), id = ref(''), date = ref(''), input = ref(''), output = ref(''), cost = ref('')
const busy = ref(false), success = ref(false), error = ref('')
const plan = shallowRef()
function reset() {
  error.value = ''
  success.value = false
  plan.value = null
}
function open() {
  reset()
  visible.value = true
  entries.value = []
  mode.value = date.value = input.value = output.value = cost.value = ''
  try {
    for (const bot of [{ id: '_shared', name: '共享' }, ...props.store.bots]) {
      const pending = props.store.audit.pending(bot.id)
      if (pending) entries.value.push({ id: bot.id, label: bot.name + ' · ' + bot.id + ' · ' + pending })
    }
    id.value = entries.value[0]?.id
  } catch { error.value = '读取失败，请检查账本与浏览器存储' }
}
function preview() {
  reset()
  try {
    const args = mode.value === 'charged' ? [mode.value, date.value, String(input.value), String(output.value), cost.value] : [mode.value]
    plan.value = props.store.audit.preview(id.value, args)
  } catch (e) { error.value = e.message }
}
async function confirm() {
  busy.value = true
  try {
    await plan.value.confirm()
    open()
    success.value = true
  } catch (e) { reset(); error.value = e.message }
  finally { busy.value = false }
}
</script>

<style scoped>
.audit { margin-top: 8px; }
label { display: grid; gap: 5px; margin: 10px 0; }
input, select, button { background: #071109; padding: 7px; font: inherit; color: inherit; border: 1px solid currentColor; min-height: 44px; box-sizing: border-box; min-width: 0; max-width: 100%; }
button { cursor: pointer; }
button:disabled { opacity: .45; }
</style>
