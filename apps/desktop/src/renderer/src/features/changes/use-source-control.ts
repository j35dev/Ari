import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  GitComparison,
  GitScope,
  GitReviewManifest,
  GitSummary,
  SourceControlContext,
  SourceControlError,
} from '@ari/contracts/rpc'
import { createLogger } from '@ari/shared/logger'
import { toolWireScope, useToolSessionClient } from '../terminal/tool-session-client'

const log = createLogger('ui:source-control')
interface State {
  key: string
  context: SourceControlContext | null
  summary: GitSummary | null
  manifest: GitReviewManifest | null
  error: string | null
  errorCode: SourceControlError['code'] | null
  watchError: string | null
  loading: boolean
}
const empty = (key: string): State => ({
  key,
  context: null,
  summary: null,
  manifest: null,
  error: null,
  errorCode: null,
  watchError: null,
  loading: false,
})

/**
 * Single-flight, visibility-scoped reads; coalesce changes and ignore obsolete scope/selection replies.
 * While `hidden` nothing is read: the last reply stays, and being shown again refreshes it.
 */
export function useSourceControl(
  scope: GitScope | null,
  comparison: GitComparison | 'summary' | null,
  hidden = false,
) {
  const rpc = useToolSessionClient(scope?.sessionId)
  const wireScope = scope ? toolWireScope(rpc, scope) : null
  const scopeKey = JSON.stringify(scope)
  const comparisonKey = JSON.stringify(comparison)
  const key = `${rpc.viewKey}:${rpc.authorizationEpoch}:${rpc.availability}:${scopeKey}:${comparisonKey}`
  const [state, setState] = useState<State>(() => empty(key))
  const reload = useRef<() => void>(() => undefined)
  const refresh = useCallback(() => reload.current(), [])
  const hiddenRef = useRef(hidden)
  const visibility = useRef<() => void>(() => undefined)
  // Ahead of the reading effect, so a first mount or a new scope reads once, not twice.
  useEffect(() => {
    hiddenRef.current = hidden
    visibility.current()
  }, [hidden])
  useEffect(() => {
    if (!wireScope) return
    let closed = false
    let pending = false
    let dirty = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let ids: string[] = []
    const update = (patch: Partial<State>): void => {
      if (!closed)
        setState((current) => ({ ...(current.key === key ? current : empty(key)), ...patch, key }))
    }
    const cancel = (): void => {
      for (const requestId of ids)
        void rpc
          .invoke('scm.cancel', { requestId })
          .catch((error: unknown) => log.warn('Read cancellation failed', { error: String(error) }))
      ids = []
    }
    const load = async (): Promise<void> => {
      if (closed || hiddenRef.current) return
      if (pending) {
        dirty = true
        return
      }
      pending = true
      update({ loading: true, error: null, errorCode: null })
      const own = (ids =
        comparison === 'summary'
          ? [crypto.randomUUID()]
          : [crypto.randomUUID(), crypto.randomUUID()])
      // A cancelled read answers with an error; what was last known outlives it.
      const settle = (patch: Partial<State>): void => {
        if (ids === own) update(patch)
      }
      try {
        if (comparison === 'summary') {
          const result = await rpc.invoke('scm.summary', { ...wireScope, requestId: own[0] })
          settle({
            summary: result.ok ? result.value : null,
            error: result.ok ? null : result.error.message,
            errorCode: result.ok ? null : result.error.code,
            loading: false,
          })
        } else {
          const [context, manifest] = await Promise.all([
            rpc.invoke('scm.status', { ...wireScope, requestId: own[0] }),
            comparison
              ? rpc.invoke('scm.review', { ...wireScope, comparison, requestId: own[1] })
              : Promise.resolve(null),
          ])
          const failure = !context.ok
            ? context.error
            : manifest && !manifest.ok
              ? manifest.error
              : null
          settle({
            context: context.ok ? context.value : null,
            manifest: manifest?.ok ? manifest.value : null,
            error: failure?.message ?? null,
            errorCode: failure?.code ?? null,
            loading: false,
          })
        }
      } catch (error) {
        log.warn('Source-control read failed', { error: String(error) })
        settle({
          context: null,
          summary: null,
          manifest: null,
          error: 'Could not read this worktree. Refresh to retry.',
          loading: false,
        })
      } finally {
        pending = false
        ids = []
        if (dirty && !closed) {
          dirty = false
          timer = setTimeout(() => {
            timer = undefined
            void load()
          }, 300)
        }
      }
    }
    const invalidate = (): void => {
      if (document.hidden || hiddenRef.current || timer) return
      timer = setTimeout(() => {
        timer = undefined
        void load()
      }, 300)
    }
    const subscribe = () =>
      rpc.subscribe('scm.changed', wireScope, (payload) => {
        const error =
          typeof payload === 'object' && payload !== null && 'error' in payload
            ? payload.error
            : null
        if (typeof error === 'string') update({ watchError: error })
        else invalidate()
      })
    let off = subscribe()
    const manual = (): void => {
      off()
      off = subscribe()
      update({ watchError: null })
      void load()
    }
    reload.current = manual
    // The subscription outlives hiding: ending it would restart the folder's watcher on every switch.
    const shown = (): void => {
      if (hiddenRef.current) cancel()
      else void load()
    }
    visibility.current = shown
    window.addEventListener('focus', invalidate)
    document.addEventListener('visibilitychange', invalidate)
    void load()
    return () => {
      closed = true
      off()
      clearTimeout(timer)
      window.removeEventListener('focus', invalidate)
      document.removeEventListener('visibilitychange', invalidate)
      if (reload.current === manual) reload.current = () => undefined
      if (visibility.current === shown) visibility.current = () => undefined
      cancel()
    }
  }, [scopeKey, comparisonKey, key, rpc])
  return { ...(scope && state.key === key ? state : { ...empty(key), loading: !!scope }), refresh }
}
