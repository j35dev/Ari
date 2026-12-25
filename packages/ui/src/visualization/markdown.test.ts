import { describe, expect, it } from 'vitest'
import { parseMockups, parseSharedFiles, splitVisualizations } from './markdown'
import { fileDisplayTitle, fileKindOf } from '../files/file-kinds'

const body = '{"type":"metrics","title":"Count","items":[{"label":"Count","value":2}]}'
const fence = `\`\`\`ari-viz\n${body}\n\`\`\``
describe('visual reply extraction', () => {
  it('keeps the prose and multiple visuals in order', () => {
    const result = splitVisualizations(`Before\n\n${fence}\n\nBetween\n\n${fence}\n\nAfter`)
    expect(result.map((p) => p.kind)).toEqual([
      'markdown',
      'visualization',
      'markdown',
      'visualization',
      'markdown',
    ])
    expect(result[1]).toEqual({ kind: 'visualization', source: body, complete: true })
    expect(result.at(-1)).toEqual({ kind: 'markdown', text: '\n\nAfter' })
  })
  it.each([
    `\`\`\`\`markdown\n${fence}\n\`\`\`\``,
    fence
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n'),
    `- Example\n\n${fence
      .split('\n')
      .map((line) => `    ${line}`)
      .join('\n')}`,
    `\`\`\`json\n${body}\n\`\`\``,
    'Explain ari-viz in prose.',
  ])('leaves ordinary fences and quoted examples unchanged', (text) => {
    expect(splitVisualizations(text)).toEqual([{ kind: 'markdown', text }])
  })
  it('does not mistake JSON completion for a closed Markdown fence', () => {
    expect(splitVisualizations(`\`\`\`ari-viz\n${body}`)).toEqual([
      { kind: 'visualization', source: body, complete: false },
    ])
    expect(splitVisualizations(`\`\`\`\`ari-viz\n${body}\n\`\`\``)[0]).toMatchObject({
      complete: false,
    })
  })
  it('accepts longer closing fences, tilde fences, indentation, and CRLF', () => {
    expect(splitVisualizations(`   ~~~ari-viz\r\n${body}\r\n   ~~~~  `)[0]).toMatchObject({
      kind: 'visualization',
      complete: true,
    })
  })
  it('keeps reference definitions available on either side of a visual', () => {
    const result = splitVisualizations(`[ref]\n\n${fence}\n\n[ref]: https://example.com`)
    const first = result[0]
    if (first?.kind !== 'markdown') throw new Error('Expected prose before the visual')
    expect(first.text).toContain('[ref]: https://example.com')
  })
})

describe('ari-file blocks', () => {
  it('splits a shared-file fence out of the reply', () => {
    const parts = splitVisualizations(
      'Done.\n\n```ari-file\nout/report.docx\n```\n\nAnything else?',
    )
    expect(parts.map((part) => part.kind)).toEqual(['markdown', 'file', 'markdown'])
    expect(parts[1]).toEqual({ kind: 'file', source: 'out/report.docx', complete: true })
  })

  it('leaves an ari-file example inside a list as code', () => {
    expect(splitVisualizations('- ```ari-file\n  a.pdf\n  ```')).toEqual([
      { kind: 'markdown', text: '- ```ari-file\n  a.pdf\n  ```' },
    ])
  })

  it('reads paths per line, JSON objects and arrays', () => {
    expect(parseSharedFiles('a.pdf\n\n "b c.mp3" \n')).toEqual([
      { path: 'a.pdf' },
      { path: 'b c.mp3' },
    ])
    expect(parseSharedFiles('{"path": "x.docx", "title": "Update"}')).toEqual([
      { path: 'x.docx', title: 'Update' },
    ])
    expect(parseSharedFiles('[{"path": "x.csv"}, "y.wav", {"title": "no path"}, 3]')).toEqual([
      { path: 'x.csv' },
      { path: 'y.wav' },
    ])
    expect(parseSharedFiles('{"path": ')).toEqual([])
  })

  it('reads mockups with their names and devices', () => {
    expect(
      parseMockups(
        '{"title":"Habits","device":"tablet","mockups":[{"name":"Calm","path":"a.html"},{"path":"out/big_type.html"},"c.html",{"name":"no path"}]}',
      ),
    ).toEqual({
      title: 'Habits',
      devices: ['tablet'],
      mockups: [
        { name: 'Calm', path: 'a.html' },
        { name: 'big type', path: 'out/big_type.html' },
        { name: 'c', path: 'c.html' },
      ],
    })
    expect(parseMockups('{"mockups":{"Calm":"a.html","Bold":"b.html"}}')?.mockups).toEqual([
      { name: 'Calm', path: 'a.html' },
      { name: 'Bold', path: 'b.html' },
    ])
    const devices = (device: string) =>
      parseMockups(`{"device":${device},"mockups":["a.html"]}`)?.devices
    expect(devices('["desktop","phone","desktop"]')).toEqual(['desktop', 'phone'])
    expect(devices('"watch"')).toEqual(['phone'])
  })

  it('leaves other blocks and unfinished mockups alone', () => {
    expect(parseMockups('{"path":"a.html","live":true}')).toBeNull()
    expect(parseMockups('a.html')).toBeNull()
    expect(parseMockups('{"mockups":[]}')).toBeNull()
    expect(parseMockups('{"mockups":[{"name":"Calm","pa')).toBeNull()
  })

  it('counts each mockup as a shared file, so anything else can list them', () => {
    expect(
      parseSharedFiles('{"title":"Habits","mockups":[{"name":"Calm","path":"a.html"},"b.html"]}'),
    ).toEqual([
      { path: 'a.html', title: 'Habits: Calm' },
      { path: 'b.html', title: 'Habits: b' },
    ])
  })
})

describe('file kinds', () => {
  it('labels files the way the card shows them', () => {
    expect(fileKindOf('BKRM_V9_Daily_Update_2026-11-18.docx')).toMatchObject({
      kind: 'document',
      extension: 'docx',
    })
    expect(fileDisplayTitle('BKRM_V9_Daily_Update_2026-11-18.docx')).toBe(
      'BKRM V9 Daily Update 2026 11 18',
    )
    expect(fileKindOf('C:\\music\\Theme.MP3')).toMatchObject({ kind: 'audio', mime: 'audio/mpeg' })
    expect(fileKindOf('Dockerfile').kind).toBe('code')
    expect(fileKindOf('notes').kind).toBe('file')
    expect(fileDisplayTitle('.env')).toBe('.env')
  })
})
