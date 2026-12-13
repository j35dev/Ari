import { nativeImage, screen, desktopCapturer, type NativeImage } from 'electron'
import type { SnapshotRectangle } from '../../shared/snapshots'

export function intersectRect(
  first: SnapshotRectangle,
  second: SnapshotRectangle,
): SnapshotRectangle | null {
  const x = Math.max(first.x, second.x)
  const y = Math.max(first.y, second.y)
  const right = Math.min(first.x + first.width, second.x + second.width)
  const bottom = Math.min(first.y + first.height, second.y + second.height)
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
}

/** The attachment cap; keeps a 4-MP window from growing into a 100-MP capture. */
const MAX_CAPTURE_WIDTH = 2560
const MAX_CAPTURE_HEIGHT = 1600

/** The overlay thumbnail is ~380 DIP wide; 2x covers HiDPI without a multi-MB payload. */
const PREVIEW_MAX_WIDTH = 800

export interface CaptureLimits {
  width: number
  height: number
}

const ATTACHMENT_LIMITS: CaptureLimits = {
  width: MAX_CAPTURE_WIDTH,
  height: MAX_CAPTURE_HEIGHT,
}

interface DisplayGeometry {
  bounds: SnapshotRectangle
  scaleFactor: number
}

export interface CaptureTile {
  display: number
  area: SnapshotRectangle
  output: SnapshotRectangle
}

export interface CapturePlan {
  width: number
  height: number
  scale: number
  thumbnailSize: { width: number; height: number }
  tiles: CaptureTile[]
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

/** Plan the stitched bitmap and, per display, the sub-rectangles to crop. */
export function planCapture(
  bounds: SnapshotRectangle,
  displays: readonly DisplayGeometry[],
  limits: CaptureLimits = ATTACHMENT_LIMITS,
): CapturePlan {
  const tiles: CaptureTile[] = []
  let maxScale = 1
  let thumbnailWidth = 0
  let thumbnailHeight = 0
  displays.forEach((display, index) => {
    const area = intersectRect(bounds, display.bounds)
    if (!area) return
    tiles.push({ display: index, area, output: { x: 0, y: 0, width: 0, height: 0 } })
    maxScale = Math.max(maxScale, display.scaleFactor)
    thumbnailWidth = Math.max(
      thumbnailWidth,
      Math.round(display.bounds.width * display.scaleFactor),
    )
    thumbnailHeight = Math.max(
      thumbnailHeight,
      Math.round(display.bounds.height * display.scaleFactor),
    )
  })
  if (!tiles.length) throw new Error('The capture region is outside the visible desktop.')
  const scale = Math.min(maxScale, limits.width / bounds.width, limits.height / bounds.height)
  const width = Math.max(1, Math.round(bounds.width * scale))
  const height = Math.max(1, Math.round(bounds.height * scale))
  for (const tile of tiles) {
    const { area } = tile
    const left = clamp(Math.round((area.x - bounds.x) * scale), 0, width)
    const top = clamp(Math.round((area.y - bounds.y) * scale), 0, height)
    const right = clamp(Math.round((area.x + area.width - bounds.x) * scale), 0, width)
    const bottom = clamp(Math.round((area.y + area.height - bounds.y) * scale), 0, height)
    tile.output = { x: left, y: top, width: right - left, height: bottom - top }
  }
  return {
    width,
    height,
    scale,
    thumbnailSize: { width: Math.max(1, thumbnailWidth), height: Math.max(1, thumbnailHeight) },
    tiles,
  }
}

/** Map the window/display intersection into a screen thumbnail's pixel grid. */
export function sourceCrop(
  area: SnapshotRectangle,
  display: SnapshotRectangle,
  size: { width: number; height: number },
): SnapshotRectangle {
  const left = clamp(Math.round(((area.x - display.x) * size.width) / display.width), 0, size.width)
  const top = clamp(
    Math.round(((area.y - display.y) * size.height) / display.height),
    0,
    size.height,
  )
  const right = clamp(
    Math.round(((area.x + area.width - display.x) * size.width) / display.width),
    0,
    size.width,
  )
  const bottom = clamp(
    Math.round(((area.y + area.height - display.y) * size.height) / display.height),
    0,
    size.height,
  )
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/**
 * Crops a screen region out of screen frames. The caller's region is what is
 * on top of the desktop, so the screen holds the same pixels; this stitches
 * display intersections in DIP space for mixed DPI. Also the whole-desktop
 * frame the region selector works on.
 */
export async function captureScreenRegion(
  bounds: SnapshotRectangle,
  limits: CaptureLimits = ATTACHMENT_LIMITS,
): Promise<NativeImage> {
  const displays = screen.getAllDisplays()
  const plan = planCapture(bounds, displays, limits)
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: plan.thumbnailSize,
    fetchWindowIcons: false,
  })
  const bitmap = Buffer.alloc(plan.width * plan.height * 4)
  for (const tile of plan.tiles) {
    if (tile.output.width <= 0 || tile.output.height <= 0) continue
    const display = displays[tile.display]!
    const source =
      sources.find((item) => item.display_id === String(display.id)) ??
      (plan.tiles.length === 1 && sources.length === 1 ? sources[0] : undefined)
    if (!source || source.thumbnail.isEmpty())
      throw new Error('A display is unavailable for capture.')
    const size = source.thumbnail.getSize()
    const crop = sourceCrop(tile.area, display.bounds, size)
    if (crop.width <= 0 || crop.height <= 0) continue
    let image = source.thumbnail
    if (crop.width !== size.width || crop.height !== size.height) image = image.crop(crop)
    if (
      image.getSize().width !== tile.output.width ||
      image.getSize().height !== tile.output.height
    )
      image = image.resize({ width: tile.output.width, height: tile.output.height })
    const pixels = image.toBitmap()
    const actual = image.getSize()
    const columns = Math.min(actual.width, tile.output.width)
    const rows = Math.min(actual.height, tile.output.height)
    for (let row = 0; row < rows; row++)
      pixels.copy(
        bitmap,
        ((tile.output.y + row) * plan.width + tile.output.x) * 4,
        row * actual.width * 4,
        row * actual.width * 4 + columns * 4,
      )
  }
  return nativeImage.createFromBitmap(bitmap, { width: plan.width, height: plan.height })
}

