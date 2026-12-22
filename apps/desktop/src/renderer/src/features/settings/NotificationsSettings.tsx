import { createLogger } from '@ari/shared/logger'
import { Switch } from '@ari/ui/switch'
import { Play } from 'lucide-react'
import { playSettleSound, type SettleSoundKind } from '../moment'
import { textButton } from '../../lib/recipes'
import { SettingsPage } from './SettingsPage'
import { SettingsRow } from './SettingsRow'
import { SettingsSection } from './SettingsSection'
import { useEngineSettings } from './useEngineSettings'

const log = createLogger('settings:notifications')

const CUES: { kind: SettleSoundKind; label: string }[] = [
  { kind: 'complete', label: 'Done' },
  { kind: 'attention', label: 'Needs you' },
  { kind: 'error', label: 'Failed' },
]

/**
 * Notification settings: how a turn settling reaches the user. The chime is
 * synthesized in the moment feature (`settle-sound.ts`) and the desktop
 * notification is raised by the main process; this page only owns the
 * persisted preferences.
 */
export function NotificationsSettings() {
  const { settings, update } = useEngineSettings()
  const settleSound = settings?.notifications.settleSound ?? true
  const desktop = settings?.notifications.desktop ?? true
  const discordPresence = settings?.notifications.discordPresence ?? true

  const handleSettleSoundChange = (checked: boolean) => {
    void update({ notifications: { settleSound: checked } }).catch((error: unknown) => {
      log.warn('failed to persist settle sound preference', { error })
    })
  }

  const handleDesktopChange = (checked: boolean) => {
    void update({ notifications: { desktop: checked } }).catch((error: unknown) => {
      log.warn('failed to persist desktop notification preference', { error })
    })
  }

  const handleDiscordPresenceChange = (checked: boolean) => {
    void update({ notifications: { discordPresence: checked } }).catch((error: unknown) => {
      log.warn('failed to persist discord status preference', { error })
    })
  }

  return (
    <SettingsPage
      title="Notifications"
      description="How Ari signals that a turn finished, and what others see."
    >
      <SettingsSection title="Turn alerts">
        <SettingsRow label="Sounds" hint="A short cue when a turn is done, needs you, or fails.">
          <Switch
            checked={settleSound}
            onCheckedChange={handleSettleSoundChange}
            aria-label="Sounds"
          />
        </SettingsRow>
        <SettingsRow label="Listen" hint="Hear each one, whether or not sounds are on.">
          <div className="flex items-center gap-1">
            {CUES.map((cue) => (
              <button
                key={cue.kind}
                type="button"
                aria-label={`Play the ${cue.label} sound`}
                onClick={() => playSettleSound(cue.kind)}
                className={textButton}
              >
                <Play size={12} strokeWidth={0} fill="currentColor" aria-hidden />
                {cue.label}
              </button>
            ))}
          </div>
        </SettingsRow>
        <SettingsRow
          label="Desktop notifications"
          hint="While Ari is in the background, notify when any session finishes, fails, or is waiting on you. Click one to open that session."
        >
          <Switch
            checked={desktop}
            onCheckedChange={handleDesktopChange}
            aria-label="Desktop notifications"
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Presence">
        <SettingsRow
          label="Discord status"
          hint="Show “Playing Ari” on your Discord profile, with how long Ari has been open and how many agents are running. Needs the Discord desktop app."
        >
          <Switch
            checked={discordPresence}
            onCheckedChange={handleDiscordPresenceChange}
            aria-label="Discord status"
          />
        </SettingsRow>
      </SettingsSection>
    </SettingsPage>
  )
}
