<template>
  <label>回应模式
    <select v-model="settings.mode">
      <option value="adaptive">自适应 · 点名与答疑优先</option><option value="chat">真人闲聊 · 思考和打字等待</option>
      <option value="fast">快速助手</option><option value="deep">深度思考 · 详细作答</option>
    </select>
  </label>
  <label>模型选择
    <select v-model="settings.strategy">
      <option value="balanced">按任务选择</option><option value="cost">费用优先</option>
      <option value="quality">进阶优先</option><option value="speed">响应速度优先</option>
    </select>
  </label>
  <details>
    <summary>模型能力、服务商与独立单价</summary>
    <p>切换服务商后，对话、资料和附件可能发给它。请确认授权。协议留空沿用主模型设置，价格留空沿用预算单价。</p>
    <div v-for="(title, key) in {base:'主模型',advanced:'进阶模型',fallback:'备用模型'}" :key="key">
      <label>{{ title }}输入能力
        <select v-model="settings[key+'Media']">
          <option value="auto">接口默认</option><option value="text">仅文本</option><option value="image">文本与图像</option>
          <option value="audio">文本与音频</option><option value="both">全部</option>
        </select>
      </label>
      <template v-if="key!=='base'">
        <label>{{ title }}接口
          <select v-model="settings[key+'Protocol']">
            <option value="">与主模型相同</option><option value="chat">Chat · max_tokens</option>
            <option value="completion">Chat · max_completion_tokens</option><option value="responses">Responses</option>
          </select>
        </label>
        <label>{{ title }}服务商
          <select v-model="settings[key+'Provider']"><option value="">与主模型相同</option>
            <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.name }} · {{ p.id }}</option>
          </select>
        </label>
        <label>{{ title }}输入价 / 百万 tokens<input type="number" min="0" step="any" v-model.number="settings[key+'Input']"></label>
        <label>{{ title }}输出价 / 百万 tokens<input type="number" min="0" step="any" v-model.number="settings[key+'Output']"></label>
      </template>
    </div>
    <label><input type="checkbox" v-model="settings.preflight"> 预估费用超过剩余额度时阻止调用</label>
    <small>按文本字节、附件和最大输出估算。分词、音视频等附加计费可能不同。</small>
  </details>
</template>
<script setup>
const settings = defineModel({type:Object,required:true})
defineProps({providers:{type:Array,required:true}})
</script>
<style scoped>
label {display:block;min-height:44px;line-height:1.65}
summary {cursor:pointer;padding:10px 0}
input:not([type=checkbox]),select {display:block;box-sizing:border-box;width:100%;min-width:0;min-height:44px;padding:7px;font-size:16px;color:inherit;background:#071109;border:1px solid currentColor}
</style>
