// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  decodeEntities,
  duckDuckGoTarget,
  htmlToText,
  pagePublished,
  pageTitle,
  parseDuckDuckGo,
} from './web-html'

const BASE = 'https://example.com/news/post'

describe('htmlToText', () => {
  it('keeps headings, paragraphs, lists and absolute links, and drops page chrome', () => {
    const html = `<!doctype html><html><head><title>T</title>
      <style>.a{color:red}</style><script>var x = "<p>not text</p>"</script></head>
      <body>
        <header><a href="/">Site</a></header>
        <nav><ul><li><a href="/a">Menu</a></li></ul></nav>
        <h1>Big  news</h1>
        <p>First <b>bold</b> line with a <a href="/story?id=1&amp;x=2">story link</a>.</p>
        <ul><li>one</li><li>two</li></ul>
        <!-- a comment -->
        <noscript>enable js</noscript>
        <svg><text>chart</text></svg>
        <form><input name="q"><button>Go</button></form>
        <aside>Related</aside>
        <footer>Copyright</footer>
      </body></html>`
    const text = htmlToText(html, BASE)
    expect(text).toBe(
      [
        '# Big news',
        '',
        'First bold line with a [story link](https://example.com/story?id=1&x=2).',
        '',
        '- one',
        '- two',
      ].join('\n'),
    )
  })

  it('writes simple tables as rows of cells', () => {
    const html =
      '<table><tr><th>Name</th><th>Score</th></tr><tr><td>Ada</td><td>9</td></tr></table>'
    expect(htmlToText(html, BASE)).toBe('Name | Score\nAda | 9')
  })

  it('prefers <main> when it holds the content, keeping its article header', () => {
    const body = 'Body text. '.repeat(30).trim()
    const html = `<body><div>Cookie banner</div><main><article><header><h2>Title</h2>
      <time datetime="2026-12-01">Dec 1</time></header><p>${body}</p></article></main></body>`
    const text = htmlToText(html, BASE)
    expect(text.startsWith('## Title\n\nDec 1')).toBe(true)
    expect(text).toContain(body)
    expect(text).not.toContain('Cookie banner')
  })

  it('falls back to the whole body when <main> is nearly empty', () => {
    const html = '<body><main>hi</main><p>The real content.</p></body>'
    expect(htmlToText(html, BASE)).toBe('hi\n\nThe real content.')
  })

  it('skips hidden elements and keeps <pre> whitespace', () => {
    const html = '<p hidden>secret</p><div aria-hidden="true">icon</div><pre>a\n  b</pre>'
    expect(htmlToText(html, BASE)).toBe('a\n  b')
  })

  it('survives a > inside an attribute and an unclosed quote in text', () => {
    const html = `<p data-x="a > b" title="it's">It's <a href='/x' data-y='>'>here</a></p>`
    expect(htmlToText(html, BASE)).toBe("It's [here](https://example.com/x)")
  })
})

describe('page metadata', () => {
  it('reads the title and decodes entities', () => {
    expect(pageTitle('<title> A &amp; B </title>')).toBe('A & B')
    expect(pageTitle('<meta property="og:title" content="OG">')).toBe('OG')
  })

  it('reads the publish date from metadata, JSON-LD, or <time>', () => {
    expect(
      pagePublished('<meta property="article:published_time" content="2026-12-10T08:00:00Z">'),
    ).toBe('2026-12-10T08:00:00Z')
    expect(
      pagePublished('<script type="application/ld+json">{"datePublished": "2026-11-02"}</script>'),
    ).toBe('2026-11-02')
    expect(pagePublished('<p><time datetime="2026-10-03">Oct 3</time></p>')).toBe('2026-10-03')
    expect(pagePublished('<p>no date</p>')).toBeNull()
  })

  it('decodes numeric and named entities', () => {
    expect(decodeEntities('&#x27;a&#39; &mdash; &unknown;')).toBe("'a' — &unknown;")
  })
})

describe('search pages', () => {
  it('reads DuckDuckGo results, unwrapping uddg redirects and skipping ads', () => {
    const html = `
      <div class="result results_links result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></div>
      <div class="result results_links results_links_deep web-result">
        <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa%3Fb%3D1&amp;rut=x">Example <b>A</b></a></h2>
        <a class="result__snippet" href="#">Snippet &#x27;one&#x27;</a>
      </div>
      <div class="result results_links web-result">
        <a rel="nofollow" class="result__a" href="https://example.net/direct">Direct</a>
      </div>`
    expect(parseDuckDuckGo(html)).toEqual([
      { title: 'Example A', url: 'https://example.org/a?b=1', snippet: "Snippet 'one'" },
      { title: 'Direct', url: 'https://example.net/direct', snippet: '' },
    ])
    expect(duckDuckGoTarget('https://duckduckgo.com/y.js?ad=1')).toBeNull()
  })
})
