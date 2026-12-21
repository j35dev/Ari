import { describe, expect, it, vi } from 'vitest'
import type { ShipRepository } from '@ari/engine/git'
import { err, ok } from '@ari/shared/result'
import { cleanCommitMessage, COMMIT_SYSTEM_PROMPT, writeCommitMessage } from './commit-message'

const files = [
  { path: 'src/a.ts', kind: 'modified' },
  { path: 'src/new.ts', oldPath: 'src/old.ts', kind: 'renamed' },
]

function repository(
  run = vi.fn((args: string[]) => Promise.resolve(ok(args.includes('log') ? 'fix: One' : 'PATCH'))),
) {
  return {
    run,
    repo: {
      git: { run },
      status: () => Promise.resolve(ok({ branch: 'main', files })),
    } as unknown as ShipRepository,
  }
}

describe('cleanCommitMessage', () => {
  it('unwraps a fence and refuses an empty reply', () => {
    expect(cleanCommitMessage('```text\nfix: Thing\n\n- why\n```\n')).toBe('fix: Thing\n\n- why')
    expect(cleanCommitMessage(' \n')).toBeNull()
  })
})

describe('writeCommitMessage', () => {
  it('describes only the chosen files, with both names of a rename', async () => {
    const { repo, run } = repository()
    const complete = vi.fn(() => Promise.resolve('refactor: Rename the file'))
    expect(await writeCommitMessage(repo, ['src/new.ts'], complete)).toEqual(
      ok('refactor: Rename the file'),
    )
    const diff = run.mock.calls.map(([args]) => args).find((args) => args.includes('diff'))!
    expect(diff.slice(diff.indexOf('--') + 1)).toEqual(['src/old.ts', 'src/new.ts'])
    const [system, prompt] = complete.mock.calls[0] as unknown as [string, string]
    expect(system).toBe(COMMIT_SYSTEM_PROMPT)
    expect(prompt).toContain('fix: One')
    expect(prompt).toContain('PATCH')
    expect(prompt).not.toContain('src/a.ts')
  })

  it('still works before the first commit, when there is no HEAD to diff', async () => {
    const failing = vi.fn(() => Promise.resolve(err({ code: 'unavailable', message: 'no HEAD' })))
    const { repo } = repository(failing as never)
    const complete = vi.fn((_system: string, _prompt: string) => Promise.resolve('Initial commit'))
    expect(await writeCommitMessage(repo, undefined, complete)).toEqual(ok('Initial commit'))
    expect(complete.mock.calls[0]![1]).toContain('modified src/a.ts')
  })

  it('refuses an empty selection and explains a missing Claude Code', async () => {
    const { repo } = repository()
    const complete = vi.fn(() => Promise.reject(new Error('Claude Code is not available')))
    expect((await writeCommitMessage(repo, ['gone.ts'], complete)).ok).toBe(false)
    expect(complete).not.toHaveBeenCalled()
    const failed = await writeCommitMessage(repo, undefined, complete)
    expect(failed).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  })
})
