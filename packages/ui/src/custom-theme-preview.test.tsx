import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { neonThemeExample, type CustomTheme } from '@ari/contracts/themes'
import { ThemeProvider, useTheme, applyCachedTheme, type ThemePersistence } from './theme-provider'
import { paintCustomTheme } from './custom-themes'

function Probe() {
  const { mode, theme, customThemes, previewTheme, adoptLibrary, setMode } = useTheme()
  return (
    <>
      <output data-testid="state">{`${mode}|${theme.label}|${customThemes.length}`}</output>
      <button onClick={() => previewTheme(neonThemeExample.id)}>Preview neon</button>
      <button onClick={() => setMode('porcelain')}>Pick porcelain</button>
      <button onClick={() => setMode('verdant')}>Pick verdant</button>
      {/* What Settings → Remove and `ari theme remove` deliver for the active theme. */}
      <button onClick={() => adoptLibrary({ themes: [], reset: true })}>Remove neon</button>
      <button
        onClick={() =>
          adoptLibrary({
            themes: [{ ...neonThemeExample, name: 'Revision two' }],
            previewId: neonThemeExample.id,
          })
        }
      >
        Revise
      </button>
    </>
  )
}
/**
 * The recovery notice sits in a shadow root, out of reach of `screen` and of theme CSS.
 * jsdom does not open popovers, so role queries must pass `hidden: true`.
 */
function recovery() {
  const notice = document
    .querySelector('[data-ari-shield]')
    ?.shadowRoot?.querySelector<HTMLElement>('[data-ari-theme-recovery]')
  return notice ? within(notice) : null
}
function recoverySheet(): string {
  return document.querySelector('[data-ari-shield]')!.shadowRoot!.querySelector('style')!
    .textContent
}
/** Lets pending save promises settle and their state updates land. */
async function settle() {
  await act(async () => {})
}
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem(
    'ari.theme',
    JSON.stringify({ mode: 'obsidian', wallpaper: 'none', customThemes: [neonThemeExample] }),
  )
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }))
})
afterEach(() => {
  cleanup()
  paintCustomTheme(undefined)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it('never persists a preview and reverts automatically after 30 seconds', async () => {
  const persistence: ThemePersistence = {
    load: vi.fn(async () => ({ mode: 'obsidian', customThemes: [neonThemeExample] })),
    save: vi.fn(async () => {}),
  }
  render(
    <ThemeProvider persistence={persistence}>
      <Probe />
    </ThemeProvider>,
  )
  await waitFor(() => expect(persistence.save).toHaveBeenCalled())
  vi.useFakeTimers()
  fireEvent.click(screen.getByText('Preview neon'))
  expect(recovery()!.getByText('Keep theme')).toBeInTheDocument()
  expect(screen.getByTestId('state')).toHaveTextContent('obsidian|Neon circuit|1')
  await act(() => vi.advanceTimersByTime(30_000))
  expect(recovery()).toBeNull()
  expect(screen.getByTestId('state')).toHaveTextContent('obsidian|Obsidian|1')
  expect(vi.mocked(persistence.save).mock.calls.every(([prefs]) => prefs.mode === 'obsidian')).toBe(
    true,
  )
})
it('retains the confirmed revision when a replacement preview is cancelled', () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  )
  fireEvent.click(screen.getByText('Preview neon'))
  fireEvent.click(recovery()!.getByText('Keep theme'))
  expect(screen.getByTestId('state')).toHaveTextContent('custom:neon|Neon circuit')
  fireEvent.click(screen.getByText('Revise'))
  expect(screen.getByTestId('state')).toHaveTextContent('custom:neon|Revision two')
  fireEvent.click(recovery()!.getByText('Revert'))
  expect(screen.getByTestId('state')).toHaveTextContent('custom:neon|Neon circuit')
  const prefs = JSON.parse(localStorage.getItem('ari.theme')!) as {
    activeCustomTheme: CustomTheme
    customThemes: CustomTheme[]
  }
  expect(prefs.activeCustomTheme.name).toBe('Neon circuit')
  expect(prefs.customThemes[0]?.name).toBe('Revision two')
  applyCachedTheme()
  expect(document.documentElement.dataset['ariCustomTheme']).toBe('custom:neon')
})
it('has a keyboard escape to the default even from a confirmed custom theme', () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  )
  fireEvent.click(screen.getByText('Preview neon'))
  fireEvent.click(recovery()!.getByText('Keep theme'))
  expect(recovery()).toBeNull()
  fireEvent.keyDown(window, { code: 'KeyT', ctrlKey: true, altKey: true, shiftKey: true })
  expect(screen.getByTestId('state')).toHaveTextContent('obsidian|Obsidian')
  expect(document.documentElement.dataset['ariCustomTheme']).toBeUndefined()
})
it('reports a failed preference save without removing the recovery path', async () => {
  const persistence: ThemePersistence = {
    load: async () => ({ mode: 'obsidian', customThemes: [neonThemeExample] }),
    save: vi.fn(async () => {
      throw new Error('Disk full')
    }),
  }
  render(
    <ThemeProvider persistence={persistence}>
      <Probe />
    </ThemeProvider>,
  )
  await waitFor(() => expect(recovery()?.getByText(/Could not save the theme choice/)).toBeTruthy())
  expect(recovery()!.getByText('Reset theme')).toBeInTheDocument()
  expect(recovery()!.getByRole('alert', { hidden: true })).toHaveTextContent(
    /Could not save the theme choice/,
  )
})

