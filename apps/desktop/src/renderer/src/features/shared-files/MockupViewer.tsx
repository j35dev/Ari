import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Maximize2, Monitor, RotateCw, Smartphone, Tablet, type LucideIcon } from 'lucide-react'
import { MOCKUP_BYTES_MAX } from '@ari/contracts/widgets'
import { fileKindOf } from '@ari/ui/file-kinds'
import { Tabs } from '@ari/ui/tabs'
import type { MockupDevice, MockupSet } from '@ari/ui/visualization-markdown'
import { cx, iconButton, iconButtonActive } from '../../lib/recipes'
import { BROWSER_BAR, DEVICE_SHAPES, mockupUrl } from './mockup-devices'
import type { OpenedSharedFile } from './shared-file-store'
import { useSharedFile } from './use-shared-file'

const DEVICE_ICONS: Record<MockupDevice, LucideIcon> = {
  phone: Smartphone,
  tablet: Tablet,
  desktop: Monitor,
}

/** The tallest a device stands: most of the window, with room left for its buttons. */
const MAX_HEIGHT = 680
const MAX_WINDOW_SHARE = 0.64
const MIN_HEIGHT = 280

/** How much a device shrinks to fit the reply it is in. It never grows. */
function useDeviceScale(device: MockupDevice) {
  const room = useRef<HTMLDivElement>(null)
  const [space, setSpace] = useState({ width: 720, height: MAX_HEIGHT })
  useLayoutEffect(() => {
    const element = room.current
    if (!element) return
    const measure = () => {
      const width = element.clientWidth
      const height = Math.max(
        MIN_HEIGHT,
        Math.min(MAX_HEIGHT, Math.round(window.innerHeight * MAX_WINDOW_SHARE)),
      )
      if (width > 0)
        setSpace((now) => (now.width === width && now.height === height ? now : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])
  const { width, height, bezel } = DEVICE_SHAPES[device]
  const bar = device === 'desktop' ? BROWSER_BAR : 0
  const scale = Math.min(
    1,
    space.width / (width + bezel * 2),
    (space.height - bar) / (height + bezel * 2),
  )
  return { room, scale }
}

/** The device itself, flat and slim, with a screen of its true size scaled to fit. */
function DeviceFrame({ device, children }: { device: MockupDevice; children: ReactNode }) {
  const { room, scale } = useDeviceScale(device)
  const shape = DEVICE_SHAPES[device]
  const bezel = Math.round(shape.bezel * scale)
  // Lifted by the first real movement of the pointer. Until then a wheel turn
  // that only brought the page under the pointer keeps scrolling the chat.
  const [shielded, setShielded] = useState(true)
  return (
    <div ref={room} className="mb-2 flex w-full justify-center">
      <div
        data-mockup-device={device}
        className="ari-mockup-device"
        style={{
          padding: bezel,
          borderRadius: device === 'desktop' ? 10 : (shape.radius + shape.bezel) * scale,
        }}
      >
        {device === 'desktop' ? (
          <div
            aria-hidden
            className="ari-mockup-bar flex items-center gap-1.5 px-3"
            style={{ height: BROWSER_BAR }}
          >
            <span />
            <span />
            <span />
          </div>
        ) : null}
        <div
          className="relative overflow-hidden"
          style={{
            // Whole pixels, or the frame shows through along the page's edge.
            width: Math.floor(shape.width * scale),
            height: Math.floor(shape.height * scale),
            borderRadius: shape.radius * scale,
          }}
          onPointerLeave={() => setShielded(true)}
        >
          <div
            className="absolute left-0 top-0 origin-top-left"
            style={{ width: shape.width, height: shape.height, transform: `scale(${scale})` }}
          >
            {children}
          </div>
          {shielded ? (
            <div
              aria-hidden
              data-mockup-shield
              className="ari-mockup-shield absolute inset-0"
              onPointerMove={(event) => {
                if (event.movementX !== 0 || event.movementY !== 0) setShielded(false)
              }}
              onPointerDown={() => setShielded(false)}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}

/** One design. It starts when first looked at and keeps its state from then on. */
function MockupPage({
  path,
  name,
  sessionId,
  runs,
}: {
  path: string
  name: string
  sessionId: string | null
  runs: number
}) {
  const [loaded, setLoaded] = useState<string | null>(null)
  const file = useSharedFile(path, sessionId)
  const problem = mockupProblem(path, file)
  if (problem !== null)
    return (
      <div
        role="status"
        className="ari-mockup-problem flex size-full flex-col items-center justify-center text-center"
      >
        <p>{problem}</p>
        <p title={path}>{path}</p>
      </div>
    )
  if (file.found !== true) return <div aria-hidden className="ari-mockup-loading size-full" />
  const key = `${file.url}:${file.modifiedAt}:${runs}`
  return (
    <>
      <iframe
        key={key}
        src={mockupUrl(file.url)}
        title={name}
        sandbox="allow-scripts"
        onLoad={() => setLoaded(key)}
        className="block size-full border-0 bg-white"
        // The design has its own colors, on white paper, whatever theme Ari is in.
        style={{ colorScheme: 'light' }}
      />
      {loaded === key ? null : <div aria-hidden className="ari-mockup-loading absolute inset-0" />}
    </>
  )
}

/** Why a page cannot be shown, or null while it can or is still being looked up. */
export function mockupProblem(path: string, file: ReturnType<typeof useSharedFile>): string | null {
  if (file.found === false) return 'This mockup is not available'
  if (fileKindOf(path).kind !== 'html') return 'This mockup is not a web page'
  if (file.found === null) return null
  if (file.size === 0) return 'This mockup is empty'
  return file.size > MOCKUP_BYTES_MAX ? 'This mockup is too large to show here' : null
}

/**
 * Designs an agent made of the user's app or site, on the device they are for:
 * a button per design, each page live at the device's true size. The pages run
 * under the same rules as a live page (see `LIVE_PAGE_POLICY`).
 */
export function MockupViewer({
  set,
  sessionId,
  onOpen,
}: {
  set: MockupSet
  sessionId: string | null
  /** Shows the design in front on its own, larger. */
  onOpen: (file: OpenedSharedFile) => void
}) {
  const [index, setIndex] = useState(0)
  const [device, setDevice] = useState<MockupDevice>(set.devices[0] ?? 'phone')
  const [visited, setVisited] = useState<ReadonlySet<number>>(() => new Set([0]))
  const [runs, setRuns] = useState<Record<number, number>>({})
  const current = set.mockups[index]
  const file = useSharedFile(current?.path ?? '', sessionId)
  if (!current) return null
  const many = set.mockups.length > 1
  const title = set.title ?? (many ? 'Mockups' : current.name)
  const ready = file.found === true && mockupProblem(current.path, file) === null ? file : null

  return (
    <Tabs
      role="listitem"
      data-shared-file="mockups"
      aria-label={title}
      className="group w-full min-w-0"
      value={String(index)}
      onValueChange={(value) => {
        const next = Number(value)
        setIndex(next)
        setVisited((seen) => (seen.has(next) ? seen : new Set(seen).add(next)))
      }}
    >
      <Header title={title}>
        {set.devices.length > 1 ? (
          <span role="radiogroup" aria-label="Device" className="mr-1 flex items-center gap-0.5">
            {set.devices.map((entry) => {
              const Icon = DEVICE_ICONS[entry]
              const { label } = DEVICE_SHAPES[entry]
              return (
                <button
                  key={entry}
                  type="button"
                  role="radio"
                  aria-checked={device === entry}
                  aria-label={label}
                  title={label}
                  onClick={() => setDevice(entry)}
                  className={cx(iconButton, device === entry && iconButtonActive)}
                >
                  <Icon size={14} strokeWidth={1.7} aria-hidden />
                </button>
              )
            })}
          </span>
        ) : null}
        <button
          type="button"
          aria-label={`Reload ${current.name}`}
          title="Reload"
          disabled={!ready}
          onClick={() => setRuns((now) => ({ ...now, [index]: (now[index] ?? 0) + 1 }))}
          className={iconButton}
        >
          <RotateCw size={14} strokeWidth={1.7} aria-hidden />
        </button>
        <button
          type="button"
          aria-label={`Open ${current.name} larger`}
          title="Open larger"
          disabled={!ready}
          onClick={() => {
            if (ready)
              onOpen({
                ...ready,
                title: current.name,
                ...(sessionId ? { sessionId } : {}),
                mockup: { set, index, device },
              })
          }}
          className={iconButton}
        >
          <Maximize2 size={14} strokeWidth={1.7} aria-hidden />
        </button>
      </Header>
      {many ? (
        <Tabs.List aria-label={`${title} designs`} className={TAB_ROW}>
          {set.mockups.map((mockup, at) => (
            <Tabs.Tab key={at} value={String(at)} title={mockup.name} className="max-w-full">
              <span className="max-w-48 truncate">{mockup.name}</span>
            </Tabs.Tab>
          ))}
        </Tabs.List>
      ) : null}
      <DeviceFrame device={device}>
        {set.mockups.map((mockup, at) => (
          <Tabs.Panel
            key={at}
            value={String(at)}
            // Hidden by its class: a page taken out of the layout loses its place.
            hidden={false}
            tabIndex={-1}
            inert={at !== index}
            {...(many ? {} : { role: 'group', 'aria-labelledby': undefined })}
            className="ari-mockup-page absolute inset-0 rounded-none! p-0!"
            data-active={at === index || undefined}
          >
            {visited.has(at) ? (
              <MockupPage
                path={mockup.path}
                name={mockup.name}
                sessionId={sessionId}
                runs={runs[at] ?? 0}
              />
            ) : null}
          </Tabs.Panel>
        ))}
      </DeviceFrame>
    </Tabs>
  )
}

const TAB_ROW = 'mb-3 flex! w-full flex-wrap justify-center gap-y-1'

function Header({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-1.5 flex h-8 items-center gap-2">
      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{title}</span>
      <span className="flex shrink-0 items-center gap-0.5">{children}</span>
    </div>
  )
}

/** Whether a block still being written is a set of mockups, and for which device. */
export function pendingMockupDevice(source: string): MockupDevice | null {
  if (!/"(?:device|mockups)"\s*:/.test(source)) return null
  const device = /"device"\s*:\s*\[?\s*"(phone|tablet|desktop)"/.exec(source)?.[1]
  return (device as MockupDevice | undefined) ?? 'phone'
}

/** The device with nothing on it yet, as large as it will be. */
export function MockupPlaceholder({ device }: { device: MockupDevice }) {
  return (
    <div role="status" aria-label="Preparing mockups" className="w-full min-w-0">
      <Header title="" />
      <div className={cx(TAB_ROW, 'h-7')} />
      <DeviceFrame device={device}>
        <div className="ari-mockup-loading size-full" />
      </DeviceFrame>
    </div>
  )
}
