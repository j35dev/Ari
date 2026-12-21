import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import remarkRehype from 'remark-rehype'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import rehypeStringify from 'rehype-stringify'
import {
  LOCAL_FILE_PREFIX,
  WORKSPACE_FILE_PREFIX,
  parseLocalFileLink,
} from '../../../../shared/local-file-link'

/**
 * Markdown → safe HTML for transcript blocks. CommonMark + GFM (tables,
 * strikethrough, autolinks) + hard line breaks. Raw HTML is sanitized away;
 * link hrefs are scheme-restricted so the output is safe for
 * `dangerouslySetInnerHTML`. External links carry `target="_blank"` so they
 * route through the main-process `setWindowOpenHandler` (OS browser) even if
 * the renderer's delegated click interceptor ever misses them. HTML files an
 * agent names become links too; see {@linkcode localHtmlHref}.
 */

/** HTML paths in inline code are linked when the text names a file in a folder. */
export function localHtmlHref(target: string): string | null {
  const text = target.trim()
  if (!/^[^<>"|*]+\.html?(?:[#?].*)?$/i.test(text) || !/[\\/]/.test(text)) return null
  return localFileHref(/^file:/i.test(text) ? text : text.replace(/%/g, '%25'))
}

/**
 * A source path in inline code (`src/cart.ts`, `test/cart.test.ts:12`) links to
 * the file. Only a path with a folder and an extension counts, so a command, a
 * package name or a glob stays plain code.
 */
export function workspaceFileHref(target: string): string | null {
  const text = target.trim().replace(/^\.\//, '')
  const match =
    /^((?:[\w@.()[\]-]+[\\/])+[\w@.()[\]-]+\.[a-z][a-z0-9]{0,7})(?::\d+(?:[:-]\d+)?)?$/i.exec(text)
  const path = match?.[1]
  if (
    !path ||
    path.split(/[\\/]/).includes('..') ||
    /^www\.|^[\w-]+\.(?:com|dev|org|io)[\\/]/i.test(path)
  )
    return null
  return WORKSPACE_FILE_PREFIX + encodeURIComponent(path.replace(/\\/g, '/'))
}

/** Use an inert fragment until a desktop click can dispatch the file action. */
function localFileHref(target: string): string | null {
  if (!parseLocalFileLink(target)) return null
  return LOCAL_FILE_PREFIX + encodeURIComponent(target)
}

interface HastNode {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

function isExternalHref(href: unknown): href is string {
  return (
    typeof href === 'string' &&
    (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:'))
  )
}

/** Tags external anchors so a click becomes a popup, never a navigation. */
function rehypeExternalTarget(): (tree: HastNode) => void {
  const visit = (node: HastNode): void => {
    if (
      node.type === 'element' &&
      node.tagName === 'a' &&
      isExternalHref(node.properties?.['href'])
    ) {
      node.properties = {
        ...node.properties,
        target: '_blank',
        rel: 'noopener noreferrer',
      }
    }
    for (const child of node.children ?? []) visit(child)
  }
  return (tree: HastNode) => visit(tree)
}

function textOf(node: HastNode & { value?: string }): string {
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map(textOf).join('')
}

/**
 * Makes local file and folder targets openable before sanitizing hrefs.
 * HTML paths and source paths written as inline code also become links.
 */
function rehypeLocalFileLinks(): (tree: HastNode) => void {
  const visit = (node: HastNode, insidePre: boolean): void => {
    node.children = node.children?.map((child) => {
      if (child.type !== 'element') return child
      if (child.tagName === 'a') {
        const href = child.properties?.['href']
        if (typeof href !== 'string') return child
        const file = localFileHref(href)
        if (file !== null) child.properties = { ...child.properties, href: file }
        return child
      }
      if (child.tagName === 'code' && !insidePre && node.tagName !== 'a') {
        const marker = localHtmlHref(textOf(child))
        const source = marker === null ? workspaceFileHref(textOf(child)) : null
        if (marker !== null || source !== null)
          return {
            type: 'element',
            tagName: 'a',
            properties: {
              href: marker ?? source,
              title: marker !== null ? 'Open in your browser' : 'Open the file',
            },
            children: [child],
          }
      }
      return child
    })
    for (const child of node.children ?? []) visit(child, insidePre || child.tagName === 'pre')
  }
  return (tree: HastNode) => visit(tree, false)
}

/**
 * Relative image paths belong to a provider's working directory, not the
 * renderer origin, so Chromium can only show a broken-image glyph. Generated
 * files arrive separately as staged image parts; discard the unusable echo.
 */
function rehypeDropLocalImages(): (tree: HastNode) => void {
  const visit = (node: HastNode): void => {
    node.children = node.children?.filter((child) => {
      if (child.type !== 'element' || child.tagName !== 'img') return true
      const src = child.properties?.['src']
      return typeof src === 'string' && (src.startsWith('http://') || src.startsWith('https://'))
    })
    for (const child of node.children ?? []) visit(child)
  }
  return (tree: HastNode) => visit(tree)
}

/** The one pipeline every transcript surface renders through. */
export const markdownProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkBreaks)
  .use(remarkRehype)
  .use(rehypeDropLocalImages)
  .use(rehypeLocalFileLinks)
  .use(rehypeSanitize, {
    ...defaultSchema,
    protocols: { href: ['http', 'https', 'mailto'] },
    tagNames: (defaultSchema.tagNames ?? []).filter((t) => t !== 'script' && t !== 'style'),
  })
  // After sanitize: its schema would strip target/rel, so this runs last.
  .use(rehypeExternalTarget)
  .use(rehypeStringify)

/**
 * Leaves nothing in a teammate's text that acts on this machine: an image
 * becomes a link to it (loading one tells its host who is reading), and only
 * web and mail links stay links.
 */
function rehypeUntrusted(): (tree: HastNode) => void {
  const visit = (node: HastNode): void => {
    for (const child of node.children ?? []) {
      if (child.type === 'element' && child.tagName === 'img') {
        const { src, alt } = child.properties ?? {}
        const label = typeof alt === 'string' && alt ? alt : 'Image'
        child.tagName = 'a'
        child.properties = { href: src }
        child.children = [{ type: 'text', value: label } as HastNode]
      }
      if (child.type === 'element' && child.tagName === 'a') {
        const href = child.properties?.['href']
        child.properties = isExternalHref(href) ? { href } : {}
      }
      visit(child)
    }
  }
  return (tree: HastNode) => visit(tree)
}

const sharedProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkBreaks)
  .use(remarkRehype)
  .use(rehypeUntrusted)
  .use(rehypeSanitize, { ...defaultSchema, protocols: { href: ['http', 'https', 'mailto'] } })
  .use(rehypeExternalTarget)
  .use(rehypeStringify)

/** Markdown written on someone else's machine, for a shared team thread. */
export function renderSharedMarkdown(markdown: string): string {
  return renderWith(sharedProcessor, markdown)
}

/** Renders markdown to safe HTML. Total: falls back to escaped text. */
export function renderMarkdown(markdown: string): string {
  return renderWith(markdownProcessor, markdown)
}

function renderWith(
  processor: { processSync: (markdown: string) => unknown },
  markdown: string,
): string {
  try {
    return String(processor.processSync(markdown))
  } catch {
    const div = markdown.replace(
      /[<>&"]/g,
      (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] ?? c,
    )
    return `<p>${div}</p>`
  }
}
