import type { MockupDevice } from '@ari/ui/visualization-markdown'

export interface DeviceShape {
  label: string
  /** The viewport a page on it gets, in CSS pixels. */
  width: number
  height: number
  /** The frame around the screen and its corners, in the same pixels. */
  bezel: number
  radius: number
}

export const DEVICE_SHAPES: Record<MockupDevice, DeviceShape> = {
  phone: { label: 'Phone', width: 390, height: 844, bezel: 11, radius: 48 },
  tablet: { label: 'Tablet', width: 820, height: 1180, bezel: 22, radius: 20 },
  desktop: { label: 'Desktop', width: 1280, height: 800, bezel: 0, radius: 0 },
}

/** Height of the bar over a desktop page, drawn at the chat's own scale. */
export const BROWSER_BAR = 26

/** The address a page runs at as a mockup: no network, none of Ari's theme. */
export const mockupUrl = (url: string): string => `${url}?mockup`
