// Per runner, in the same currency as the supplied per-million rates.
export function validBudget(b) {
  return b && Object.keys(b).every(k => ['limit', 'input', 'output', 'requests'].includes(k)) &&
    Number.isSafeInteger(b.requests) && b.requests > 0 &&
    [b.limit, b.input, b.output].every(n => Number.isFinite(n) && n >= 0) &&
    b.limit > 0 && (b.input > 0 || b.output > 0)
}

export function estimatedCost(b, session) {
  return (session.promptTokens * b.input + session.completionTokens * b.output) / 1e6
}
