import '@testing-library/jest-dom/vitest'
import { MotionGlobalConfig } from 'motion/react'
import { vi } from 'vitest'

// Animations must be instant under test: AnimatePresence exits otherwise keep
// nodes mounted until animation frames advance, which jsdom never guarantees
// (two Select popovers could coexist and break role queries).
MotionGlobalConfig.skipAnimations = true

// jsdom lacks ResizeObserver; components and @tanstack/virtual rely on it.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver

// jsdom lacks the Web Animations API; nothing it lays out ever animates.
const animatable = Element.prototype as Partial<Pick<Element, 'getAnimations'>>
animatable.getAnimations ??= () => []

// Sandboxed pages are handed a font file, loaded on demand. A test that ends first leaves the load
// running, and vitest then fails the whole run although every test passed.
vi.mock('@ari/ui/frame-font', () => ({
  frameFont: { family: 'Instrument Sans Variable', src: 'data:font/woff2;base64,' },
}))
