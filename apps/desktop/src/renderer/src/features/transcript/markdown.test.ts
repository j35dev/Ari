import { describe, expect, it } from 'vitest'
import { LOCAL_FILE_PREFIX } from '../../../../shared/local-file-link'
import { localHtmlHref, renderMarkdown, workspaceFileHref } from './markdown'

/** Collapses the newlines remark inserts between block siblings. */
function flat(html: string): string {
  return html.replaceAll('\n', '')
}

describe('renderMarkdown', () => {
  it('renders paragraphs; single newlines become hard breaks', () => {
    expect(renderMarkdown('one\ntwo')).toBe('<p>one<br>\ntwo</p>')
    expect(flat(renderMarkdown('a\n\nb'))).toBe('<p>a</p><p>b</p>')
  })

  it('renders headings with inline formatting', () => {
    expect(renderMarkdown('## Title **bold**')).toBe('<h2>Title <strong>bold</strong></h2>')
  })

  it('renders fenced code blocks inert with language class', () => {
    const html = renderMarkdown('```ts\nconst a = "<b>&";\n```')
    expect(flat(html)).toBe(
      '<pre><code class="language-ts">const a = "&#x3C;b>&#x26;";</code></pre>',
    )
  })

  it('treats an unclosed fence as code to EOF (stream-safe)', () => {
    const html = renderMarkdown('```js\nlet x = 1;\nand **not bold**')
    expect(html).toContain('let x = 1;')
    expect(html).toContain('and **not bold**')
    expect(html).not.toContain('<strong>')
  })

  it('protects code spans from inline formatting', () => {
    expect(renderMarkdown('use `**x**` here')).toBe('<p>use <code>**x**</code> here</p>')
  })

  it('renders lists including nesting and ordered variants', () => {
    const html = flat(renderMarkdown('- a\n- b\n  - b1\n1. first\n2. second'))
    expect(html).toContain('<ul><li>a</li><li>b<ul><li>b1</li></ul></li></ul>')
    expect(html).toContain('<ol><li>first</li><li>second</li></ol>')
  })

  it('renders blockquotes by recursive inner rendering', () => {
    expect(flat(renderMarkdown('> quoted **hi**'))).toBe(
      '<blockquote><p>quoted <strong>hi</strong></p></blockquote>',
    )
  })

  it('renders horizontal rules', () => {
    expect(renderMarkdown('---')).toBe('<hr>')
  })

  it('renders links and rejects unsafe href schemes', () => {
    // External links open as popups (OS browser), never a window navigation.
    expect(renderMarkdown('[site](https://x.y)')).toBe(
      '<p><a href="https://x.y" target="_blank" rel="noopener noreferrer">site</a></p>',
    )
    // Sanitizer strips the href entirely, leaving an inert anchor.
    expect(renderMarkdown('[evil](javascript:alert(1))')).toBe('<p><a>evil</a></p>')
  })

  it('autolinks bare URLs and <angle> forms', () => {
    expect(renderMarkdown('see https://a.b/c.')).toBe(
      '<p>see <a href="https://a.b/c" target="_blank" rel="noopener noreferrer">https://a.b/c</a>.</p>',
    )
    expect(renderMarkdown('<https://a.b>')).toBe(
      '<p><a href="https://a.b" target="_blank" rel="noopener noreferrer">https://a.b</a></p>',
    )
  })

  it('tags localhost links as external popups (dev-server preview case)', () => {
    expect(flat(renderMarkdown('[app](http://localhost:3000)'))).toBe(
      '<p><a href="http://localhost:3000" target="_blank" rel="noopener noreferrer">app</a></p>',
    )
  })

  it('drops raw HTML so injection cannot pass through', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)>')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('onerror')
  })

  it('drops provider-local image echoes but keeps web images', () => {
    const local = renderMarkdown('Done\n\n![Generated image](images/2.jpg)\n\nSaved.')
    expect(local).not.toContain('<img')
    expect(local).not.toContain('Generated image')
    expect(local).toContain('Done')
    expect(local).toContain('Saved.')

    expect(renderMarkdown('![Remote](https://example.com/image.jpg)')).toContain(
      '<img src="https://example.com/image.jpg" alt="Remote">',
    )
  })

  it('renders GFM tables with alignment', () => {
    const html = renderMarkdown('| a | b |\n| :-- | --: |\n| 1 | 2 |')
    expect(html).toContain('<th align="left">a</th>')
    expect(html).toContain('<td align="right">2</td>')
    expect(flat(html)).toContain('<tbody><tr><td')
  })

  it('renders strikethrough and emphasis combinations', () => {
    expect(renderMarkdown('~~gone~~ *em* __strong__ ***both***')).toBe(
      '<p><del>gone</del> <em>em</em> <strong>strong</strong> <em><strong>both</strong></em></p>',
    )
  })
})

