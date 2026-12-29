// Use one decision for tempo, prompt, model and answer formatting.
export function stance(text) {
  if (/失业|失去.{0,8}(?:朋友|亲人)|不(?:太|怎么|是很|觉得|太觉得|再觉得)开心|开心不起来/.test(text)) return '倾听'
  const clean = text.replace(/(?:没有|没|不再|不觉得|并不觉得|没觉得)(?:不开心|压力|难受|难过|伤心|沮丧|失落)/g, '').replace(/(?:并不|不再|没有|不)(?:难过|伤心|沮丧|失落)|压力测试|别哈哈/g, '')
  const cues = [...clean.matchAll(/不开心|不高兴|难过|难受|失落|好累|伤心|烦恼|糟糕|压力|沮丧|太棒|开心|好耶|成功了|哈哈|庆祝/g)]
  if (cues.length) return /^(太棒|开心|好耶|成功了|哈哈|庆祝)$/.test(cues.at(-1)[0]) ? '轻快' : '倾听'
  return /[?？]|怎么|为何|如何|请教|解释|分析|详细|查询/.test(clean) ? '解答' : '闲聊'
}

export function intentFor(job, mode = 'adaptive') {
  const line = (job.frame?.text || job.question || '').replace(/(?:不用|不要|无需|不必)[^，,。！？\n]*/g, '')
  const tone = stance(line)
  const evidence = !!(job.media || job.source || job.documentText)
  const deliverable = /说明|列[出举]|区别|攻略|总结|整理|起草|写一|写.{0,12}(?:信|文|书|条|表|稿|诗|邮件)|制订|制定|设计|生成|改写|举例|分.{0,3}点|步骤|清单|summari[sz]e|draft|write\b|list\b/i.test(line)
  const complex = evidence || deliverable || line.length > 100 ||
    /分析|比较|对比|计算|解释|推导|规划|详细|代码|为什么|方案|写.{0,28}(服务|函数|程序)|单元测试|compare|explain|calculate|analyze|implement|debug/i.test(line)
  const factual = /几点|时间|地点|多少钱|改成|更正|退款|金额|取消|翻译|查询|查一下/.test(line)
  const support = tone === '倾听' && !complex && !factual
  const task = !job.idle && (job.manual || complex || factual || mode === 'deep' ||
    (!support && (mode === 'fast' || (tone === '解答' && !/在吗|在不在|你好|睡了吗/.test(line)))))
  const fast = !job.idle && (mode === 'fast' || mode === 'deep' || (mode !== 'chat' && (task || job.direct)))
  const detail = mode === 'deep' || complex
  const uncertain = !/在吗|在不在|睡了吗|你好|早安|晚安/.test(line) && !task && !support && tone==='闲聊' && (job.direct || line.length>14)
  const instruction = task
    ? (detail ? '按问题要求分点解释，先给结论再说明依据。' : '直接回答问题，保留完整的事实和限定条件。') +
      '保持角色口吻。资料不够时明确说明或向提问者确认。每段不超过 280 字，最多四段。'
    : support ? '先倾听和共情，不调侃，不替对方下结论。' :
      uncertain ? '结合上下文判断对方在请求任务、倾诉还是闲聊。任务按要求完整交付，情绪不明确时保持中性，缺少关键条件先追问。无需接话只输出[沉默]。' : ''
  return { task, detail, fast, support, instruction, type: task ? (detail ? '深入解答' : '快速答疑') : support ? '倾听' : '闲聊' }
}
