import { useMemo, type ReactNode } from 'react'
import QRCode from 'qrcode'
import { createLogger } from '@ari/shared/logger'
import { cx } from '../../lib/recipes'

const log = createLogger('settings:remote')

/** Every address Ari shows fits this version, so the corners never move. */
const VERSION = 7
const SIZE = 17 + 4 * VERSION
const QUIET = 3
const BANDS = 16

interface Code {
  size: number
  bands: string[]
}

/** The modules between the corners, in diagonal bands so they can arrive in order. */
function draw(url: string): Code | null {
  try {
    let code
    try {
      code = QRCode.create(url, { version: VERSION, errorCorrectionLevel: 'M' })
    } catch {
      code = QRCode.create(url, { errorCorrectionLevel: 'M' })
    }
    const { size } = code.modules
    const bands = Array.from({ length: BANDS }, () => '')
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        if (code.modules.get(y, x) === 0 || isCorner(x, y, size)) continue
        // Runs are drawn as one piece, so no seam shows between modules.
        let end = x + 1
        while (end < size && code.modules.get(y, end) !== 0 && !isCorner(end, y, size)) end++
        const band = Math.floor(((x + y) / (2 * size)) * BANDS)
        bands[band] += `M${x} ${y}h${end - x}v1h${x - end}z`
        x = end - 1
      }
    return { size, bands }
  } catch (error) {
    log.warn('could not draw the code', { error: String(error) })
    return null
  }
}

function isCorner(x: number, y: number, size: number): boolean {
  return (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7)
}

const corner = (x: number, y: number) =>
  `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`

/**
 * The square the phone's camera is pointed at. Without a url it holds the
 * place with the code's three corners, or shows what belongs there instead.
 */
export function CodeTile({ url, children }: { url: string | null; children?: ReactNode }) {
  const code = useMemo(() => (url === null ? null : draw(url)), [url])
  const size = code?.size ?? SIZE
  if (url !== null && code === null)
    return (
      <p
        role="alert"
        className="flex size-56 shrink-0 items-center text-[13px] leading-5 text-fg-muted"
      >
        The code could not be drawn. Copy the link and open it on your phone.
      </p>
    )
  return (
    <div
      className={cx(
        'ari-code-tile size-56 shrink-0 rounded-xl border border-border',
        // Holding the place is only worth the room beside the words, not under them.
        code === null && children === undefined && 'hidden @[512px]:block',
      )}
      data-ready={code === null ? undefined : ''}
    >
      {children === undefined ? (
        <svg
          viewBox={`${-QUIET} ${-QUIET} ${size + 2 * QUIET} ${size + 2 * QUIET}`}
          className="size-full"
          fill="currentColor"
          shapeRendering="crispEdges"
          {...(code === null
            ? { 'aria-hidden': true }
            : { role: 'img', 'aria-label': 'Code for your phone’s camera' })}
        >
          <path fillRule="evenodd" d={corner(0, 0) + corner(size - 7, 0) + corner(0, size - 7)} />
          {code?.bands.map((path, band) => (
            <path
              key={`${url}:${band}`}
              d={path}
              className="ari-code-band"
              style={{ '--ari-band': band } as React.CSSProperties}
            />
          ))}
        </svg>
      ) : (
        <div className="ari-enter-fade flex size-full flex-col items-center justify-center">
          {children}
        </div>
      )}
    </div>
  )
}
