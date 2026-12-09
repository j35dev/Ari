import { describe, expect, it } from 'vitest'
import { customThemeSchema, neonThemeExample, themeAuthoringPrompt } from './themes'
import {
  customWidgetSchema,
  weatherWidgetExample,
  widgetAuthoringPrompt,
  widgetContentSecurityPolicy,
  widgetDocument,
} from './widgets'

const base = {
  version: 1,
  id: 'widget:clock',
  name: 'Clock',
  slot: 'titlebar',
  html: '<b>12:00</b>',
}

describe('custom widgets', () => {
  it('accepts the documented example', () => {
    expect(customWidgetSchema.parse(weatherWidgetExample)).toEqual(weatherWidgetExample)
  })

  it('refuses hosts that are not bare names', () => {
    for (const host of [
      'https://api.github.com',
      '*.github.com',
      'api.github.com/users',
      'localhost',
    ])
      expect(customWidgetSchema.safeParse({ ...base, network: [host] }).success).toBe(false)
  })

  it('refuses unknown keys and sizes the slot does not take', () => {
    expect(customWidgetSchema.safeParse({ ...base, preload: 'x' }).success).toBe(false)
    expect(customWidgetSchema.safeParse({ ...base, height: 40 }).success).toBe(false)
    expect(customWidgetSchema.safeParse({ ...base, slot: 'sidebar-top', width: 100 }).success).toBe(
      false,
    )
  })

  it('lets a page reach only its own hosts', () => {
    expect(widgetContentSecurityPolicy([])).toContain("connect-src 'none'")
    const policy = widgetContentSecurityPolicy(['api.github.com'])
    expect(policy).toContain('connect-src https://api.github.com;')
    expect(policy).toContain('img-src data: https://api.github.com;')
    expect(policy).toContain("default-src 'none'")
  })

  it('wraps the markup in a page that reports to Ari', () => {
    const page = widgetDocument({ name: 'A <b>', html: '<p id="x">hi</p>' })
    expect(page).toContain('<title>A b</title>')
    expect(page).toContain('<body><p id="x">hi</p></body>')
    expect(page).toContain('ari:ready')
  })

  it('lets a theme carry its own widgets', () => {
    const themed = customThemeSchema.parse({ ...neonThemeExample, widgets: [weatherWidgetExample] })
    expect(themed.widgets?.[0]?.id).toBe('widget:weather')
    const twice = { ...neonThemeExample, widgets: [weatherWidgetExample, weatherWidgetExample] }
    expect(customThemeSchema.safeParse(twice).success).toBe(false)
    const unsafe = { ...neonThemeExample, widgets: [{ ...weatherWidgetExample, network: ['*'] }] }
    expect(customThemeSchema.safeParse(unsafe).success).toBe(false)
    expect(themeAuthoringPrompt('/ari theme deep sea with tide times')).toContain('`widgets` list')
  })

  it('expands /ari widget and leaves other text alone', () => {
    expect(widgetAuthoringPrompt('/ari widget weather in Ipoh')).toContain(
      'for this request: weather in Ipoh',
    )
    expect(widgetAuthoringPrompt('add /ari widget')).toBe('add /ari widget')
  })
})