/** Union of every display's bounds in DIP: the selector window's coordinate space. */
export function desktopBounds(
  displays: readonly { bounds: SnapshotRectangle }[],
): SnapshotRectangle {
  const left = Math.min(...displays.map((display) => display.bounds.x))
  const top = Math.min(...displays.map((display) => display.bounds.y))
  return {
    x: left,
    y: top,
    width: Math.max(...displays.map((display) => display.bounds.x + display.bounds.width)) - left,
    height: Math.max(...displays.map((display) => display.bounds.y + display.bounds.height)) - top,
  }
}

/** The desktop union right now; resolved before the grab so the overlay can show first. */
export function currentDesktopBounds(): SnapshotRectangle {
  return desktopBounds(screen.getAllDisplays())
}

export interface DesktopPixels {
  /** BGRA, top-down rows; the alpha byte is unset and the page treats it as opaque. */
  pixels: Buffer
  width: number
  height: number
}

/**
 * GDI's BitBlt path captures the whole virtual screen as one bitmap, so it only
 * fits displays that share a DIP-to-pixel scale. Mixed-DPI desktops keep the
 * per-display stitcher, as do versions where the native module is unavailable.
 */
export function nativeCaptureSize(
  bounds: SnapshotRectangle,
  displays: readonly DisplayGeometry[],
): { width: number; height: number } | null {
  if (!displays.length) return null
  const scale = displays[0]!.scaleFactor
  if (!displays.every((display) => Math.abs(display.scaleFactor - scale) < 0.01)) return null
  return {
    width: Math.max(1, Math.round(bounds.width * scale)),
    height: Math.max(1, Math.round(bounds.height * scale)),
  }
}

interface NativeScreenApi {
  capture(expected: { width: number; height: number }): DesktopPixels | null
}

let nativeScreenApi: Promise<NativeScreenApi | null> | null = null

