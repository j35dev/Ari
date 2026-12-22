/** The colours the launch screen wears, kept where the page can read them before the app loads. */
const STORAGE_KEY = 'ari.launch'
const SETTLE_MS = 400

function save(): void {
  const style = getComputedStyle(document.documentElement)
  const look = {
    bg: style.getPropertyValue('--ari-bg').trim(),
    fg: style.getPropertyValue('--ari-fg').trim(),
    accent: style.getPropertyValue('--ari-accent').trim(),
  }
  if (look.bg === '' || look.fg === '') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(look))
  } catch {
    // Without storage the next launch wears the default colours.
  }
}

/** Keeps the next launch in the current theme, whatever changes it. */
export function rememberLaunchLook(): () => void {
  let timer = setTimeout(save, SETTLE_MS)
  const observer = new MutationObserver(() => {
    clearTimeout(timer)
    timer = setTimeout(save, SETTLE_MS)
  })
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-ari-theme', 'data-ari-scheme', 'style'],
  })
  return () => {
    clearTimeout(timer)
    observer.disconnect()
  }
}
