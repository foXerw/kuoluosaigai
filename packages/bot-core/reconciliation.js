import { planUsageCorrection } from './usageCorrection.js'

// The confirmation closes over an exact ledger snapshot and a specific UTC
// day. Never send the reservation, backup or billing inputs over the relay.
export function reconciliation({ storage, now, idle, refresh }) {
  const day = () => new Date(now()).toISOString().slice(0, 10)
  function preview(id, args) {
    if (!idle(id)) throw Error('请先停止本浏览器各页面的机器人并等待在途请求结束')
    const date = day()
    const original = storage.readSpending(id)
    const raw = JSON.stringify(original)
    const { before, after } = planUsageCorrection(original, date, args)
    if (!after) throw Error('请选择核账结果')
    return {
      summary: '今日 ' + before.today + ' → ' + after.today + '，本月 ' + before.month + ' → ' + after.month,
      confirm: () => storage.withAuditLock(() => {
        if (!idle(id) || day() !== date || raw !== JSON.stringify(storage.readSpending(id))) {
          throw Error('账本或运行状态已变化，请重新预览')
        }
        storage.backupSpending(id, original)
        storage.writeSpending(id, after)
        if (JSON.stringify(storage.readSpending(id)) !== JSON.stringify(after)) throw Error('账本复核失败，请检查备份')
        refresh(id)
      }),
    }
  }
  return { preview, pending(id) {
    const entry = storage.readSpending(id)
    return entry?.pending ? entry.day + ' · ' + entry.pending.slice(0, 8) : ''
  } }
}
