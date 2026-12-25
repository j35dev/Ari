/**
 * Class recipes for Ari's design language (docs/design/ari-design-language.md).
 * One place for the handful of treatments every surface repeats, so a row in
 * the sidebar, a row in a menu and a row in a panel are the same row.
 *
 * Hover and selection are washes of the text colour (`bg-fg/6`, `bg-fg/9`),
 * not surface steps: they read the same on chrome and on the stage.
 *
 * The selected and active recipes are meant to be layered on their base
 * (`cx(row, selected && rowSelected)`). Tailwind orders `text-fg` before
 * `text-fg-muted` in the stylesheet, so they mark the text colour important;
 * otherwise the base's muted ink would win.
 */

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

/** 28px icon-only control: titlebar tools, row actions, composer tools. */
export const iconButton = `ari-theme-icon-button inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-fg/[0.05] hover:text-fg disabled:pointer-events-none disabled:opacity-40 ${FOCUS}`

/** The same control when it is the pressed/open state of a toggle. */
export const iconButtonActive = 'ari-theme-selected bg-fg/[0.08] text-fg!'

/** 20px action inside a row, shown on hover. */
export const rowAction = `inline-flex size-5 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-fg/[0.08] hover:text-fg ${FOCUS}`

/** A 32px list row: sidebar sessions, menu items, panel lists. */
export const row = `ari-theme-row flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-fg-muted transition-colors hover:bg-fg/[0.045] hover:text-fg ${FOCUS}`

/** The selected or current state of {@link row}. */
export const rowSelected = 'ari-theme-selected bg-fg/9 font-medium text-fg!'

/** Quiet caption above a group of rows. Sentence case, never uppercase. */
export const sectionLabel = 'text-[11.5px] font-medium text-fg-subtle/85'

/** A picker that reads as plain text until hovered: model, effort, branch. */
export const textButton = `inline-flex h-7 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-fg-muted transition-colors hover:bg-fg/[0.05] hover:text-fg disabled:pointer-events-none disabled:opacity-50 ${FOCUS}`

/** The one filled action in a group: ink on paper, inverted. Not the accent. */
export const primaryButton = `ari-theme-primary-button inline-flex h-7 whitespace-nowrap items-center justify-center gap-1.5 rounded-lg bg-fg px-2.5 text-[12.5px] font-medium text-bg transition-colors hover:bg-fg/90 disabled:pointer-events-none disabled:opacity-40 ${FOCUS}`

/** A secondary action beside a primary one. */
export const outlineButton = `ari-theme-outline-button inline-flex h-7 whitespace-nowrap items-center justify-center gap-1.5 rounded-lg border border-border-strong px-2.5 text-[12.5px] font-medium text-fg transition-colors hover:bg-fg/[0.05] disabled:pointer-events-none disabled:opacity-40 ${FOCUS}`

/** A tertiary action: text only. */
export const quietButton = `inline-flex h-7 whitespace-nowrap items-center justify-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-fg-muted transition-colors hover:bg-fg/[0.05] hover:text-fg disabled:pointer-events-none disabled:opacity-40 ${FOCUS}`

/** A group of settings or a block of related rows on the stage. */
export const card = 'ari-theme-panel rounded-xl border border-border bg-surface-1'

/** Floating surface: menus, popovers, pickers. */
export const menu =
  'ari-theme-menu rounded-xl border border-border-strong bg-surface-1 p-1.5 shadow-3'

/** Where a search popup sits, under a scrim. In a short window its list gives way. */
export const popupPlace = 'mt-[12vh] flex h-fit max-h-[calc(88vh-1rem)] flex-col overflow-hidden'

/** One item in a {@link menu}. */
export const menuItem = `ari-theme-menu-item flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-fg-muted transition-colors hover:bg-fg/[0.05] hover:text-fg ${FOCUS}`

/** A tab in a panel header or page switcher. */
export const tab = `ari-theme-tab inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] text-fg-subtle transition-colors hover:text-fg ${FOCUS}`

/** The current {@link tab}. */
export const tabSelected = 'ari-theme-selected bg-fg/[0.08] font-medium text-fg!'

/** File names, counts and paths that sit beside prose. */
export const chip =
  'inline-flex h-6 items-center gap-1.5 rounded-md border border-border px-2 font-mono text-xs text-fg-muted'

/** Unread or needs-you count: the one warm mark in the chrome. */
export const countBadge =
  'ari-theme-badge inline-grid h-[18px] min-w-[18px] place-items-center rounded-full bg-warning px-1 text-[11px] font-semibold leading-none text-bg'

export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ')
}

/**
 * Edge for a cropped picture's frame, drawn over the picture: a white
 * screenshot on a white page has none of its own. The frame is `relative`.
 */
export const pictureEdge =
  'after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-fg/12'
