import { describe, expect, it, vi } from 'vitest'
import {
  MAX_TITLE_LENGTH,
  TITLE_SYSTEM_PROMPT,
  capTitle,
  cleanModelTitle,
  deriveSliceTitle,
  deterministicTitleStrategy,
  firstReply,
  generateQualityTitle,
  isAutoTitle,
  isThinPrompt,
  modelTitleStrategy,
  replyText,
  titleModelInput,
} from './title'
import type { TitleStrategy } from './title'
import type { Message } from '@ari/contracts/message'

describe('deriveSliceTitle', () => {
  it('keeps short single-line prompts verbatim', () => {
    expect(deriveSliceTitle('  fix the login bug  ')).toBe('fix the login bug')
  })

  it('slices the first line only and caps at 48 chars with an ellipsis', () => {
    const long = 'a'.repeat(80)
    expect(deriveSliceTitle(`${long}\nsecond line`)).toBe(`${'a'.repeat(47)}…`)
    expect(deriveSliceTitle(long).length).toBe(MAX_TITLE_LENGTH)
  })
})

describe('isAutoTitle', () => {
  it('matches the pristine default, empty, and the exact slice of the prompt', () => {
    const prompt = 'explain the event loop'
    expect(isAutoTitle('New session', prompt)).toBe(true)
    expect(isAutoTitle('', prompt)).toBe(true)
    expect(isAutoTitle('explain the event loop', prompt)).toBe(true)
  })

  it('never matches a manual rename or a slice of a different prompt', () => {
    expect(isAutoTitle('My own name', 'explain the event loop')).toBe(false)
    expect(isAutoTitle('explain the event loop', 'different prompt')).toBe(false)
  })
})

describe('generateQualityTitle', () => {
  it('returns null for empty, whitespace, and markdown-only prompts', () => {
    expect(generateQualityTitle('')).toBeNull()
    expect(generateQualityTitle('   \n\t  ')).toBeNull()
    expect(generateQualityTitle('```\nconst x = 1\n```')).toBeNull()
  })

  it('strips markdown decoration from the title', () => {
    expect(generateQualityTitle('# Fix **the** login bug in `src/auth.ts`')).toBe(
      'Fix the login bug in src/auth.ts',
    )
    expect(generateQualityTitle('- [docs](https://example.com) explain streaming')).toBe(
      'Docs explain streaming',
    )
  })

  it('takes the first sentence and drops leading filler words', () => {
    expect(generateQualityTitle('Hey, can you fix the login redirect loop? Also add tests.')).toBe(
      'Fix the login redirect loop',
    )
    expect(generateQualityTitle('Please help me refactor the parser module')).toBe(
      'Refactor the parser module',
    )
  })

  it('keeps the full prompt when it is one short plain sentence', () => {
    expect(generateQualityTitle('Add retry logic to the fetch client')).toBe(
      'Add retry logic to the fetch client',
    )
  })

  it('caps huge prompts at 48 characters with an ellipsis', () => {
    const title = generateQualityTitle(`implement ${'x'.repeat(500)}`)
    expect(title).not.toBeNull()
    expect(title?.length).toBe(MAX_TITLE_LENGTH)
    expect(title?.endsWith('…')).toBe(true)
  })

  it('falls back to the sentence when every word is filler', () => {
    expect(generateQualityTitle('Hi!')).toBe('Hi')
  })
})

describe('deterministicTitleStrategy', () => {
  it('exposes the quality title through the TitleStrategy extension point', async () => {
    await expect(
      deterministicTitleStrategy.generate({ prompt: '# ship\n\ncan you deploy staging now?', currentTitle: 'ship' }),
    ).resolves.toBe('Ship can you deploy staging now')
  })

  it('lets a custom strategy win and null keeps the current title', async () => {
    const llm: TitleStrategy = {
      generate: (request) =>
        Promise.resolve(request.prompt.includes('auth') ? 'Auth deep dive' : null),
    }
    await expect(llm.generate({ prompt: 'explain auth flow', currentTitle: 't' })).resolves.toBe(
      'Auth deep dive',
    )
    await expect(llm.generate({ prompt: 'unrelated', currentTitle: 'kept' })).resolves.toBeNull()
  })
})

describe('deterministic titles', () => {
  it('names the session after the request, never the narrating reply', async () => {
    await expect(
      deterministicTitleStrategy.generate({
        prompt: 'can you fix the login redirect loop please',
        response: "I'll start by reading the auth guard.",
        currentTitle: 'can you fix the login redirect loop please',
      }),
    ).resolves.toBe('Fix the login redirect loop please')
  })

  it('cuts long titles at a word boundary', () => {
    const title = capTitle('Make the space tabs shrink to fit the window like browser tabs do')
    expect(title).toBe('Make the space tabs shrink to fit the window…')
    expect(title.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH)
  })
})

describe('isThinPrompt', () => {
  it('treats greetings, nudges, one short word and commands as thin', () => {
    for (const prompt of ['hi', 'Hi!', 'hello', 'ok', 'continue', 'thanks!', '', '  ', 'fix', '/compact'])
      expect(isThinPrompt(prompt), prompt).toBe(true)
  })

  it('keeps anything that asks for something', () => {
    for (const prompt of ['fix the tabs', 'hi, can you fix the tabs?', 'internationalization', 'why is the build failing'])
      expect(isThinPrompt(prompt), prompt).toBe(false)
  })
})

