/**
 * iOS raises the keyboard only for a field focused during the tap itself, and
 * a screen that is still loading has no field yet. A stand-in takes the focus
 * within the tap; the real field takes it over when it arrives, and the
 * keyboard stays up between them.
 */
export function holdKeyboard(): void {
  if (!/iPhone|iPad|iPod/.test(navigator.userAgent)) return
  const stand = document.createElement('input')
  stand.setAttribute('aria-hidden', 'true')
  stand.tabIndex = -1
  stand.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px'
  document.body.append(stand)
  stand.focus()
  stand.addEventListener('blur', () => stand.remove(), { once: true })
  setTimeout(() => stand.remove(), 3000)
}
