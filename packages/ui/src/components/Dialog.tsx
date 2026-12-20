import { createContext, useCallback, useContext, useId, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { menuInVariants } from '../motion'
import { ModalLayerContext, layerRoot } from '../layer-root'
import { useOverlayRef } from '../overlay-registry'
import { useOverlayFocus } from './use-overlay-focus'

/** Scrim must blend over any theme, so it is a raw color-mix rather than a token. */
const SCRIM_STYLE = {
  background: 'color-mix(in oklab, black 58%, transparent)',
  // What is behind stays recognisable but no longer readable.
  backdropFilter: 'blur(8px)',
  WebkitBackdropFilter: 'blur(8px)',
} as const

interface DialogContextValue {
  open: boolean
  setOpen: (open: boolean) => void
  panelRef: RefObject<HTMLDivElement | null>
  titleId: string
  descriptionId: string
}

const DialogContext = createContext<DialogContextValue | null>(null)

function useDialogContext(component: string): DialogContextValue {
  const ctx = useContext(DialogContext)
  if (!ctx) throw new Error(`${component} must be rendered inside <Dialog>`)
  return ctx
}

export interface DialogProps {
  /** Controlled open state; provide together with onOpenChange. */
  open?: boolean
  /** Initial open state for uncontrolled usage. */
  defaultOpen?: boolean
  /** Called with the next state after the dialog opens or closes. */
  onOpenChange?: (open: boolean) => void
  children: ReactNode
}

/** Modal dialog with scrim, focus trap and scale-fade motion; compound API via Dialog.Trigger/Content/Title/Description/Close. */
function DialogRoot({ open, defaultOpen = false, onOpenChange, children }: DialogProps) {
  const [internal, setInternal] = useState(defaultOpen)
  const isControlled = open !== undefined
  const current = isControlled ? open : internal

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setInternal(next)
      onOpenChange?.(next)
    },
    [isControlled, onOpenChange],
  )

  const panelRef = useRef<HTMLDivElement | null>(null)
  const titleId = useId()
  const descriptionId = useId()

  const ctx: DialogContextValue = { open: current, setOpen, panelRef, titleId, descriptionId }

  return <DialogContext.Provider value={ctx}>{children}</DialogContext.Provider>
}

export type DialogTriggerProps = ButtonHTMLAttributes<HTMLButtonElement>

/** Button that opens the dialog. */
export function DialogTrigger({ onClick, type, ...rest }: DialogTriggerProps) {
  const ctx = useDialogContext('Dialog.Trigger')
  return (
    <button
      type={type ?? 'button'}
      aria-haspopup="dialog"
      onClick={(event) => {
        ctx.setOpen(true)
        onClick?.(event)
      }}
      {...rest}
    />
  )
}

export type DialogSize = 'md' | 'lg'

export type DialogContentProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  | 'onDrag'
  | 'onDragStart'
  | 'onDragEnd'
  | 'onAnimationStart'
  | 'onAnimationEnd'
  | 'onAnimationIteration'
> & {
  /** `md` is the default confirm panel; `lg` is a workspace overlay (settings). */
  size?: DialogSize
}

const SIZE_CLASS: Record<DialogSize, string> = {
  md: 'w-[min(480px,90vw)] p-5',
  // No padding, so content reaches the edge: clip it to the panel's corners.
  lg: 'flex h-[min(680px,86vh)] w-[min(920px,92vw)] flex-col overflow-hidden p-0',
}

/** Centered modal panel portaled to the layer root; traps focus while open. */
export function DialogContent({
  className,
  style,
  children,
  size = 'md',
  ...rest
}: DialogContentProps) {
  const { open, setOpen, panelRef, titleId, descriptionId } = useDialogContext('Dialog.Content')
  const close = useCallback(() => setOpen(false), [setOpen])

  const [layer, setLayer] = useState<HTMLElement | null>(null)
  useOverlayFocus({ active: open, panelRef, layer, onEscape: close })
  const overlayRef = useOverlayRef()
  const scrimRef = useCallback(
    (node: HTMLElement | null) => {
      overlayRef(node)
      setLayer(node)
    },
    [overlayRef],
  )

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          ref={scrimRef}
          className="fixed inset-0 z-overlay flex items-center justify-center"
          style={SCRIM_STYLE}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: 'easeOut' }}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false)
          }}
        >
          <motion.div
            ref={(node) => {
              panelRef.current = node
            }}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            tabIndex={-1}
            initial="hidden"
            animate="visible"
            exit="exit"
            variants={menuInVariants}
            style={style}
            className={[
              'rounded-2xl border border-border-strong bg-surface-1 shadow-3 outline-none',
              SIZE_CLASS[size],
              className,
            ]
              .filter(Boolean)
              .join(' ')}
            {...rest}
          >
            <ModalLayerContext.Provider value={layer}>{children}</ModalLayerContext.Provider>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    layerRoot(),
  )
}

export type DialogTitleProps = HTMLAttributes<HTMLHeadingElement>

/** Heading whose id is wired to the panel's aria-labelledby. */
export function DialogTitle({ className, ...rest }: DialogTitleProps) {
  const ctx = useDialogContext('Dialog.Title')
  return (
    <h2
      id={ctx.titleId}
      className={['text-[15px] font-semibold text-fg', className].filter(Boolean).join(' ')}
      {...rest}
    />
  )
}

export type DialogDescriptionProps = HTMLAttributes<HTMLParagraphElement>

/** Supporting copy whose id is wired to the panel's aria-describedby. */
export function DialogDescription({ className, ...rest }: DialogDescriptionProps) {
  const ctx = useDialogContext('Dialog.Description')
  return (
    <p
      id={ctx.descriptionId}
      className={['text-[13px] text-fg-muted', className].filter(Boolean).join(' ')}
      {...rest}
    />
  )
}

export type DialogCloseProps = ButtonHTMLAttributes<HTMLButtonElement>

/** Button that closes the dialog. */
export function DialogClose({ onClick, type, ...rest }: DialogCloseProps) {
  const ctx = useDialogContext('Dialog.Close')
  return (
    <button
      type={type ?? 'button'}
      onClick={(event) => {
        ctx.setOpen(false)
        onClick?.(event)
      }}
      {...rest}
    />
  )
}

export const Dialog = Object.assign(DialogRoot, {
  Trigger: DialogTrigger,
  Content: DialogContent,
  Title: DialogTitle,
  Description: DialogDescription,
  Close: DialogClose,
})
