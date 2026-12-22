import { prefersReducedMotion } from '../composer/LevelMeter'

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const OPEN_MS = 340
/** The viewer's own exit runs exactly this long; it must not end first. */
export const CLOSE_MS = 240

/** The picture in the chat that `key` names, when it is on screen to fly from. */
export function pictureInChat(key: string): HTMLImageElement | null {
  for (const node of document.querySelectorAll<HTMLImageElement>('img[data-gallery]')) {
    if (node.dataset['gallery'] !== key) continue
    const box = node.getBoundingClientRect()
    if (box.width > 0 && box.bottom > 0 && box.top < window.innerHeight) return node
  }
  return null
}

/**
 * Where the opened image has to sit to lie exactly over its picture in the
 * chat. A cropped picture is matched by clipping, so the crop opens up as the
 * image grows instead of jumping.
 */
export function overPicture(
  image: { x: number; y: number; width: number; height: number },
  picture: { x: number; y: number; width: number; height: number },
  radius: number,
): { transform: string; clipPath: string } {
  const scale = Math.max(picture.width / image.width, picture.height / image.height)
  const dx = picture.x + picture.width / 2 - (image.x + image.width / 2)
  const dy = picture.y + picture.height / 2 - (image.y + image.height / 2)
  const insetX = Math.max(0, (image.width - picture.width / scale) / 2)
  const insetY = Math.max(0, (image.height - picture.height / scale) / 2)
  return {
    transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`,
    clipPath: `inset(${insetY}px ${insetX}px round ${radius / scale}px)`,
  }
}

/** The image's box as laid out, whatever zoom or drag it carries. */
function layoutBox(image: HTMLImageElement) {
  const stage = image.offsetParent?.getBoundingClientRect()
  if (!stage || !image.offsetWidth) return null
  return {
    x: stage.x + image.offsetLeft,
    y: stage.y + image.offsetTop,
    width: image.offsetWidth,
    height: image.offsetHeight,
  }
}

/** Runs the image between its picture in the chat and its place in the viewer. */
export function flyImage(image: HTMLImageElement, key: string, way: 'open' | 'close'): void {
  if (prefersReducedMotion() || typeof image.animate !== 'function') return
  const picture = pictureInChat(key)
  const box = layoutBox(image)
  const here = { transform: getComputedStyle(image).transform, clipPath: 'inset(0px round 10px)' }
  if (!picture || !box) {
    // Scrolled away since: step back in place rather than fly off somewhere.
    const small = { transform: 'scale(0.96)', opacity: 0 }
    image.animate(way === 'open' ? [small, { opacity: 1 }] : [{ opacity: 1 }, small], {
      duration: way === 'open' ? 200 : CLOSE_MS,
      easing: EASE,
      fill: way === 'close' ? 'forwards' : 'none',
    })
    return
  }
  const there = overPicture(
    box,
    picture.getBoundingClientRect(),
    Number.parseFloat(
      getComputedStyle(picture.closest('[data-gallery-frame]') ?? picture).borderTopLeftRadius,
    ) || 0,
  )
  image.animate(way === 'open' ? [there, here] : [here, there], {
    duration: way === 'open' ? OPEN_MS : CLOSE_MS,
    easing: EASE,
    fill: way === 'close' ? 'forwards' : 'none',
  })
}
