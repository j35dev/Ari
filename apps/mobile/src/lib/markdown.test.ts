import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'

describe('transcript Markdown', () => {
  it('gives each code block a language label and a copy button', () => {
    const html = renderMarkdown('```ts\nconst x = 1\n```\n\n```\nplain\n```')
    expect(html.match(/<button type="button" data-copy-code>Copy<\/button>/g)).toHaveLength(2)
    expect(html).toContain('<span>ts</span>')
    expect(html).toContain('<span>Code</span>')
    expect(html).toContain('<pre><code class="language-ts">const x = 1')
  })
  it('does not let transcript text supply its own buttons', () => {
    const html = renderMarkdown('<button data-copy-code onclick="steal()">Copy</button>')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('data-copy-code')
  })
  it('drops scripts, raw HTML, tracking images, and executable links', () => {
    const html = renderMarkdown(
      '<script>alert(1)</script>\n\n<img src="https://tracker.example/pixel">\n\n![private](https://tracker.example)\n\n[run](javascript:alert%281%29)',
    )
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('tracker.example')
  })
})
