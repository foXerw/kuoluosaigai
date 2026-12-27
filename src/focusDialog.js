// Trap Tab only in the topmost dialog. Return focus on dismissal, including
// when the chat contains a drawer with a rules dialog above it.
const stack = []
const focusable = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]'
export const focusDialog = {
  mounted(el) {
    const previous = document.activeElement
    stack.push(el)
    const onKey = e => {
      if (e.key !== 'Tab' || stack.at(-1) !== el) return
      const items = Array.from(el.querySelectorAll(focusable)).filter(item => item.getClientRects().length)
      if (!items.length) return
      const first = items[0]
      const last = items.at(-1)
      if (!el.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault()
        const target = e.shiftKey ? last : first
        target.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    el.querySelector(focusable)?.focus()
    el.releaseFocus = () => {
      document.removeEventListener('keydown', onKey)
      const index = stack.indexOf(el)
      if (index >= 0) stack.splice(index, 1)
      if (previous?.isConnected) previous.focus()
    }
  },
  unmounted(el) { el.releaseFocus?.() },
}
