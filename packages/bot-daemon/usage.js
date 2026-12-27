import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { planUsageCorrection } from 'kuoluosaigai-bot-core'

function describe(record) {
  const warnings = [
    record.pending && '存在未结算请求',
    record.dayUnknown && '今日缺少用量',
    record.monthUnknown && '本月缺少用量',
  ].filter(Boolean)
  return 'UTC ' + record.day + ' · 今日 ' + record.today + ' · 本月 ' + record.month +
    ' · 输入 ' + record.promptTokens + ' · 输出 ' + record.completionTokens +
    ' · ' + (warnings.join('，') || '无未结算或缺失标记')
}

export function usageCommand(rest, d, defaultDir) {
  const args = []
  const flags = new Map()
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i]
    if (!key.startsWith('--')) args.push(key)
    else if (!['--data-dir', '--confirm'].includes(key) || flags.has(key) || !rest[i + 1] ||
             rest[i + 1].startsWith('--')) {
      d.printErr('用法错误，请查看 saigai-bot help')
      return 2
    } else flags.set(key, rest[++i])
  }
  const id = args.shift()
  const dir = flags.get('--data-dir') || defaultDir
  const confirm = flags.get('--confirm')
  if (!id || !(id === '_shared' || /^[a-z0-9-]{1,32}$/.test(id)) || (confirm && !args.length)) {
    d.printErr('需要有效的机器人 ID 和明确的核对操作')
    return 2
  }
  let lock
  try {
    if (confirm) {
      lock = d.acquireLock({ dir })
      if (!lock.ok) {
        d.printErr('数据目录使用中，请先停止常驻端并等待调用结束')
        return 3
      }
    }
    const store = d.createStore({ dir })
    const record = store.readSpending(id)
    if (!record) {
      d.printErr('没有该机器人的用量记录')
      return 1
    }
    const day = new Date((d.now || Date.now)()).toISOString().slice(0, 10)
    const { before, after } = planUsageCorrection(record, day, args)
    d.print(id + ' · 当前 · ' + describe(before))
    if (!after) return 0
    d.print('账单结论 · ' + args.join(' ') + ' · 变更后 · ' + describe(after))
    const file = store.spendingFile(id)
    const revision = createHash('sha256').update(JSON.stringify([file, record, args, day])).digest('hex').slice(0, 20)
    if (!confirm) {
      d.print('仅预览。核对服务商账单并停止 daemon 后，在同一命令后追加 --confirm ' + revision)
      return 0
    }
    if (confirm !== revision) {
      d.printErr('预览已失效，请重新核对记录、账期和金额')
      return 1
    }
    const original = fs.readFileSync(file)
    if (JSON.stringify(JSON.parse(original)) !== JSON.stringify(record)) throw new Error('changed')
    const backup = file + '.' + randomUUID() + '.bak'
    fs.writeFileSync(backup, original, { flag: 'wx', mode: 0o600, flush: true })
    d.print('备份 · ' + backup)
    store.writeSpending(id, after)
    if (JSON.stringify(store.readSpending(id)) !== JSON.stringify(after)) throw new Error('verification')
    d.print('已完成核对并复查写入结果')
    return 0
  } catch {
    d.printErr('核对未完成。请检查记录、未结算状态、账单日期、数量和金额。写入异常时请保持停机并检查备份。')
    return 1
  } finally {
    if (lock?.ok) lock.release()
  }
}
