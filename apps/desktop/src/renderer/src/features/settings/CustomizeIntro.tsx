import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { iconButton } from '../../lib/recipes'
import { SettingsRow } from './SettingsRow'
import { SettingsSection } from './SettingsSection'

const EXAMPLES = [
  { ask: 'neon cyan with sharp corners', gives: 'A theme: colors, fonts and wallpaper.' },
  { ask: 'show the weather in Kuala Lumpur', gives: 'A widget: a small live panel.' },
  {
    ask: 'move the sidebar to the right and turn chats into tabs',
    gives: 'A frontend: a new layout, new views, or a full redesign.',
  },
] as const

/** The one command behind the three libraries below it. */
export function CustomizeIntro() {
  const [copied, setCopied] = useState<string | null>(null)
  return (
    <SettingsSection
      title="Customize with an agent"
      description="Type /ari customize in any chat and say what you want. Your agent builds it, checks it and shows it to you."
    >
      {EXAMPLES.map(({ ask, gives }) => {
        const command = `/ari customize ${ask}`
        return (
          <SettingsRow
            key={ask}
            label={<code className="break-words text-[13px] font-normal">{command}</code>}
            hint={gives}
          >
            <button
              type="button"
              className={iconButton}
              aria-label={`Copy ${command}`}
              onClick={() =>
                void navigator.clipboard.writeText(command).then(
                  () => setCopied(ask),
                  () => undefined,
                )
              }
            >
              {copied === ask ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </SettingsRow>
        )
      })}
    </SettingsSection>
  )
}