describe('HTML files an agent names', () => {
  const marker = (path: string): string => LOCAL_FILE_PREFIX + encodeURIComponent(path)

  it('links a markdown link to a local HTML file, whatever form the path takes', () => {
    for (const path of ['out/report.html', 'C:/tmp/report.htm', 'file:///tmp/report.html']) {
      const html = renderMarkdown(`[the report](${path})`)
      expect(html).toContain(`href="${marker(path)}"`)
      expect(html).toContain('the report</a>')
    }
  })

  it('links a path written as inline code, but not a bare file name or a code block', () => {
    expect(renderMarkdown('Open `D:\\site\\dist\\index.html` to see it.')).toContain(
      `<a href="${marker('D:\\site\\dist\\index.html')}" title="Open in your browser"><code>`,
    )
    expect(renderMarkdown('Open `dist/index.html`.')).toContain(marker('dist/index.html'))
    // A bare name is usually a mention, and a fenced block is code to read.
    expect(renderMarkdown('I edited `index.html`.')).not.toContain(LOCAL_FILE_PREFIX)
    expect(renderMarkdown('```\ndist/index.html\n```')).not.toContain(LOCAL_FILE_PREFIX)
  })

  it('leaves web links and other files alone', () => {
    expect(localHtmlHref('https://example.com/page.html')).toBeNull()
    expect(localHtmlHref('tools/setup.exe')).toBeNull()
    expect(localHtmlHref('javascript:alert(1).html')).toBeNull()
    expect(renderMarkdown('[page](https://example.com/a.html)')).toContain(
      'href="https://example.com/a.html" target="_blank"',
    )
  })

  it('never links a page on another machine, which would leak the login hash', () => {
    for (const path of [
      '\\\\attacker\\share\\page.html',
      '//attacker/share/page.html',
      '\\\\?\\UNC\\attacker\\share\\page.html',
      '%5C%5Cattacker%5Cshare%5Cpage.html',
      'file://attacker/share/page.html',
      'file:////attacker/share/page.html',
      'file:\\\\attacker\\share\\page.html',
    ])
      expect(localHtmlHref(path), path).toBeNull()
    expect(renderMarkdown('Open `\\\\attacker\\share\\page.html`.')).not.toContain(
      LOCAL_FILE_PREFIX,
    )
    expect(renderMarkdown('[page](file://attacker/share/page.html)')).not.toContain('href')
    // This computer's files still link.
    expect(localHtmlHref('file://localhost/C:/site/page.html')).not.toBeNull()
    expect(localHtmlHref('file:///C:/site/page.html')).not.toBeNull()
  })
})

describe('source paths in inline code', () => {
  it.each([
    ['src/cart.ts', 'src/cart.ts'],
    ['./test/cart.test.ts', 'test/cart.test.ts'],
    ['src\\main\\index.ts:42', 'src/main/index.ts'],
    ['app/[id]/page.tsx:12:4', 'app/[id]/page.tsx'],
  ])('links %s to its file', (text, path) => {
    expect(workspaceFileHref(text)).toBe(`#ari-workspace-file=${encodeURIComponent(path)}`)
  })

  it.each([
    'cartTotal',
    'cart.ts',
    'pnpm test cart',
    '@ari/ui',
    'src/**/*.ts',
    '../secrets/key.pem',
    'C:/Windows/system.ini',
    '/etc/hosts.conf',
    'github.com/j35dev/Ari.git',
  ])('leaves %s as code', (text) => {
    expect(workspaceFileHref(text)).toBeNull()
  })

  it('keeps an HTML path opening in the browser, and never links inside a fence', () => {
    expect(renderMarkdown('`site/index.html`')).toContain('#ari-file=')
    expect(renderMarkdown('See `src/cart.ts`.')).toContain('#ari-workspace-file=src%2Fcart.ts')
    expect(renderMarkdown('```\nsrc/cart.ts\n```')).not.toContain('<a')
  })
})

describe('local file and folder links', () => {
  it.each([
    ['C:/Aria/demos/expression.wav', 'C:/Aria/demos/expression.wav'],
    ['C:/Demo Files/Expression Demo.WAV', 'C:/Demo%20Files/Expression%20Demo.WAV'],
    ['C:\\Demo Files\\Brief.pdf', 'C:%5CDemo%20Files%5CBrief.pdf'],
    ['file:///C:/Demo%20Files/Cover.png', 'file:///C:/Demo%20Files/Cover.png'],
    ['/tmp/demo.mp4', '/tmp/demo.mp4'],
    ['/tmp/Cover%23final.png', '/tmp/Cover%23final.png'],
    ['reports/Brief.pdf', 'reports/Brief.pdf'],
    ['./Build Artifacts/', './Build%20Artifacts/'],
    ['README', 'README'],
    ['%23draft.txt', '%23draft.txt'],
    ['file:///C:/tools/setup.exe', 'file:///C:/tools/setup.exe'],
  ])('renders %s as a delegated file link', (path, normalized) => {
    expect(renderMarkdown('[Open](<' + path + '>)')).toContain(
      '<a href="' + LOCAL_FILE_PREFIX + encodeURIComponent(normalized) + '">Open</a>',
    )
  })

  it('preserves web links, source line references and anchors', () => {
    expect(renderMarkdown('[Web](https://example.com/demo.wav)')).toContain(
      'href="https://example.com/demo.wav" target="_blank"',
    )
    expect(renderMarkdown('[Source](src/player.ts:12)')).toContain('href="src/player.ts:12"')
    expect(renderMarkdown('[Source](<C:/src/player.ts:12>)')).toBe('<p><a>Source</a></p>')
    expect(renderMarkdown('[Source](src/player.ts#L12-L15)')).toContain(
      'href="src/player.ts#L12-L15"',
    )
    expect(renderMarkdown('[Section](#details)')).toContain('href="#details"')
  })

  it.each(['file://host/share/brief.pdf', '//host/share/brief.pdf', 'C:/tmp/demo.wav:12'])(
    'keeps %s out of the local-file route',
    (path) => expect(renderMarkdown('[Open](<' + path + '>)')).not.toContain(LOCAL_FILE_PREFIX),
  )
})
