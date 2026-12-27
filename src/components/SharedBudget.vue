<template>
  <section class="pool" v-if="editable || state">
    <div class="pool__top">
      <strong>共享预算 · UTC</strong>
      <button v-if="editable" type="button" @click="toggle">{{ editing ? '取消' : '设置共享预算' }}</button>
    </div>
    <div v-if="state">
      <span v-if="state.dailyLimit">今日 {{ state.today ?? '—' }} / {{ state.dailyLimit }} </span>
      <span v-if="state.monthlyLimit">本月 {{ state.month ?? '—' }} / {{ state.monthlyLimit }}</span>
      <p v-if="state.code" role="status">{{ notice }}</p>
    </div>
    <p v-else>未启用 · 可合并限制本机所有机器人费用。</p>
    <form v-if="editing" @submit.prevent="save">
      <label><input type="checkbox" v-model="enabled"> 启用本机共享额度</label>
      <template v-if="enabled">
        <label v-for="(name, key) in fields" :key="key">{{ name }}
          <input v-model.number="draft[key]" type="number" min="0" step="any">
        </label>
        <p>日、月上限至少填一项。每百万 token 的单价优先使用机器人自己的设置。请用同一币种，按主备模型较高的单价估算。</p>
        <p>共享额度会让模型请求排队。达到上限后暂停新请求，最后一次调用可能超额。停用不会清除账本。</p>
      </template>
      <button type="submit" :disabled="enabled && !valid">保存共享预算</button>
    </form>
    <BudgetAudit v-if="editable && store.audit" :store="store" />
  </section>
</template>

<script setup>
import BudgetAudit from './BudgetAudit.vue'
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { validSharedBudget, reasonText } from 'kuoluosaigai-bot-core'
const props = defineProps({ store: { type: Object, required: true }, editable: Boolean })
const state = computed(() => props.store.sharedStatus)
const notice = computed(() => {
  const code = state.value?.code
  if (code === 'busy') return '正在结算本次请求'
  if (code === 'storage' && props.editable) return '共享预算不可用，已暂停调用。请检查本地存储和 Web Locks 支持。'
  return reasonText(code)
})
const editing = ref(false)
const enabled = ref(false)
const draft = ref({})
const fields = { dailyLimit: '每日上限', monthlyLimit: '每月上限', input: '默认输入单价', output: '默认输出单价' }
const values = computed(() => Object.fromEntries(Object.entries(draft.value).filter(([, value]) => value !== '')))
const valid = computed(() => validSharedBudget(values.value))
function toggle() {
  enabled.value = !!props.store.sharedBudget
  draft.value = { ...props.store.sharedBudget }
  editing.value = !editing.value
}
function save() {
  if (enabled.value && !valid.value) return
  if (props.store.setSharedBudget(enabled.value ? values.value : null)) editing.value = false
}
let timer
onMounted(() => {
  if (!props.editable) return
  const refresh = () => props.store.refreshSharedBudget?.()
  refresh()
  timer = setInterval(refresh, 15000)
})
onBeforeUnmount(() => clearInterval(timer))
</script>

<style scoped>
.pool { border: 1px solid #344738; padding: 10px; margin: 12px 0; font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; }
.pool__top { display: flex; gap: 6px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
p { margin: 5px 0; }
form { display: grid; gap: 8px; margin-top: 8px; }
input, button { font: inherit; color: inherit; background: #071109; border: 1px solid currentColor; padding: 6px; }
input[type=number] { width: 100%; box-sizing: border-box; display: block; }
button { cursor: pointer; }
button:disabled { opacity: .45; cursor: not-allowed; }
@media (pointer: coarse), (max-width: 720px) {
  input[type=number], button { min-height: 44px; font-size: 16px; }
}
</style>
