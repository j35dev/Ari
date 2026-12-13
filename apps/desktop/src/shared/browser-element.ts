import type { PickedElement } from '@ari/contracts/rpc'

/** One DOM node the user (or agent snapshot) named on the in-app page. */
export type { PickedElement }

export const TEXT_CAP = 400
/** The element's own markup is the point of a frontend pick; keep the whole component. */
export const HTML_CAP = 12_000

export function isPickedElement(value: unknown): value is PickedElement {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Record<string, unknown>
  return (
    typeof row['url'] === 'string' &&
    typeof row['selector'] === 'string' &&
    typeof row['tag'] === 'string' &&
    typeof row['text'] === 'string' &&
    typeof row['html'] === 'string' &&
    typeof row['x'] === 'number' &&
    typeof row['y'] === 'number' &&
    typeof row['width'] === 'number' &&
    typeof row['height'] === 'number'
  )
}

function tagLine(element: PickedElement): string {
  const id = element.id ? `#${element.id}` : ''
  const classes = element.classes?.length ? `.${element.classes.join('.')}` : ''
  return `${element.tag}${id}${classes}`
}

/**
 * Prompt block the agent reads when the user mentions a picked element. It
 * carries the element's own markup and the component around it, since a pick
 * is mostly used to ask for a frontend change.
 */
export function formatElementContext(element: PickedElement): string {
  const lines = [
    `Selected element on ${element.url}`,
    `- tag: ${tagLine(element)}`,
    `- selector: ${element.selector}`,
  ]
  if (element.component) lines.push(`- component: ${element.component}`)
  if (element.ancestors?.length)
    lines.push(`- path: ${element.ancestors.map((ancestor) => ancestor.selector).join(' > ')}`)
  if (element.role) lines.push(`- role: ${element.role}`)
  if (element.ariaLabel) lines.push(`- aria-label: ${element.ariaLabel}`)
  lines.push(
    `- box: ${Math.round(element.width)}x${Math.round(element.height)} at (${Math.round(element.x)}, ${Math.round(element.y)})`,
  )
  if (element.text) lines.push(`- text: ${element.text.slice(0, TEXT_CAP)}`)
  if (element.styles) lines.push(`- styles: ${element.styles}`)
  if (element.html) lines.push(`- html:\n${element.html.slice(0, HTML_CAP)}`)
  return lines.join('\n')
}

export function formatElementContexts(elements: readonly PickedElement[]): string {
  if (elements.length === 0) return ''
  const body = elements
    .map((el, i) => `Element ${String(i + 1)}\n${formatElementContext(el)}`)
    .join('\n\n')
  return `<element_context>\n${body}\n</element_context>`
}

export function elementChipLabel(element: PickedElement): string {
  const text = element.text.trim().replace(/\s+/g, ' ')
  if (text.length > 0) return text.length > 32 ? `${text.slice(0, 31)}…` : text
  if (element.ariaLabel) return element.ariaLabel
  if (element.component) return element.component
  return element.selector
}
