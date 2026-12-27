// Shared by the browser export preflight and the daemon's config loader.
export function botFieldErrors(bot) {
  const errors = {}
  if (typeof bot.name !== 'string' || !bot.name.trim()) errors.name = '必须是非空字符串'
  if (typeof bot.persona !== 'string' || !bot.persona.trim()) errors.persona = '必须是非空字符串'
  if (typeof bot.room !== 'string' || !/^[a-z0-9]{5,8}$/.test(bot.room)) {
    errors.room = '必须匹配 /^[a-z0-9]{5,8}$/（房间存在性由入房时检查）'
  }
  const { chattiness, temperature, hourlyBudget } = bot
  if (chattiness !== undefined && (!Number.isFinite(chattiness) || chattiness < 0 || chattiness > 100)) {
    errors.chattiness = '必须是 0~100 的数字'
  }
  if (temperature !== undefined && (!Number.isFinite(temperature) || temperature < 0)) {
    errors.temperature = '必须是 ≥0 的有限数字'
  }
  if (hourlyBudget !== undefined && (!Number.isFinite(hourlyBudget) || hourlyBudget < 0)) {
    errors.hourlyBudget = '必须是 ≥0 的有限数字'
  }
  return errors
}
