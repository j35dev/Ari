import { describe, expect, it } from 'vitest'
import {
  acknowledgement,
  condenseReply,
  readableReply,
  sentences,
  speechPieces,
  spokenLine,
  spokenReply,
  writtenReply,
} from './aria-voice'

describe('Aria spoken replies', () => {
  it('extracts only a complete authored line while keeping the written reply separate', () => {
    const line = '<!-- aria:speak {"text":"The changes are ready. Codex needs your review."} -->'
    expect(spokenLine(line.slice(0, -3))).toBeNull()
    expect(spokenLine(line)).toBe('The changes are ready. Codex needs your review.')
    expect(writtenReply(`${line}\n\nA much longer written reply.`)).toBe(
      'A much longer written reply.',
    )
    expect(spokenLine('<!-- aria:speak {broken} -->')).toBeNull()
    expect(spokenLine('<!-- aria:speak {"text":"<b>done</b>"} -->')).toBeNull()
    expect(spokenLine('<!-- aria:speak {"text":"`rm -rf $DIR`"} -->')).toBeNull()
  })
  it('accepts an optional supported tone and speaks older replies without it', () => {
    const line = (tone?: string) =>
      `<!-- aria:speak ${JSON.stringify({ text: 'Good news. The build passed.', tone })} -->`
    expect(spokenReply(line('cheerful'))).toEqual({
      text: 'Good news. The build passed.',
      tone: 'cheerful',
    })
    expect(spokenReply(line('whisper'))).toEqual(spokenReply(line()))
    expect(condenseReply(line('warm'))).toBe('Good news. The build passed.')
  })
  it('condenses a progress report to its answer and question, without lists or paths', () => {
    const reply =
      'Two things finished while you were away.\n\n- **Machines swarm**: Claude Code merged `apps/mobile/Pairing.tsx`.\n- **Watchdog**: Codex needs approval on PR #515.\n\nWant me to hand the mobile polish to Pi, or keep it with Claude Code?'
    expect(condenseReply(reply)).toBe(
      'Two things finished while you were away. Want me to hand the mobile polish to Pi, or keep it with Claude Code?',
    )
  })
  it('says a short list as one sentence', () => {
    expect(
      condenseReply(
        'Three things are left:\n\n- Fix the broken link\n- Ask Dana about the new icon\n- Write the release notes',
      ),
    ).toBe(
      'Three things are left: fix the broken link, ask Dana about the new icon, and write the release notes.',
    )
  })
  it('drops filler openings and closings and stops after three sentences', () => {
    expect(
      condenseReply(
        'Great question! Sure, the build failed. A file was missing. I put it back. It works now. Let me know if you need more.',
      ),
    ).toBe('The build failed. A file was missing. I put it back.')
  })
  it('leaves out what cannot be said instead of inserting a stock phrase', () => {
    const reply =
      'The build failed because `apps/desktop/src/main/index.ts` imports a missing file (`src/old/thing.ts`). I ran `pnpm --filter @ari/desktop test -- --run`. Commit `a1b2c3d4` fixes it.'
    expect(condenseReply(reply)).toBe(
      'The build failed because index.ts imports a missing file. The commit fixes it.',
    )
  })
  it('keeps the answer when only a path, a line number or a link in it cannot be said', () => {
    expect(
      condenseReply(
        'I fixed the crash in `src/main/index.ts:142`. It came back in `{ a: () => b }`. PR #652 is open: https://github.com/j35dev/Ari/pull/652. See docs/release.md for more.',
      ),
    ).toBe('I fixed the crash in index.ts. It came back. PR #652 is open.')
  })
  it('leaves tables charts code and links in the chat', () => {
    const reply =
      'Ari Connect is the only project that needs you.\n\n| Agent | Status |\n| --- | --- |\n| Codex | waiting |\n\n```ari-viz\n{"values":[14,3]}\n```\n```powershell\npnpm --filter @ari/desktop test\n```\nSee [the release notes](https://github.com/j35dev/Ari/releases).\nShould I continue?'
    expect(condenseReply(reply)).toBe(
      'Ari Connect is the only project that needs you. Should I continue?',
    )
  })
  it('handles empty and structure-only replies and unfinished code fences', () => {
    expect(condenseReply('')).toBe('')
    expect(condenseReply('```ts\nsecret()')).toBe('The details are in the chat.')
    expect(condenseReply('| x |\n|---|\n|123|')).toBe('The details are in the chat.')
  })
  it.each([
    ['Dr. Perez asked, “Would you like to review it?” I can open it.', 2],
    ["It's v0.4.9. It cost $4.20 vs. 5 before, e.g. on Mr. Lee's PC.", 2],
    ['See config.json and github.com/x. Next.js 15.2 is out.', 2],
    ['It ends at 3 p.m. Monday. We go at 4 p.m. The rest is later.', 3],
    ['The answer is no. No. 5 is best. J. R. Smith picked Plan B. Then we left.', 4],
    ['Wait... what? "Yes!" she said.', 2],
  ])('finds the real sentence ends in: %s', (text, count) => {
    expect(sentences(text)).toHaveLength(count)
    expect(sentences(text).join(' ')).toBe(text)
  })
  it('starts with the opening sentence and joins short neighbours after it', () => {
    expect(
      speechPieces(
        'The changes are ready for your review. I ran the tests. They passed.\n\nShip it?',
      ),
    ).toEqual([
      { text: 'The changes are ready for your review.', pause: 'sentence' },
      { text: 'I ran the tests. They passed.', pause: 'paragraph' },
      { text: 'Ship it?', pause: 'none' },
    ])
    expect(speechPieces('Yes. It passed.')).toEqual([{ text: 'Yes. It passed.', pause: 'none' }])
    expect(speechPieces('Left:\nThe link.\nThe icon.').map((piece) => piece.pause)).toEqual([
      'item',
      'item',
      'none',
    ])
  })
  it('never cuts a sentence the voice can take, and otherwise cuts at a clause', () => {
    const long =
      'I looked at the three sessions you left running, and the one on the sidebar is finished, and the last one stopped because it needs your permission.'
    expect(speechPieces(long)).toHaveLength(1)
    const parts = speechPieces(long, { limit: 110 })
    expect(parts.map((part) => part.text).join(' ')).toBe(long)
    expect(parts.slice(0, -1).every((part) => /,$/.test(part.text))).toBe(true)
    expect(parts[0]!.pause).toBe('clause')
  })
  it('acknowledges with one short sentence and never with a question', () => {
    expect(acknowledgement("I'll check the sessions first. Then the logs.")).toBe(
      "I'll check the sessions first.",
    )
    expect(acknowledgement('Which one do you mean?')).toBe('')
  })
  it('joins soft-wrapped text before adding spoken punctuation to paragraphs and list items', () => {
    expect(
      readableReply(
        'The changes are ready\nfor your review.\n\n- I can open the chat\n  with the results\n- I can run the checks again',
      ),
    ).toBe(
      'The changes are ready for your review.\nI can open the chat with the results.\nI can run the checks again.',
    )
  })
  it('keeps decimals and domains in an outcome instead of cutting them into fragments', () => {
    const reply =
      'The checks took 1.234 seconds at 0.67 real time. Should I open https://github.com/j35dev/Ari?'
    expect(condenseReply(reply)).toBe(
      'The checks took 1.234 seconds at 0.67 real time. Should I open https://github.com/j35dev/Ari?',
    )
    const authored =
      '<!-- aria:speak {"text":"The checks took 1.234 seconds. The cost was $0.04. Should I continue?"} -->'
    expect(spokenLine(authored)).toBe(
      'The checks took 1.234 seconds. The cost was $0.04. Should I continue?',
    )
    expect(
      speechPieces(spokenLine(authored)!)
        .map((piece) => piece.text)
        .join(' '),
    ).toBe(spokenLine(authored))
  })
  it('bounds the final provider text while retaining every original word', () => {
    const text = 'The checks passed, and '.repeat(6) + 'the changes are ready.'
    const length = (part: string) =>
      part.replace(/checks/g, 'expanded pronunciation of checks').length
    const chunks = speechPieces(text, { limit: 80, length }).map((piece) => piece.text)
    expect(chunks.join(' ')).toBe(text)
    expect(chunks.every((chunk) => length(chunk) <= 80)).toBe(true)
    expect(() => speechPieces('x'.repeat(201), { limit: 200 })).toThrow('too long')
  })

  it('keeps a fuller authored answer instead of clipping it to three sentences or 420 characters', () => {
    const text =
      'I can organize your projects and help you choose an agent. I can run tasks in parallel across projects. I keep earlier sessions available so we can continue related work. Workers report their outcomes and questions back to me. I can inspect code, browse references, and explain what changed. You can ask me for a fuller explanation whenever you need it. Tell me what you want to build, and I will help you start with the right project and model.'
    expect(text.length).toBeGreaterThan(420)
    const reply = `<!-- aria:speak ${JSON.stringify({ text })} -->\nWritten details follow.`
    expect(spokenLine(reply)).toBe(text)
    expect(condenseReply(reply)).toBe(text)
  })

  it('Read aloud includes all useful list details even when the message has a short authored summary', () => {
    const reply =
      '<!-- aria:speak {"text":"I coordinate your projects."} -->\nI coordinate work across your Ari projects.\n- **Build things** — create a project and choose an agent.\n- **Run tasks in parallel** — work across different projects.\n- **Keep context** — reuse earlier sessions.\n- **Report back** — explain the results and questions.\n- **Research and inspect** — read code and references.\n```ts\nsecretCode()\n```\n| Private | Table |\n| --- | --- |\nWhat would you like to build?'
    const spoken = readableReply(reply)
    for (const detail of [
      'choose an agent',
      'different projects',
      'reuse earlier sessions',
      'results and questions',
      'read code and references',
      'What would you like to build?',
    ])
      expect(spoken).toContain(detail)
    expect(spoken).not.toContain('secretCode')
    expect(spoken).not.toContain('Private')
    expect(spoken).not.toContain('aria:speak')
    expect(condenseReply(reply)).toBe('I coordinate your projects.')
  })

  it('preserves the direct question when a long fallback explanation reaches its speech limit', () => {
    const question = 'Would you like me to explain the remaining details?'
    const reply = `${'The project has several useful features and choices '.repeat(100)}. ${question}`
    const spoken = condenseReply(reply)
    expect(sentences(spoken)).toHaveLength(2)
    expect(spoken.endsWith(question)).toBe(true)
  })
})
