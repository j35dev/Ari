import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { TurnErrorBanner } from './TurnErrorBanner'

afterEach(cleanup)

const AUTH_ERROR =
  'AuthError: claude is not authenticated yet — run its login flow once in a terminal, then retry'

describe('TurnErrorBanner resume', () => {
})

describe('TurnErrorBanner', () => {
  it('shows a short timeout and keeps legacy adapter timings behind Details', async () => {
    const user = userEvent.setup()
    const message =
      'claude (ACP adapter @agentclientprotocol/claude-agent-acp@0.90.0) went silent for 1200s mid-session/prompt — the agent may be wedged or waiting for login\n[session/create] sessionId=internal phase=modes durationMs=1 totalMs=1921'
    render(
      <TurnErrorBanner
        message={message}
        canRetry
        retryDisabled={false}
        onRetry={() => {}}
        onDismiss={() => {}}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Turn failed — Agent timed out. The agent stopped responding. Retry to reconnect.',
    )
    expect(
      screen.queryByText(/session\/create|claude-agent-acp|waiting for login/),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Toggle error details' }))
    expect(
      screen.getByText(
        (_text, element) => element?.tagName === 'PRE' && element.textContent === message,
      ),
    ).toBeInTheDocument()
  })

  it('shows the classified headline, friendly message, and hint', () => {
    render(
      <TurnErrorBanner
        message={AUTH_ERROR}
        canRetry
        retryDisabled={false}
        onRetry={() => {}}
        onDismiss={() => {}}
      />,
    )

    expect(screen.getByText(/Authentication required/)).toBeInTheDocument()
    expect(screen.getByText(/claude is not authenticated yet/)).toBeInTheDocument()
    expect(
      screen.getByText('Run the agent’s login flow once in a terminal, then retry.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry last message' })).toBeInTheDocument()
  })

  it('keeps the raw error behind the details disclosure', async () => {
    const user = userEvent.setup()
    render(
      <TurnErrorBanner
        message={AUTH_ERROR}
        canRetry={false}
        retryDisabled={false}
        onRetry={() => {}}
        onDismiss={() => {}}
      />,
    )

    // Raw text is hidden until asked; the leaked class prefix stays verbatim.
    expect(screen.queryByText(/AuthError: claude/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Toggle error details' }))
    expect(screen.getByText(/AuthError: claude/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry last message' })).not.toBeInTheDocument()
  })

  it('does not repeat the headline when no family is recognised', () => {
    render(
      <TurnErrorBanner
        message="model returned an empty response (3 attempts)"
        canRetry={false}
        retryDisabled={false}
        onRetry={() => {}}
        onDismiss={() => {}}
      />,
    )

    expect(screen.getByText('Turn failed —')).toBeInTheDocument()
    expect(screen.queryByText(/Turn failed — Turn failed/)).not.toBeInTheDocument()
    expect(screen.getByText(/empty response \(3 attempts\)/)).toBeInTheDocument()
  })
})