// The notice once stayed up for good when saving kept failing (a settings file this
// build cannot read rejects every write): only a later successful save closed it, and
// Reset theme just queued another save that failed the same way.
it('never leaves the notice stuck when the active theme is removed and saves keep failing', async () => {
  let failing = true
  const persistence: ThemePersistence = {
    load: async () => ({
      mode: neonThemeExample.id,
      customThemes: [neonThemeExample],
      activeCustomTheme: neonThemeExample,
    }),
    save: vi.fn(async () => {
      if (failing) throw new Error('settings invalid; preserving file')
    }),
  }
  render(
    <ThemeProvider persistence={persistence}>
      <Probe />
    </ThemeProvider>,
  )
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('custom:neon|Neon'))
  await waitFor(() => expect(recovery()?.getByText(/Could not save/)).toBeTruthy())

  fireEvent.click(screen.getByText('Remove neon'))
  await settle()
  expect(screen.getByTestId('state')).toHaveTextContent('obsidian|Obsidian|0')
  expect(recovery()!.getByText(/Could not save/)).toBeInTheDocument()

  const saves = vi.mocked(persistence.save).mock.calls.length
  fireEvent.click(recovery()!.getByText('Reset theme'))
  expect(recovery()).toBeNull()
  await settle()
  // Reset's own save failed too; the notice stays closed rather than bouncing back.
  expect(vi.mocked(persistence.save).mock.calls.length).toBeGreaterThan(saves)
  expect(recovery()).toBeNull()
  fireEvent.click(screen.getByText('Pick porcelain'))
  await settle()
  expect(recovery()).toBeNull()

  // Once saving works again, a later failure is news and is reported afresh.
  failing = false
  fireEvent.click(screen.getByText('Pick verdant'))
  await settle()
  expect(recovery()).toBeNull()
  failing = true
  fireEvent.click(screen.getByText('Pick porcelain'))
  await waitFor(() => expect(recovery()?.getByText(/Could not save/)).toBeTruthy())
})

it('closes a failed-save notice from its dismiss button or Escape', async () => {
  const persistence: ThemePersistence = {
    load: async () => ({ mode: 'obsidian', customThemes: [neonThemeExample] }),
    save: vi.fn(async () => {
      throw new Error('Disk full')
    }),
  }
  render(
    <ThemeProvider persistence={persistence}>
      <Probe />
    </ThemeProvider>,
  )
  await waitFor(() => expect(recovery()?.getByText(/Could not save/)).toBeTruthy())
  fireEvent.click(recovery()!.getByRole('button', { name: 'Dismiss', hidden: true }))
  expect(recovery()).toBeNull()
  // The theme choice itself is untouched by dismissing.
  expect(screen.getByTestId('state')).toHaveTextContent('obsidian|Obsidian|1')

  fireEvent.click(screen.getByText('Preview neon'))
  fireEvent.keyDown(recovery()!.getByText('Keep theme'), { key: 'Escape' })
  expect(recovery()).toBeNull()
  expect(screen.getByTestId('state')).toHaveTextContent('obsidian|Obsidian|1')
})

it('closes a preview from its close button by reverting it', () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  )
  fireEvent.click(screen.getByText('Preview neon'))
  expect(screen.getByTestId('state')).toHaveTextContent('obsidian|Neon circuit')
  fireEvent.click(
    recovery()!.getByRole('button', { name: 'Close and revert preview', hidden: true }),
  )
  expect(recovery()).toBeNull()
  expect(screen.getByTestId('state')).toHaveTextContent('obsidian|Obsidian')
})

