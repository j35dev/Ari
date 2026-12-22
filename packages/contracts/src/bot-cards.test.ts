import { describe, expect, it } from 'vitest'
import {
  asPost,
  cardKind,
  copyText,
  platformHint,
  postLength,
  splitCards,
  type Card,
  type CardSegment,
} from './bot-cards'

const fence = (lang: string, body: string): string => `\`\`\`${lang}\n${body}\n\`\`\``
const card = (lang: string, value: unknown): string => fence(lang, JSON.stringify(value))

function cards(segments: CardSegment[]): Card[] {
  return segments.flatMap((segment) => (segment.kind === 'card' ? [segment.card] : []))
}

describe('splitCards', () => {
  it('reads each card type a bot can hand over', () => {
    const reply = [
      '## Today',
      card('ari-card', {
        type: 'post',
        platform: 'twitter',
        text: 'Ari 0.4.6 adds file previews.',
        label: 'Ari',
      }),
      card('ari-card', {
        type: 'email',
        to: 'sam@example.com',
        subject: 'Quote',
        body: 'Hi Sam, here it is.',
      }),
      card('ari-card', { type: 'doc', title: 'Weekly report', body: '## Wins\n\n- Shipped' }),
      card('ari-card', { type: 'checklist', title: 'Before launch', items: ['Back up', 'Tag'] }),
      card('ari-card', {
        type: 'links',
        title: 'Flats',
        items: [{ title: '2-bed, Bangsar', url: 'https://example.com/1', note: 'RM 2,800' }],
      }),
      'That is everything.',
    ].join('\n\n')
    const segments = splitCards(reply)
    expect(segments.map((segment) => segment.kind)).toEqual([
      'text',
      'card',
      'card',
      'card',
      'card',
      'card',
      'text',
    ])
    const [post, email, doc, checklist, links] = cards(segments)
    expect(post).toMatchObject({
      type: 'post',
      platform: 'x',
      text: 'Ari 0.4.6 adds file previews.',
      label: 'Ari',
    })
    expect(email).toMatchObject({
      type: 'email',
      to: 'sam@example.com',
      title: 'Quote',
      text: 'Hi Sam, here it is.',
    })
    expect(doc).toMatchObject({ type: 'doc', title: 'Weekly report', text: '## Wins\n\n- Shipped' })
    expect(checklist?.items.map((item) => item.title)).toEqual(['Back up', 'Tag'])
    expect(links?.items).toEqual([
      { title: '2-bed, Bangsar', url: 'https://example.com/1', note: 'RM 2,800' },
    ])
    expect(new Set(cards(segments).map((entry) => entry.id)).size).toBe(5)
  })

  it('reads ari-post as a post card, and keeps a card id stable for the same content', () => {
    const a = cards(splitCards(card('ari-post', { text: 'Same words.' })))[0]
    const b = cards(
      splitCards(card('ari-card', { type: 'post', platform: 'x', text: 'Same words.' })),
    )[0]
    expect(a?.type).toBe('post')
    expect(a?.id).toBe(b?.id)
  })

  it('shows a card that is still being written as pending, never half its JSON', () => {
    const [pending] = cards(splitCards('```ari-card\n{"type":"email","subject":"Hel', true))
    expect(pending).toMatchObject({ type: 'email', complete: false })
  })

  it('drops a card with nothing in it', () => {
    expect(cards(splitCards(card('ari-card', { type: 'checklist', items: [] })))).toEqual([])
  })

  it('reads older plain-text writing as a text card and takes the links under it', () => {
    const reply = [
      fence('text', 'Pick up a stopped workflow where it left off with one key press.'),
      '',
      '[Release notes](https://example.com/notes) · [Docs](https://example.com/docs)',
      '',
      'Next one coming.',
    ].join('\n')
    const segments = splitCards(reply)
    expect(segments.map((segment) => segment.kind)).toEqual(['card', 'text'])
    expect(cards(segments)[0]).toMatchObject({
      type: 'text',
      sources: [
        { title: 'Release notes', url: 'https://example.com/notes' },
        { title: 'Docs', url: 'https://example.com/docs' },
      ],
    })
  })

  it('leaves code, and plain fences that hold code, as markdown', () => {
    const code = fence('ts', 'const a = 1; console.log(a) and more words here')
    expect(splitCards(code)).toEqual([{ kind: 'text', text: code }])
    expect(
      cards(splitCards(fence('text', '$ pnpm install --frozen-lockfile then the tests'))),
    ).toEqual([])
    // A plain fence only becomes a card once it has closed.
    expect(cards(splitCards('```text\nThis is a sentence that keeps on going', true))).toEqual([])
  })

  it('reads decision and metric cards', () => {
    const reply = [
      card('ari-card', {
        type: 'decision',
        title: 'Pick launch time',
        text: 'Both windows have low competition.',
        options: [
          { label: 'Tuesday 9am', value: 'tue', description: 'Higher US/EU overlap' },
          { label: 'Thursday 9am', value: 'thu' },
        ],
      }),
      card('ari-card', {
        type: 'metric',
        title: 'CI pass rate',
        value: '96.4',
        unit: '%',
        delta: '+2.1%',
        trend: 'up',
        text: 'Last 50 runs on main.',
      }),
    ].join('\n\n')
    const parsed = cards(splitCards(reply))
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({
      type: 'decision',
      title: 'Pick launch time',
      options: [
        { label: 'Tuesday 9am', value: 'tue', description: 'Higher US/EU overlap' },
        { label: 'Thursday 9am', value: 'thu', description: null },
      ],
    })
    expect(parsed[1]).toMatchObject({
      type: 'metric',
      title: 'CI pass rate',
      metric: { value: '96.4', unit: '%', delta: '+2.1%', trend: 'up' },
    })
    expect(cardKind(parsed[0]!)).toBe('Decision')
    expect(cardKind(parsed[1]!)).toBe('Reading')
  })
})

