/* global document, localStorage */
// Paints the launch screen in the theme Ari last wore. It runs before the
// first paint, so it is a plain file: the packaged CSP refuses inline scripts.
// Written by src/features/moment/launch-look.ts.
try {
  const look = JSON.parse(localStorage.getItem('ari.launch') ?? 'null')
  for (const name of ['bg', 'fg', 'accent']) {
    if (typeof look?.[name] === 'string') {
      document.documentElement.style.setProperty(`--ari-launch-${name}`, look[name])
    }
  }
} catch {
  // The stylesheet's own colours stand.
}
