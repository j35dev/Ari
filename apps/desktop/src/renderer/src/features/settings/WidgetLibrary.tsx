import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Switch } from '@ari/ui/switch'
import type { CustomWidget } from '@ari/contracts/widgets'
import { rpc } from '../../lib/rpc'
import { iconButton } from '../../lib/recipes'
import { adoptWidgets, useWidgets } from '../widgets'
import { SettingsRow } from './SettingsRow'
import { SETTINGS_HINT_CLASS, SettingsSection } from './SettingsSection'

const SLOT_LABEL: Record<CustomWidget['slot'], string> = {
  'sidebar-top': 'Top of the sidebar',
  'sidebar-bottom': 'Bottom of the sidebar',
  titlebar: 'Titlebar',
}

function about(widget: CustomWidget): string {
  const reach = widget.network.length
    ? `Connects to ${widget.network.join(', ')}.`
    : 'Does not use the network.'
  return [widget.description, `${SLOT_LABEL[widget.slot]}. ${reach}`].filter(Boolean).join(' ')
}

export function WidgetLibrary() {
  const widgets = useWidgets()
  const [notice, setNotice] = useState<string | null>(null)
  const change = (request: Promise<unknown>) => {
    setNotice(null)
    void request.then(adoptWidgets, (error: unknown) =>
      setNotice(error instanceof Error ? error.message : 'Could not change the widget.'),
    )
  }
  return (
    <SettingsSection
      title="Your widgets"
      description="Small live panels your agent builds into this window. Each runs sealed off from Ari and your files."
      bare={widgets.length === 0}
    >
      {widgets.length === 0 ? (
        <p className={SETTINGS_HINT_CLASS}>
          In a chat, try <code className="text-fg">/ari widget weather for Kuala Lumpur</code> or{' '}
          <code className="text-fg">/ari widget my recent GitHub activity</code>.
        </p>
      ) : (
        widgets.map((widget) => (
          <SettingsRow key={widget.id} label={widget.name} hint={about(widget)}>
            <Switch
              checked={widget.enabled}
              onCheckedChange={(enabled) =>
                change(rpc.invoke('widget.setEnabled', { id: widget.id, enabled }))
              }
              aria-label={`Show ${widget.name}`}
            />
            <button
              type="button"
              className={iconButton}
              aria-label={`Remove ${widget.name}`}
              onClick={() => change(rpc.invoke('widget.remove', { id: widget.id }))}
            >
              <Trash2 size={14} />
            </button>
          </SettingsRow>
        ))
      )}
      {notice && (
        <p role="status" className="mt-3 break-words text-[13px] text-fg-muted">
          {notice}
        </p>
      )}
    </SettingsSection>
  )
}
