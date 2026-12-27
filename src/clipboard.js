// Clipboard access can fail asynchronously even on HTTPS. Only report success
// after the platform or the compatibility path confirms it.
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const previous = document.activeElement
    const input = document.createElement('textarea')
    input.value = text
    input.readOnly = true
    input.style.position = 'fixed'
    input.style.left = '-9999px'
    try {
      document.body.appendChild(input)
      input.select()
      return document.execCommand('copy') === true
    } catch {
      return false
    } finally {
      input.remove()
      previous?.focus?.({ preventScroll: true })
    }
  }
}
