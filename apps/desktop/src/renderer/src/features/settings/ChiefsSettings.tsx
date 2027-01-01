import { useState } from 'react'
import { Switch } from '@ari/ui/switch'
import { SettingsPage } from './SettingsPage'
import { SettingsRow } from './SettingsRow'
import { SettingsCard } from './SettingsSection'
import { useEngineSettings } from './useEngineSettings'

export function ChiefsSettings() {
  const { settings, update } = useEngineSettings()
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  return (
    <SettingsPage id="settings-chiefs" title="Chiefs" description="One named lead per project.">
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <SettingsCard>
        <SettingsRow
          label="Turn on Chiefs"
          hint="Turning this off hides Chiefs. Nothing is deleted."
        >
          <Switch
            aria-label="Turn on Chiefs"
            checked={settings?.chiefs.enabled ?? true}
            disabled={!settings || pending}
            onCheckedChange={(enabled) => {
              setPending(true)
              setError(null)
              void update({ chiefs: { enabled } })
                .catch((reason: unknown) =>
                  setError(reason instanceof Error ? reason.message : String(reason)),
                )
                .finally(() => setPending(false))
            }}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsPage>
  )
}
