import { useEffect, useState } from 'react'

/** Longer than a double tap, shorter than reading the question. */
const ARM_MS = 450

/**
 * Whether a request that has just come up may be answered yet. It appears
 * under a thumb that was busy with something else, and a tap already on its
 * way must not say yes to it.
 */
export function useArmed(requestId: string | undefined): boolean {
  const [armed, setArmed] = useState<string | undefined>(undefined)
  useEffect(() => {
    const arm = setTimeout(() => setArmed(requestId), ARM_MS)
    return () => clearTimeout(arm)
  }, [requestId])
  return requestId !== undefined && armed === requestId
}
