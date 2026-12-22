/**
 * Escape closes an open dropdown and nothing else. The list belongs to the
 * browser, which closes it by itself, but the key still reaches the page: a
 * dialog around the dropdown would close along with it.
 */
export function installSelectEscape(): () => void {
  const key = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !CSS.supports('selector(:open)')) return
    if (document.querySelector('select:open')) event.stopImmediatePropagation()
  }
  // The window hears a key first, ahead of every dialog's own listener.
  window.addEventListener('keydown', key, true)
  return () => window.removeEventListener('keydown', key, true)
}
