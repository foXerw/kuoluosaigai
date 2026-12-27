<template>
  <section class="draft" @click.stop>
    <button type="button" :aria-expanded="open" @click="toggle">{{ open ? '收起草稿' : '查看草稿' }}</button>
    <div v-if="open && preview" class="draft__body">
      <p>{{ roomId }} · 仅本页可见，刷新即清除</p>
      <p v-if="preview.sending" role="status">有消息等待确认，暂时不能丢弃。</p>
      <div v-for="(text, i) in preview.texts" :key="i">
        <textarea readonly rows="3" :aria-label="roomId + ' 草稿 ' + (i + 1)" :value="text"
          @focus="$event.target.select()" />
        <button type="button" @click="copy(text, i)">{{ feedback[i] || '复制草稿' }}</button>
      </div>
      <template v-if="preview.texts.length && !preview.sending">
        <template v-if="confirming">
          <p role="alert">丢弃 {{ roomId }} 的全部 {{ preview.texts.length }} 份草稿？此操作无法撤销。</p>
          <button type="button" @click="confirming = false">取消</button>
          <button type="button" class="danger" @click="$emit('discard', roomId)">确认丢弃</button>
        </template>
        <button v-else type="button" class="danger" @click="confirming = true">丢弃草稿</button>
      </template>
    </div>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { copyText } from '../clipboard'

const props = defineProps({
  roomId: { type: String, required: true },
  readDraft: { type: Function, required: true },
})
defineEmits(['discard'])
const open = ref(false)
const confirming = ref(false)
const feedback = ref({})
const preview = computed(() => open.value ? props.readDraft(props.roomId) : null)

// A late receipt can remove a recovery entry while the preview is open.
watch(preview, () => {
  confirming.value = false
  feedback.value = {}
})
function toggle() {
  open.value = !open.value
}
async function copy(text, index) {
  const snapshot = preview.value
  const ok = await copyText(text)
  if (preview.value === snapshot) feedback.value[index] = ok ? '已复制' : '请选中文字手动复制'
}
</script>

<style scoped>
.draft { line-height: 1.6; cursor: default; }
.draft__body { padding: 4px 0 8px; font-size: 12px; }
.draft p { margin: 6px 0; overflow-wrap: anywhere; }
.draft textarea {
  display: block; box-sizing: border-box; width: 100%; background: #061006;
  color: inherit; border: 1px solid currentColor; padding: 6px; resize: vertical;
}
.draft button {
  color: inherit; background: transparent; font: inherit; font-size: 12px;
  border: 1px solid currentColor; cursor: pointer; padding: 5px 8px; margin: 4px 6px 4px 0;
}
.draft .danger { color: #ff968c; }
@media (pointer: coarse), (max-width: 720px) {
  .draft button { min-width: 44px; min-height: 44px; margin-right: 10px; }
}
</style>
