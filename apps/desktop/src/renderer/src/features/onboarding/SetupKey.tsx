import { useEffect, useRef, useState, type Ref } from 'react'
import { Input } from '@ari/ui/input'
import { createLogger } from '@ari/shared/logger'
import { rpc } from '../../lib/rpc'
import { KEY_COMPANIES, companyOfKey, connectCompany, type KeyCompanyId } from './setup-key'
import { PrimaryAction, StepTitle } from './SetupParts'

const log = createLogger('onboarding:key')

/** Long enough to be a key that simply does not say whose it is. */
const KEY_LENGTH = 20

/** One field: the key itself says which company it belongs to. */
export function SetupKey({
  onConnected,
  headingRef,
  primaryRef,
}: {
  onConnected: () => void
  headingRef: Ref<HTMLHeadingElement>
  primaryRef: Ref<HTMLButtonElement>
}) {
  const [key, setKey] = useState('')
  const [chosen, setChosen] = useState<KeyCompanyId | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const known = companyOfKey(key)
  const unclear = known === null && key.trim().length >= KEY_LENGTH
  const company = known ?? (unclear ? (KEY_COMPANIES.find((c) => c.id === chosen) ?? null) : null)

  const connect = async (): Promise<void> => {
    if (checking || company === null) return
    setChecking(true)
    setError(null)
    try {
      const problem = await connectCompany(company, key.trim())
      if (!alive.current) return
      if (problem === null) onConnected()
      else setError(problem)
    } catch (failure) {
      log.warn('key setup failed', failure)
      if (alive.current) setError('Ari couldn’t save this key. Try again.')
    } finally {
      if (alive.current) setChecking(false)
    }
  }

  return (
    <>
      <StepTitle
        ref={headingRef}
        lead="It’s the long code a company gives you to use its AI from other apps. Ari can tell whose it is."
      >
        Paste your API key
      </StepTitle>
      <div className="mt-7 w-full text-left">
        <Input
          type="password"
          aria-label="API key"
          placeholder="sk-…"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={key}
          invalid={error !== null}
          disabled={checking}
          className="h-10!"
          onChange={(event) => {
            setKey(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void connect()
            }
          }}
        />
        <div className="mt-2.5 min-h-[20px] text-[12.5px] leading-[18px]" aria-live="polite">
          {error !== null ? (
            <p role="alert" className="text-fg">
              {error}
            </p>
          ) : known !== null ? (
            <p className="text-fg-muted">
              This is a key from {known.name}. Ari keeps it encrypted on this computer.
            </p>
          ) : unclear ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-fg-muted">Who is it from?</span>
              {KEY_COMPANIES.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={chosen === entry.id}
                  onClick={() => setChosen(entry.id)}
                  className={`rounded-md px-2 py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring ${
                    chosen === entry.id
                      ? 'bg-fg/10 text-fg'
                      : 'text-fg-subtle hover:bg-fg/6 hover:text-fg'
                  }`}
                >
                  {entry.name}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-fg-subtle">
              Get one from{' '}
              {KEY_COMPANIES.map((entry, index) => (
                <span key={entry.id}>
                  {index > 0 && (index === KEY_COMPANIES.length - 1 ? ' or ' : ', ')}
                  <button
                    type="button"
                    className="rounded-sm text-fg-muted underline decoration-fg/25 underline-offset-[3px] transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                    onClick={() =>
                      void rpc
                        .invoke('shell.openUrl', { url: entry.keysUrl })
                        .catch((failure: unknown) => log.warn('could not open keys page', failure))
                    }
                  >
                    {entry.name}
                  </button>
                </span>
              ))}
              .
            </p>
          )}
        </div>
      </div>
      <div className="mt-6 w-full">
        <PrimaryAction
          ref={primaryRef}
          disabled={company === null || checking}
          onClick={() => void connect()}
        >
          {checking ? 'Checking the key…' : 'Start'}
        </PrimaryAction>
      </div>
    </>
  )
}
