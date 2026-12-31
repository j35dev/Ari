import { useEffect, useState } from 'react'
import type { RemoteEffortOption } from '@ari/contracts/remote'
import { useApp } from './app-state'
import { effortChoices } from './session-controls'

/**
 * The effort levels of a model: the ones its provider lists at once, then the
 * model's own when the computer answers. Asked only while a menu shows them.
 */
export function useEffortLevels(
  driverKind: string,
  modelId: string,
  asking: boolean,
): readonly RemoteEffortOption[] {
  const app = useApp()
  const { session } = app
  const [answers, setAnswers] = useState<ReadonlyMap<string, RemoteEffortOption[]>>(new Map())
  const about = JSON.stringify([driverKind, modelId])
  const reported = effortChoices(app.catalog, driverKind, modelId)
  useEffect(() => {
    if (!asking || session === null || !session.supports('models.efforts')) return
    let cancelled = false
    void session
      .query<{ efforts: RemoteEffortOption[] }>('models.efforts', {
        driverKind,
        ...(modelId ? { modelId } : {}),
      })
      .then((result) => {
        if (!cancelled && result.efforts.length > 0)
          setAnswers((held) => new Map(held).set(about, result.efforts))
      })
      // The provider's own list is already showing; a failed lookup changes nothing.
      .catch((error: unknown) => console.warn('Could not read this model’s effort levels', error))
    return () => {
      cancelled = true
    }
  }, [asking, session, driverKind, modelId, about])
  return reported === null ? [] : (answers.get(about) ?? reported)
}
