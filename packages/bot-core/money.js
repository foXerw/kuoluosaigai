// Fixed-point amounts in 10^-18 currency units. Per-million rates have
// twelve decimal places. Parse decimal digits before doing any arithmetic.
export function units(value, scale = 18) {
  if (!Number.isFinite(value) || value < 0) throw new RangeError('Invalid amount')
  const [digits, exponent] = String(value).split('e')
  const [whole, fraction = ''] = digits.split('.')
  const shift = scale + Number(exponent || 0) - fraction.length
  const n = BigInt(whole + fraction)
  if (shift >= 0) return n * 10n ** BigInt(shift)
  const divisor = 10n ** BigInt(-shift)
  return (n + divisor / 2n) / divisor
}

export function charge(budget, usage) {
  return BigInt(usage.promptTokens) * units(budget.input, 12) +
    BigInt(usage.completionTokens) * units(budget.output, 12)
}

export function amount(n) {
  const value = Number(String(n) + 'e-18')
  if (!Number.isFinite(value)) throw new RangeError('Amount overflow')
  return value
}

export function nearLimit(used, limit) {
  return Number.isFinite(used) && Number.isFinite(limit) && units(used) * 5n >= units(limit) * 4n
}
