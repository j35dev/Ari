import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { appendDictation, dictationSupported, startDictation, type Dictation } from './dictation'

/** Speaking into a field: what was typed stays, and what is heard is appended as it settles. */
export function useDictation({
  text,
  onText,
  onError,
}: {
  text: string
  onText: Dispatch<SetStateAction<string>>
  onError: (failure: string) => void
}): {
  supported: boolean
  listening: boolean
  toggle: () => void
  /** The words were sent: stop, and let nothing heard late refill the field. */
  finish: () => void
} {
  const [listening, setListening] = useState(false)
  const running = useRef<Dictation | null>(null)
  const hearing = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      running.current?.stop()
    }
  }, [])
  const toggle = (): void => {
    if (running.current !== null) {
      running.current.stop()
      return
    }
    const typed = text
    hearing.current = true
    try {
      running.current = startDictation({
        onText: (settled, tentative) => {
          if (hearing.current) onText(appendDictation(appendDictation(typed, settled), tentative))
        },
        onEnd: (failure) => {
          running.current = null
          if (!alive.current) return
          setListening(false)
          if (failure !== null) onError(failure)
        },
      })
      setListening(true)
    } catch (error) {
      onError(error instanceof Error ? error.message : 'This browser cannot dictate.')
    }
  }
  return {
    supported: dictationSupported(),
    listening,
    toggle,
    finish: () => {
      hearing.current = false
      running.current?.stop()
    },
  }
}
