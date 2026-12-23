import { describe, expect, it } from 'vitest'
import { deckCards, describeApproval, parseChoices } from './requests'

const approval = (approvalId: string, toolName: string, args: unknown) => ({
  approvalId,
  toolName,
  summaryJson: JSON.stringify(args),
  options: [],
})

describe('describeApproval', () => {
  it('asks about a command and keeps it whole, with the agent’s reason', () => {
    expect(
      describeApproval(approval('a', 'Bash', { command: 'pnpm test', description: 'Run tests' })),
    ).toEqual({ question: 'Run this command?', subject: 'pnpm test', reason: 'Run tests' })
  })
  it('asks about a file only for a tool known to edit', () => {
    expect(describeApproval(approval('a', 'Edit', { file_path: 'a.ts' })).question).toBe(
      'Edit this file?',
    )
    expect(describeApproval(approval('a', 'edit_history', { path: 'a.ts' })).question).toBe(
      'Allow edit history?',
    )
  })
})

describe('deckCards', () => {
  const item = {
    sessionId: 's1',
    projectId: 'p',
    title: 'Fix pairing',
    status: 'waiting-approval' as const,
    updatedAt: 1,
    seq: 1,
    pendingApprovals: [approval('a', 'Bash', {}), approval('b', 'Bash', {})],
    pendingInputs: [{ inputId: 'q', prompt: 'Which branch?', choicesJson: null }],
    error: null,
  }
  it('gives each request its own card', () => {
    expect(deckCards([item]).map((card) => card.id)).toEqual(['a', 'b', 'q'])
  })
  it('leaves out what was just answered', () => {
    expect(deckCards([item], new Set(['a'])).map((card) => card.id)).toEqual(['b', 'q'])
  })
})

it('reads choices, and nothing from a malformed list', () => {
  expect(parseChoices('["Yes","No",3]')).toEqual(['Yes', 'No'])
  expect(parseChoices('{')).toEqual([])
})
