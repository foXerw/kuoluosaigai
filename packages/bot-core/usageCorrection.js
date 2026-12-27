import { normalizeUsage } from './spending.js'
import { amount } from './money.js'

function addTokens(current, raw) {
  const next = current + Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(next)) throw new Error('无效的 token 数')
  return next
}

function billUnits(raw) {
  if (!/^\d{1,300}(\.\d{1,18})?$/.test(raw)) throw new Error('账单金额格式错误')
  const [integer, decimal = ''] = raw.split('.')
  const value = BigInt(integer + decimal.padEnd(18, '0'))
  if (!value) throw new Error('零费用请核实是否未计费')
  return value
}

// A correction requires an explicit bill date and amount. Repricing with
// today's model settings would silently corrupt historical charges.
export function planUsageCorrection(record, today, args = []) {
  if (!record?.day) throw new Error('缺少用量记录')
  const original = normalizeUsage(record, record.day)
  if (original.day > today) throw new Error('账期晚于当前时间')
  const before = normalizeUsage(original, today)
  if (!args.length) return { before }
  if (!original.pending) throw new Error('没有未结算请求')
  const after = { ...before }
  if (args[0] === 'charged' && args.length === 5) {
    const [, date, input, output, cost] = args
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date ||
        date < original.day || date > today) throw new Error('账单日期不在可核对范围')
    after.promptTokens = addTokens(original.promptTokens, input)
    after.completionTokens = addTokens(original.completionTokens, output)
    const charge = billUnits(cost)
    for (const key of ['today', 'month']) {
      if (key === 'today' ? date !== today : date.slice(0, 7) !== today.slice(0, 7)) continue
      const total = BigInt(before[key + 'Units']) + charge
      after[key + 'Units'] = String(total)
      after[key] = amount(total)
    }
  } else if (args[0] !== 'unbilled' || args.length !== 1) {
    throw new Error('需明确账单结论')
  }
  // Preserve unrelated missing-usage flags. This settles one reservation only.
  delete after.pending
  return { before, after }
}
