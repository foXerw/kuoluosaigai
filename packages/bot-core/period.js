import { reasonText } from './budget.js'

// One timer per runner. A delayed clock tick and an incoming message go
// through the same wake-up checks, including ownership and key rotation.
export function createPeriodGuard({
  budget, spending, now, sessionGuard, isRunning, canRun, canResume,
  discardQueued, onDiagnostic, onEvent, stop,
}) {
  let resumeAt = null
  let resumeTimer = null

  function checkPeriod(state) {
    if (!state?.reason) {
      if (state?.totals) onDiagnostic?.({ spending: state.totals, reasonCode: null, resumeAt: null })
      return true
    }
    const { code, reason, resetAt, totals } = state
    if (budget.autoResume && (code === 'daily' || code === 'monthly') && resetAt > now() && !sessionGuard()) {
      // Stay in the room and retain the session counters. Never queue a
      // reply while paused. Bound the timer to avoid 32-bit month overflow.
      discardQueued()
      resumeAt = resetAt
      onDiagnostic?.({ reasonCode: code, resumeAt, spending: totals })
      onEvent?.('warn', { reason: reasonText(code), resumeAt })
      clearTimeout(resumeTimer)
      resumeTimer = setTimeout(wake, Math.min(resetAt - now(), 3600000))
    } else {
      if (code === 'storage') onDiagnostic?.({ spendingError: true })
      stop(reason, true, code || 'storage')
    }
    return false
  }

  function wake() {
    if (!isRunning() || !resumeAt) return
    if (now() < resumeAt) {
      resumeTimer = setTimeout(wake, Math.min(resumeAt - now(), 3600000))
      return
    }
    resumeAt = null
    if (!canRun()) return
    if (!canResume()) return stop(reasonText('config'), true, 'config')
    const blocked = sessionGuard()
    if (blocked) return stop(reasonText(blocked), true, blocked)
    checkPeriod(spending.inspect())
  }

  function paused() {
    if (resumeAt && now() >= resumeAt) {
      clearTimeout(resumeTimer)
      wake()
    }
    return !!resumeAt || !isRunning()
  }

  function cancel() {
    clearTimeout(resumeTimer)
    resumeAt = null
  }

  return { checkPeriod, paused, cancel }
}
