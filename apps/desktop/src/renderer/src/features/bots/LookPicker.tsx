import type { ReactNode } from 'react'
import { BOT_HUES, BOT_SHAPES, BOT_STYLES, type BotLook } from '@ari/contracts/bots'
import { cx } from '../../lib/recipes'
import { BotAvatar, botTint } from '@ari/ui/bot-avatar'

const OPTION =
  'grid size-8 place-items-center rounded-[9px] border-[1.5px] border-transparent transition-colors hover:bg-fg/6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring aria-pressed:border-fg'
const SEGMENT =
  'inline-flex h-7 items-center rounded-md px-2.5 text-[13px] capitalize text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring aria-pressed:bg-bg aria-pressed:text-fg aria-pressed:shadow-1'

const COLOUR_NAMES = ['Blue', 'Orange', 'Pink', 'Green', 'Yellow', 'Cyan', 'Violet', 'Red'] as const

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
      <p className="text-sm font-medium text-fg">{label}</p>
      {children}
    </div>
  )
}

/** The shape and colour rows, which bots and Chiefs share. `face` draws one shape's choice. */
export function ShapeAndColour<Look extends Pick<BotLook, 'shape' | 'colour'>>({
  look,
  onChange,
  face,
}: {
  look: Look
  onChange: (look: Look) => void
  face: (shape: BotLook['shape']) => ReactNode
}) {
  return (
    <>
      <Row label="Shape">
        <div role="group" aria-label="Shape" className="flex flex-wrap items-center gap-[3px]">
          {BOT_SHAPES.map((shape) => (
            <button
              key={shape}
              type="button"
              aria-label={shape}
              aria-pressed={look.shape === shape}
              onClick={() => onChange({ ...look, shape })}
              className={OPTION}
            >
              {face(shape)}
            </button>
          ))}
        </div>
      </Row>
      <Row label="Colour">
        <div role="group" aria-label="Colour" className="flex flex-wrap items-center gap-[3px]">
          {BOT_HUES.map((hue, colour) => (
            <button
              key={hue}
              type="button"
              aria-label={COLOUR_NAMES[colour] ?? `Colour ${colour + 1}`}
              aria-pressed={look.colour === colour}
              onClick={() => onChange({ ...look, colour })}
              className={OPTION}
            >
              <span
                aria-hidden
                className="bot-tint bot-swatch size-[18px] rounded-full"
                style={botTint(colour)}
              />
            </button>
          ))}
        </div>
      </Row>
    </>
  )
}

/** A bot's look: any of ten shapes in any of eight colours and four styles. */
export function LookPicker({
  look,
  onChange,
}: {
  look: BotLook
  onChange: (look: BotLook) => void
}) {
  return (
    <div className="divide-y divide-border">
      <ShapeAndColour
        look={look}
        onChange={onChange}
        face={(shape) => (
          <BotAvatar look={{ shape, style: 'flat', colour: look.colour }} size={24} />
        )}
      />
      <Row label="Style">
        <div
          role="group"
          aria-label="Style"
          className="inline-flex rounded-lg bg-surface-2 p-[3px]"
        >
          {BOT_STYLES.map((style) => (
            <button
              key={style}
              type="button"
              aria-pressed={look.style === style}
              onClick={() => onChange({ ...look, style })}
              className={cx(SEGMENT)}
            >
              {style}
            </button>
          ))}
        </div>
      </Row>
    </div>
  )
}