function loadNativeScreenApi(): Promise<NativeScreenApi | null> {
  nativeScreenApi ??= (async () => {
    if (process.platform !== 'win32') return null
    try {
      const { default: koffi } = await import('koffi')
      const user = koffi.load('user32.dll')
      const gdi = koffi.load('gdi32.dll')
      const getDC = user.func('void* __stdcall GetDC(void* hwnd)')
      const releaseDC = user.func('int32 __stdcall ReleaseDC(void* hwnd, void* hdc)')
      const getSystemMetrics = user.func('int32 __stdcall GetSystemMetrics(int32 index)')
      const createCompatibleDC = gdi.func('void* __stdcall CreateCompatibleDC(void* hdc)')
      const createCompatibleBitmap = gdi.func(
        'void* __stdcall CreateCompatibleBitmap(void* hdc, int32 width, int32 height)',
      )
      const selectObject = gdi.func('void* __stdcall SelectObject(void* hdc, void* object)')
      const deleteObject = gdi.func('int32 __stdcall DeleteObject(void* object)')
      const deleteDC = gdi.func('int32 __stdcall DeleteDC(void* hdc)')
      const getDIBits = gdi.func(
        'int32 __stdcall GetDIBits(void* hdc, void* bitmap, uint32 start, uint32 lines, _Out_ void* bits, void* info, uint32 usage)',
      )
      const bitBlt = gdi.func(
        'int32 __stdcall BitBlt(void* dest, int32 x, int32 y, int32 width, int32 height, void* src, int32 srcx, int32 srcy, uint32 rop)',
      )

      return {
        capture(expected) {
          // SM_XVIRTUALSCREEN..SM_CYVIRTUALSCREEN: physical pixels, whole desktop.
          const left = getSystemMetrics(76) as number
          const top = getSystemMetrics(77) as number
          const width = getSystemMetrics(78) as number
          const height = getSystemMetrics(79) as number
          if (
            width < 1 ||
            height < 1 ||
            width > 16384 ||
            height > 16384 ||
            Math.abs(width - expected.width) > 2 ||
            Math.abs(height - expected.height) > 2
          )
            return null
          const screenDC: unknown = getDC(null)
          if (!screenDC) return null
          const memory: unknown = createCompatibleDC(screenDC)
          if (!memory) {
            releaseDC(null, screenDC)
            return null
          }
          const bitmap: unknown = createCompatibleBitmap(screenDC, width, height)
          if (!bitmap) {
            deleteDC(memory)
            releaseDC(null, screenDC)
            return null
          }
          const previous: unknown = selectObject(memory, bitmap)
          try {
            // CAPTUREBLT includes layered windows; protected windows stay excluded.
            if (!bitBlt(memory, 0, 0, width, height, screenDC, left, top, 0x40cc0020)) return null
            const info = Buffer.alloc(40)
            info.writeUInt32LE(40, 0)
            info.writeInt32LE(width, 4)
            info.writeInt32LE(-height, 8) // top-down rows, matching Electron bitmaps
            info.writeUInt16LE(1, 12)
            info.writeUInt16LE(32, 14)
            const pixels = Buffer.alloc(width * height * 4)
            if (getDIBits(memory, bitmap, 0, height, pixels, info, 0) !== height) return null
            return hasContent(pixels) ? { pixels, width, height } : null
          } finally {
            if (previous) selectObject(memory, previous)
            deleteObject(bitmap)
            deleteDC(memory)
            releaseDC(null, screenDC)
          }
        },
      }
    } catch {
      return null
    }
  })()
  return nativeScreenApi
}

function hasContent(pixels: Buffer): boolean {
  for (let index = 0; index < pixels.length; index += 4096) if (pixels[index]) return true
  return false
}

/**
 * The whole desktop as raw BGRA pixels for the region selector. The GDI path
 * takes tens of milliseconds, so the frozen frame is ready almost immediately;
 * desktopCapturer remains the fallback for mixed DPI or failed native grabs.
 * The user's region is cropped from it at native density and capped on save.
 */
export async function captureDesktopPixels(
  bounds: SnapshotRectangle = currentDesktopBounds(),
): Promise<DesktopPixels> {
  const expected = nativeCaptureSize(bounds, screen.getAllDisplays())
  if (expected) {
    const native = await loadNativeScreenApi()
    const frame = native?.capture(expected)
    if (frame) return frame
  }
  const image = await captureScreenRegion(bounds, { width: 8192, height: 8192 })
  const size = image.getSize()
  return { pixels: image.toBitmap(), width: size.width, height: size.height }
}

/** Small data URL for the transient overlay; the full PNG never crosses IPC. */
export function previewDataUrl(image: NativeImage, maxWidth = PREVIEW_MAX_WIDTH): string {
  const width = image.getSize().width
  if (width <= 0) return ''
  const preview = width <= maxWidth ? image : image.resize({ width: maxWidth, quality: 'good' })
  const jpeg = preview.toJPEG(82)
  if (jpeg.length) return `data:image/jpeg;base64,${jpeg.toString('base64')}`
  return `data:image/png;base64,${preview.toPNG().toString('base64')}`
}

/** Downscale a native-size bitmap to the attachment cap. */
export function limitCaptureImage(image: NativeImage): NativeImage {
  const { width, height } = image.getSize()
  const scale = Math.min(1, MAX_CAPTURE_WIDTH / width, MAX_CAPTURE_HEIGHT / height)
  if (scale >= 1) return image
  return image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  })
}