describe('isAutoTitle across prompts', () => {
  it('matches the slice of any prompt and a tidied greeting', () => {
    expect(isAutoTitle('fix the tabs', ['hi', 'fix the tabs'])).toBe(true)
    // Older builds turned "hi" into "Hi"; that title is still automatic.
    expect(isAutoTitle('Hi', ['hi', 'fix the tabs'])).toBe(true)
    expect(isAutoTitle('Tab strip polish', ['hi', 'fix the tabs'])).toBe(false)
  })
})

describe('modelTitleStrategy', () => {
  const request = { prompt: 'can you make the space tabs shrink like browser tabs', currentTitle: 'x' }

  it('uses the model title, cleaned of quotes, labels and punctuation', async () => {
    const complete = vi.fn(() => Promise.resolve('Title: "space tabs shrink to fit."\n'))
    await expect(modelTitleStrategy(complete).generate(request)).resolves.toBe(
      'Space tabs shrink to fit',
    )
    expect(complete).toHaveBeenCalledWith(TITLE_SYSTEM_PROMPT, expect.stringContaining('space tabs'))
  })

  it('falls back to the tidied request when the model fails or rambles', async () => {
    const fallback = 'Make the space tabs shrink like browser tabs'
    await expect(
      modelTitleStrategy(() => Promise.reject(new Error('offline'))).generate(request),
    ).resolves.toBe(fallback)
    await expect(
      modelTitleStrategy(() =>
        Promise.resolve('Sure! Here is a short title that I think describes the session well for you'),
      ).generate(request),
    ).resolves.toBe(fallback)
  })

  it('hands the model the request and the start of the reply', () => {
    expect(titleModelInput({ ...request, response: 'Reading SpaceTabs.tsx' })).toBe(
      "Developer's request:\ncan you make the space tabs shrink like browser tabs\n\nStart of the agent's reply:\nReading SpaceTabs.tsx",
    )
  })
})

describe('cleanModelTitle', () => {
  it('rejects empty answers', () => {
    expect(cleanModelTitle('   ')).toBeNull()
    expect(cleanModelTitle('""')).toBeNull()
  })
})

describe('replyText', () => {
  it('concatenates streamed deltas verbatim', () => {
    const deltas = ['I', "'ll", ' update', ' the', ' redirect', ' guard']
    expect(replyText(deltas.map((text) => ({ type: 'text', text })))).toBe(
      "I'll update the redirect guard",
    )
  })

  it('starts a new paragraph after a non-text part', () => {
    expect(
      replyText([
        { type: 'text', text: 'Reading the guard' },
        { type: 'tool-call', callId: 'c1', name: 'read', argsJson: '{}' },
        { type: 'tool-result', callId: 'c1', resultJson: '""', isError: false },
        { type: 'text', text: 'It skips' },
        { type: 'text', text: ' signed-in users.' },
      ]),
    ).toBe('Reading the guard\n\nIt skips signed-in users.')
  })

  it('leaves out error and notice banners', () => {
    expect(
      replyText([
        { type: 'text', text: '\n\n⚠ "gpt-9" is not offered by this agent.' },
        { type: 'text', text: '\n\nℹ Always allow now covers every tool in this session.' },
        { type: 'text', text: 'Fixed the login redirect loop.' },
        { type: 'text', text: '\n\n⚠ Could not display chart.png.' },
      ]),
    ).toBe('Fixed the login redirect loop.')
  })
})

describe('firstReply', () => {
  const message = (role: Message['role'], turnId: string, parts: Message['parts']): Message => ({
    id: `msg_${turnId}_${role}`,
    sessionId: 's1',
    turnId,
    role,
    parts,
    createdAt: 0,
  })
  const text = (value: string): Message['parts'] => [{ type: 'text', text: value }]

  it("returns the completed turn's own reply", () => {
    const messages = [
      message('user', 't1', text('fix it')),
      message('assistant', 't1', text('Fixed the login redirect loop.')),
    ]
    expect(firstReply(messages, 't1')).toBe('Fixed the login redirect loop.')
  })

  it('looks past an earlier turn that only left a banner', () => {
    const messages = [
      message('user', 't1', text('fix it')),
      message('assistant', 't1', text('\n\n⚠ Not logged in · Please run /login')),
      message('user', 't2', text('try again')),
      message('assistant', 't2', text('Fixed the login redirect loop.')),
    ]
    expect(firstReply(messages, 't2')).toBe('Fixed the login redirect loop.')
  })

  it('yields nothing once an earlier turn was answered', () => {
    const messages = [
      message('user', 't1', text('add retries')),
      message('assistant', 't1', text('Added retry logic with exponential backoff.')),
      message('user', 't2', text('raise it')),
      message('assistant', 't2', text('Bumped the retry ceiling to five attempts.')),
    ]
    expect(firstReply(messages, 't2')).toBeUndefined()
  })

  it('yields nothing when the turn produced no assistant message', () => {
    expect(firstReply([message('user', 't1', text('fix it'))], 't1')).toBeUndefined()
  })
})
