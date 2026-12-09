import { describe, expect, it, vi } from 'vitest'
import { weatherWidgetExample, widgetUrl, type CustomWidget } from '@ari/contracts/widgets'
import { neonThemeExample } from '@ari/contracts/themes'
import { settingsSchema } from '@ari/contracts/settings'
import type { SettingsStore } from '@ari/engine/settings'
import { WidgetLibrary } from './widget-library'

vi.mock('electron', () => ({ protocol: {} }))
const { widgetResponse } = await import('./widget-protocol')

function library() {
  let widgets: CustomWidget[] | undefined
  const settings = {
    get current() {
      return { appearance: { widgets } }
    },
    update: vi.fn(async (patch: { appearance: { widgets: CustomWidget[] } }) => {
      widgets = patch.appearance.widgets
    }),
  } as unknown as SettingsStore
  const publish = vi.fn()
  return { library: new WidgetLibrary(settings, publish), publish }
}

describe('WidgetLibrary', () => {
  it('installs, replaces in place, turns off and removes', async () => {
    const { library: lib, publish } = library()
    await lib.install(weatherWidgetExample)
    await lib.install({ ...weatherWidgetExample, id: 'widget:clock', network: [] })
    const revised = await lib.install({ ...weatherWidgetExample, name: 'Weather now' })
    expect(revised.widgets.map((widget) => widget.name)).toEqual(['Weather now', 'Weather'])
    expect(publish).toHaveBeenCalledTimes(3)

    await lib.setEnabled('widget:weather', false)
    expect(lib.find('widget:weather')?.enabled).toBe(false)
    expect((await lib.remove('widget:weather')).widgets.map((widget) => widget.id)).toEqual([
      'widget:clock',
    ])
  })

  it('refuses a widget that does not match the schema', () => {
    const { library: lib } = library()
    expect(() => lib.install({ ...weatherWidgetExample, network: ['http://x'] })).toThrow()
    expect(() => lib.validate({ ...weatherWidgetExample, slot: 'chat' })).toThrow()
  })

  it('describes itself to an agent', () => {
    const described = library().library.schema()
    expect(described.slots).toContain('titlebar')
    expect(described.themeVariables).toContain('--ari-accent')
    expect(described.guide).toContain('ari widget install')
  })
})

describe('widget pages', () => {
  const clock = { ...weatherWidgetExample, id: 'widget:clock', name: 'Clock', network: [] }
  const themed = { ...neonThemeExample, widgets: [clock] }
  const appearance = (patch: object = {}) =>
    settingsSchema.parse({
      version: 1,
      appearance: { widgets: [weatherWidgetExample], customThemes: [themed], ...patch },
    }).appearance

  it('serves an enabled widget with its own policy', async () => {
    const response = widgetResponse(widgetUrl(weatherWidgetExample), appearance())
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Security-Policy')).toContain(
      'connect-src https://api.open-meteo.com',
    )
    expect(await response.text()).toContain('api.open-meteo.com/v1/forecast')
  })

  it('serves a widget that belongs to a theme, at the revision on screen', async () => {
    expect(widgetUrl(clock, themed.id)).toMatch(/^ari-widget:\/\/theme\/neon\/clock\?r=/)
    const response = widgetResponse(widgetUrl(clock, themed.id), appearance())
    expect(response.headers.get('Content-Security-Policy')).toContain("connect-src 'none'")
    // The kept theme still shows its own widget after the library entry is revised.
    const kept = { ...themed, widgets: [{ ...clock, html: '<b>kept</b>' }] }
    const page = widgetResponse(
      widgetUrl(kept.widgets[0]!, kept.id),
      appearance({ activeCustomTheme: kept, mode: kept.id, themeId: kept.id }),
    )
    expect(await page.text()).toContain('<b>kept</b>')
  })

  it('serves nothing for unknown, disabled or nested addresses', () => {
    expect(widgetResponse('ari-widget://other/', appearance()).status).toBe(404)
    expect(widgetResponse('ari-widget://weather/extra', appearance()).status).toBe(404)
    expect(widgetResponse('ari-widget://theme/neon/clock/x', appearance()).status).toBe(404)
    expect(widgetResponse('ari-widget://theme/other/clock', appearance()).status).toBe(404)
    expect(
      widgetResponse(
        'ari-widget://weather/',
        appearance({ widgets: [{ ...weatherWidgetExample, enabled: false }] }),
      ).status,
    ).toBe(404)
  })
})
