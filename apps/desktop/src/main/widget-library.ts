import { z } from 'zod'
import {
  customWidgetLibrarySchema,
  customWidgetSchema,
  weatherWidgetExample,
  widgetAuthoringGuide,
  widgetColorRoles,
  widgetSlots,
  type CustomWidget,
  type WidgetLibraryEvent,
} from '@ari/contracts/widgets'
import type { SettingsStore } from '@ari/engine/settings'

/** All writers share this queue; settings writes remain atomic. */
export class WidgetLibrary {
  #jobs: Promise<unknown> = Promise.resolve()
  constructor(
    private settings: SettingsStore,
    private publish: (event: WidgetLibraryEvent) => void,
  ) {}
  list(): WidgetLibraryEvent {
    return { widgets: this.settings.current.appearance.widgets ?? [] }
  }
  find(id: string): CustomWidget | undefined {
    return this.list().widgets.find((widget) => widget.id === id)
  }
  schema() {
    return {
      schema: z.toJSONSchema(customWidgetSchema),
      guide: widgetAuthoringGuide,
      slots: widgetSlots,
      themeVariables: [
        ...widgetColorRoles.map((role) => `--ari-${role}`),
        '--ari-font',
        '--ari-font-mono',
      ],
      example: weatherWidgetExample,
    }
  }
  validate(widget: unknown) {
    return { valid: true as const, widget: customWidgetSchema.parse(widget) }
  }
  #save(next: (current: CustomWidget[]) => CustomWidget[]): Promise<WidgetLibraryEvent> {
    const job = this.#jobs.then(async () => {
      const widgets = customWidgetLibrarySchema.parse(next(this.list().widgets))
      await this.settings.update({ appearance: { widgets } })
      const event = { widgets }
      this.publish(event)
      return event
    })
    this.#jobs = job.catch(() => undefined)
    return job
  }
  /** Adds the widget, or replaces the one with the same ID where it already sits. */
  install(widget: unknown): Promise<WidgetLibraryEvent> {
    const parsed = customWidgetSchema.parse(widget)
    return this.#save((current) =>
      current.some((entry) => entry.id === parsed.id)
        ? current.map((entry) => (entry.id === parsed.id ? parsed : entry))
        : [...current, parsed],
    )
  }
  setEnabled(id: string, enabled: boolean): Promise<WidgetLibraryEvent> {
    return this.#save((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, enabled } : entry)),
    )
  }
  remove(id: string): Promise<WidgetLibraryEvent> {
    return this.#save((current) => current.filter((entry) => entry.id !== id))
  }
}
