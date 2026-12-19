import { describe, expect, it } from 'vitest'
import type { SessionClient } from '../session/session-client'
import type { TranscriptBlock } from '../transcript/types'
import { collectGallery } from './gallery'

const client = { scope: { kind: 'local', sessionId: 'sess_1' } } as unknown as SessionClient

describe('collectGallery', () => {
  it('lists staged images and shared image files in chat order, once each', () => {
    const blocks: TranscriptBlock[] = [
      {
        key: 'm1#0',
        kind: 'image',
        role: 'user',
        images: [
          { attachmentId: 'att_1', name: 'pasted.png', mimeType: 'image/png', size: 1 },
          { attachmentId: 'att_2', name: 'notes.pdf', mimeType: 'application/pdf', size: 1 },
        ],
      },
      {
        key: 'm2#0',
        kind: 'markdown',
        role: 'assistant',
        text: [
          'Here they are:',
          '',
          '```ari-file',
          '{"path": "out/hero.png", "title": "Hero"}',
          '```',
          '',
          '```ari-file',
          'out/report.pdf',
          'out/hero.png',
          'out/logo.svg',
          '```',
        ].join('\n'),
      },
      {
        key: 'm3#0',
        kind: 'markdown',
        role: 'user',
        text: '```ari-file\nmine.png\n```',
      },
    ]
    expect(
      collectGallery(blocks, client).map((item) => [item.key, item.title ?? item.name]),
    ).toEqual([
      ['attachment:att_1', 'pasted.png'],
      ['file:out/hero.png', 'Hero'],
      ['file:out/logo.svg', 'logo.svg'],
    ])
    expect(collectGallery(blocks, client)[1]?.source).toEqual({
      kind: 'file',
      path: 'out/hero.png',
      sessionId: 'sess_1',
    })
  })
})