describe('cards', () => {
  it('names and copies each kind the way a person would use it', () => {
    const [email] = cards(
      splitCards(card('ari-card', { type: 'email', to: 'a@b.co', subject: 'Hi', body: 'Body' })),
    )
    expect(cardKind(email!)).toBe('Email')
    expect(copyText(email!, 'Body')).toBe('To: a@b.co\nSubject: Hi\n\nBody')
    const [list] = cards(
      splitCards(card('ari-card', { type: 'checklist', title: 'Do', items: ['One'] })),
    )
    expect(copyText(list!, '')).toBe('Do\n- [ ] One')
  })

  it('turns an older plain draft into a post for a bot that writes for one platform', () => {
    const [plain] = cards(
      splitCards(fence('text', 'Ship it today: three fixes and a faster chat.')),
    )
    const post = asPost(plain!, 'x')
    expect(post).toMatchObject({ type: 'post', platform: 'x' })
    expect(post.id).not.toBe(plain?.id)
  })
})

describe('postLength', () => {
  it('counts X posts the way X does: every link 23, emoji and CJK 2', () => {
    expect(postLength('x', 'Read this https://example.com/a/very/long/path/that/goes/on')).toBe(
      'Read this '.length + 23,
    )
    expect(postLength('x', 'ok 🎉')).toBe(5)
    expect(postLength('x', '日本')).toBe(4)
    expect(postLength('bluesky', 'ok 🎉')).toBe(4)
  })
})

describe('platformHint', () => {
  const bot = (name: string, role = '', instructions = '') => ({ name, role, instructions })
  it('reads one platform off how the bot is described, and none for several or none', () => {
    expect(platformHint(bot('X Manager', 'Write daily X drafts'))).toBe('x')
    expect(platformHint(bot('Social', 'Tweets and LinkedIn posts'))).toBeNull()
    expect(platformHint(bot('Scout', 'Watches CI'))).toBeNull()
  })
})
