import { useEffect, useMemo, useRef, useState } from 'react'
import type { TerminalDataFrame } from '@ari/contracts/rpc'
import { outlineButton } from '../../lib/recipes'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { findTerminalTab } from './terminal-dock'
import { useToolSessionClient } from './tool-session-client'
import { createTerminalSessionAdapter } from './terminal-session-adapter'
import { bindTerminalClipboard } from './terminal-clipboard'

function readToken(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value.length > 0 ? value : fallback
}

/** Used when the mono token is missing, and as the round trip that re-measures. */
const FALLBACK_FONT = "'Cascadia Code', ui-monospace, monospace"
const FONT_SIZE = 13
/** xterm defaults to 1.0, which reads as one solid block of text. */
const LINE_HEIGHT = 1.3

/**
 * One live xterm bound to a pty session in the main process. `terminal.create`
 * is idempotent in the main process (an existing session is reused and its
 * scrollback replays through the subscription), so remounts never lose output.
 */
export function TerminalPane({
  terminalId,
  cwd,
  initialCommand,
  attachOnly = false,
  active,
  onError,
  onRestart,
  restartDisabled = false,
}: {
  terminalId: string
  cwd: string | null
  /** First command written into the shell after spawn (presets, run scripts). */
  initialCommand?: string
  /** Attach to a host-created setup terminal; never starts or repeats its login command. */
  attachOnly?: boolean
  /** Focused pane: steals xterm focus without re-creating anything. */
  active: boolean
  /** Receives the `terminal.create` rejection message so the dock can offer a retry. */
  onError?: (message: string) => void
  onRestart?: () => void
  restartDisabled?: boolean
}) {
  const owner = findTerminalTab(terminalId)?.owner
  const scopeKey =
    owner?.kind === 'remote'
      ? JSON.stringify([owner.machineId, owner.sessionId])
      : terminalId.startsWith('rterm_')
        ? '["invalid"]'
        : undefined
  const sessionClient = useToolSessionClient(scopeKey)
  const rpc = useMemo(
    () => createTerminalSessionAdapter(sessionClient),
    [sessionClient, sessionClient.authorizationEpoch, sessionClient.availability],
  )
  const remote = sessionClient.scope.kind === 'remote' || terminalId.startsWith('rterm_')
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const [issue, setIssue] = useState<string | null>(null)
  // Kept out of the spawn effect's deps: reporting a failure must not respawn the pty.
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  useEffect(() => {
    const reportIssue = (message: string): void => {
      setIssue(message)
      onErrorRef.current?.(message)
    }
    if (remote && rpc.readOnly) {
      reportIssue('Reconnect this terminal to its owning machine.')
      return
    }
    if (remote && initialCommand) {
      reportIssue('Launch presets are unavailable remotely. Use the host shell directly.')
      return
    }
    setIssue(null)
    const host = hostRef.current
    if (!host) return

    // xterm sizes the character cell by assigning `ctx.font` on an offscreen
    // canvas, and canvas cannot resolve CSS custom properties: a `var(...)`
    // font family is rejected outright, leaving the grid measured against
    // 10px sans-serif while the rows render in the real font. Resolve it here.
    const fontFamily = readToken('--ari-font-mono', FALLBACK_FONT)
    const fontSize = FONT_SIZE

    const term = new Terminal({
      fontFamily,
      fontSize,
      lineHeight: LINE_HEIGHT,
      fontWeight: 400,
      fontWeightBold: 600,
      cursorBlink: true,
      allowProposedApi: true,
      theme: {
        background: readToken('--ari-bg', '#0b0b0e'),
        foreground: readToken('--ari-fg', '#e6e6ea'),
        cursor: readToken('--ari-accent', '#7c6cf0'),
        selectionBackground: readToken('--ari-accent-subtle', '#333'),
        black: readToken('--ari-surface-2', '#222'),
        green: readToken('--ari-success', '#4ade80'),
        red: readToken('--ari-danger', '#f87171'),
        yellow: readToken('--ari-warning', '#facc15'),
        blue: readToken('--ari-info', '#60a5fa'),
      },
    })
    termRef.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    const fitAndResize = (): void => {
      try {
        fit.fit()
        void rpc
          .invoke('terminal.resize', { id: terminalId, cols: term.cols, rows: term.rows })
          .catch(() => undefined)
      } catch {
        // A hidden pane can have a zero-size box; its resize observer retries.
      }
    }
    const disposeClipboard = bindTerminalClipboard(term, (message) => {
      term.writeln(`\r\n[${message}]`)
    })
    try {
      fit.fit()
    } catch {
      // fitting before layout can fail; the resize observer retries
    }

    // The bundled mono webfont may still be loading when a rail opens, and the
    // cell is only measured once. Only an option *change* re-runs that
    // measurement, hence the round trip through the fallback family.
    const warmFont = (family: string, size: number): void => {
      try {
        void document.fonts
          .load(`${size}px ${family}`)
          .then(() => {
            if (
              termRef.current !== term ||
              term.options.fontFamily !== family ||
              term.options.fontSize !== size ||
              family === FALLBACK_FONT
            )
              return
            term.options.fontFamily = FALLBACK_FONT
            term.options.fontFamily = family
            fitAndResize()
          })
          .catch(() => undefined)
      } catch {
        // no FontFaceSet (jsdom): the first measurement stands
      }
    }
    warmFont(fontFamily, fontSize)

    // Update font metrics in place so choosing a new face never restarts a shell.
    const fontObserver = new MutationObserver(() => {
      term.options.theme = {
        ...term.options.theme,
        background: readToken('--ari-bg', '#0b0b0e'),
        foreground: readToken('--ari-fg', '#e6e6ea'),
        cursor: readToken('--ari-accent', '#7c6cf0'),
        selectionBackground: readToken('--ari-accent-subtle', '#333'),
        black: readToken('--ari-surface-2', '#222'),
        green: readToken('--ari-success', '#4ade80'),
        red: readToken('--ari-danger', '#f87171'),
        yellow: readToken('--ari-warning', '#facc15'),
        blue: readToken('--ari-info', '#60a5fa'),
      }
      const family = readToken('--ari-font-mono', FALLBACK_FONT)
      const size = FONT_SIZE
      if (term.options.fontFamily === family && term.options.fontSize === size) return
      term.options.fontFamily = family
      term.options.fontSize = size
      fitAndResize()
      warmFont(family, size)
    })
    fontObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'data-ari-theme', 'data-ari-custom-theme'],
    })

    let exited = false
    let replaying = 0
    const attachOutput = () =>
      rpc.subscribe('terminal.data', { id: terminalId }, (payload) => {
        const frame = payload as TerminalDataFrame & { reset?: boolean; error?: string }
        if (frame.id !== terminalId) return
        if (frame.reset) term.reset()
        if (frame.replay && frame.data.length > 0) {
          // Parsing history can produce cursor or device replies meant for the original stream.
          replaying++
          term.write(frame.data, () => {
            replaying--
          })
        } else {
          term.write(frame.data)
        }
        if (frame.error || (frame.exited && !exited)) {
          exited = frame.exited === true
          term.options.disableStdin = true
          const message = frame.error ?? (attachOnly ? 'Sign-in command exited.' : 'Shell exited.')
          term.writeln(`\r\n[${message}]`)
          if (frame.error) reportIssue(message)
          else setIssue(message)
        }
      })
    let dataSub = remote || attachOnly ? attachOutput() : undefined

    // A rejected create used to vanish into `.catch(() => undefined)`, leaving
    // a blank xterm with a blinking cursor and no way to tell it had failed.
    if (!attachOnly)
      void rpc
        .invoke('terminal.create', { id: terminalId, cwd })
        .then(async (result) => {
          if (!remote && termRef.current === term) dataSub = attachOutput()
          if (!remote && initialCommand && result.created) {
            await rpc.invoke('terminal.write', { id: terminalId, data: `${initialCommand}\r` })
          }
          if (termRef.current !== term) return
          if (remote) {
            await rpc.invoke('terminal.resize', {
              id: terminalId,
              cols: term.cols,
              rows: term.rows,
            })
          } else {
            fitAndResize()
          }
        })
        .catch((error: unknown) => {
          if (termRef.current !== term) return
          const message = error instanceof Error ? error.message : String(error)
          term.options.disableStdin = true
          term.writeln(`\r\n[Terminal failed to start: ${message}]`)
          reportIssue(message)
        })
    const inputSub = term.onData((data) => {
      if (replaying > 0) return
      void rpc.invoke('terminal.write', { id: terminalId, data }).catch((error: unknown) => {
        if (!remote || termRef.current !== term) return
        term.options.disableStdin = true
        const message =
          error instanceof Error ? error.message : 'The terminal action could not be confirmed.'
        term.writeln(`\r\n[${message}]`)
        reportIssue(message)
      })
    })

    const observer = new ResizeObserver(fitAndResize)
    observer.observe(host)
    void rpc
      .invoke('terminal.resize', { id: terminalId, cols: term.cols, rows: term.rows })
      .catch(() => undefined)

    return () => {
      termRef.current = null
      observer.disconnect()
      fontObserver.disconnect()
      dataSub?.()
      inputSub.dispose()
      disposeClipboard()
      term.dispose()
    }
    // initialCommand is consumed once at spawn; excluding it from these deps
    // keeps the pty alive across re-renders.
  }, [terminalId, cwd, attachOnly, rpc, remote])

  // Focus follows pane activation without re-creating anything.
  useEffect(() => {
    if (active) termRef.current?.focus()
  }, [active])

  return (
    <div data-ari-part="terminal" className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {issue !== null && onRestart !== undefined ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-[13px]">
          <span role="status" className="min-w-0 flex-1 truncate text-fg-muted" title={issue}>
            {issue}
          </span>
          <button
            type="button"
            className={outlineButton}
            onClick={onRestart}
            disabled={restartDisabled}
          >
            Restart terminal
          </button>
        </div>
      ) : null}
      <div ref={hostRef} className="min-h-0 w-full flex-1 overflow-hidden p-2.5" />
    </div>
  )
}