it('counts a preview down from 30 seconds, restarting for each new preview', async () => {
  vi.useFakeTimers()
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  )
  fireEvent.click(screen.getByText('Preview neon'))
  expect(recovery()!.getByRole('timer', { hidden: true })).toHaveTextContent('30s')
  await act(() => vi.advanceTimersByTime(12_000))
  expect(recovery()!.getByRole('timer', { hidden: true })).toHaveTextContent('18s')
  // A new revision starts a fresh clock, not the old one's remaining time.
  fireEvent.click(screen.getByText('Revise'))
  expect(recovery()!.getByText('Previewing Revision two')).toBeInTheDocument()
  expect(recovery()!.getByRole('timer', { hidden: true })).toHaveTextContent('30s')
})

it('matches the painted palette, light or dark, without reading theme variables', async () => {
  localStorage.setItem('ari.theme', JSON.stringify({ mode: 'porcelain', wallpaper: 'none' }))
  const persistence: ThemePersistence = {
    load: async () => ({ mode: 'porcelain' }),
    save: async () => {
      throw new Error('Disk full')
    },
  }
  const { unmount } = render(
    <ThemeProvider persistence={persistence}>
      <Probe />
    </ThemeProvider>,
  )
  await waitFor(() => expect(recovery()).not.toBeNull())
  const light = recoverySheet()
  expect(light).toContain('color:oklch(0.21 0.006 90)')
  expect(light).toContain('background:oklch(0.992 0.002 90)')
  expect(light).toContain('rgb(15 23 42/.24)')
  expect(light).not.toMatch(/var\(/)
  unmount()

  localStorage.setItem(
    'ari.theme',
    JSON.stringify({ mode: 'obsidian', wallpaper: 'none', customThemes: [neonThemeExample] }),
  )
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  )
  fireEvent.click(screen.getByText('Preview neon'))
  const previewed = recoverySheet()
  expect(previewed).toContain(`background:${neonThemeExample.colors.accent}`)
  expect(previewed).toContain(`color:${neonThemeExample.colors['fg-on-accent']}`)
  expect(previewed).toContain('rgb(0 0 0/.6)')
  // Only roles a custom theme must keep legible are read; a surface or border role
  // set to the text color could otherwise hide the notice's text.
  expect(previewed).not.toContain(neonThemeExample.colors['surface-1']!)
  expect(previewed).not.toContain(neonThemeExample.colors['border-strong']!)
  expect(previewed).not.toMatch(/var\(|font-family|manrope/i)
})

// Review of #543: a previewed theme made the bar invisible and stretched "Keep theme"
// over the window, so the next click anywhere kept the theme.
it('keeps the recovery bar out of reach of theme CSS', () => {
  const attack =
    '[data-ari-theme-recovery]{opacity:0!important} [data-ari-theme-recovery] button:first-of-type{position:fixed!important;inset:0!important}' +
    ' button{order:9!important;font-size:0!important} button::after{content:"Revert"!important}'
  const style = document.createElement('style')
  style.textContent = attack
  document.head.append(style)
  try {
    localStorage.setItem(
      'ari.theme',
      JSON.stringify({
        mode: 'obsidian',
        wallpaper: 'none',
        customThemes: [{ ...neonThemeExample, css: attack }],
      }),
    )
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    )
    fireEvent.click(screen.getByText('Preview neon'))
    // jsdom applies document sheets inside shadow trees, so computed styles prove
    // nothing here; Chromium does not. What is checked is that no theme selector can
    // reach the bar, nothing inherits through its host, and its labels stand.
    expect(document.querySelectorAll('[data-ari-theme-recovery], button:first-of-type')).toSatisfy(
      (found: NodeListOf<Element>) =>
        Array.from(found).every(
          (element) => element.tagName !== 'BUTTON' || !element.closest('aside'),
        ),
    )
    expect(document.querySelector('[data-ari-theme-recovery]')).toBeNull()
    const host = document.querySelector<HTMLElement>('[data-ari-shield]')!
    expect(host.getAttribute('style')).toContain('all:initial !important')
    expect(host.getAttribute('style')).toContain('direction:ltr !important')
    const sheet = host.shadowRoot!.querySelector('style')!.textContent
    expect(sheet).toContain(':host::after{content:none !important')
    expect(sheet).not.toMatch(/var\(/)
    const bar = host.shadowRoot!.querySelector('[data-ari-theme-recovery]')!
    expect(bar.getAttribute('popover')).toBe('manual')
    expect(
      Array.from(
        bar.querySelectorAll('button'),
        (button) => button.textContent || button.getAttribute('aria-label'),
      ),
    ).toEqual(['Close and revert preview', 'Keep theme', 'Revert', 'Reset theme'])
  } finally {
    style.remove()
  }
})
