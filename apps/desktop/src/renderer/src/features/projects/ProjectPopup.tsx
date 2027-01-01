import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { menuInVariants } from '@ari/ui/motion'
import { layerRoot, ModalLayerContext } from '@ari/ui/layer-root'
import { useOverlayRef } from '@ari/ui/overlay-registry'
import { cx, menu, popupPlace } from '../../lib/recipes'

/** The hairline between the parts of a project popup. */
export function PopupRule() {
  return <div aria-hidden className="mx-1.5 my-1 h-px shrink-0 bg-border" />
}

/** The panel the New session popup uses, for making and naming projects. */
export function ProjectPopup({
  open,
  label,
  onClose,
  children,
}: {
  open: boolean
  label: string
  onClose: () => void
  children: ReactNode
}) {
  return createPortal(
    <AnimatePresence>
      {open ? (
        <Panel key="project-popup" label={label} onClose={onClose}>
          {children}
        </Panel>
      ) : null}
    </AnimatePresence>,
    layerRoot(),
  )
}

function Panel({
  label,
  onClose,
  children,
}: {
  label: string
  onClose: () => void
  children: ReactNode
}) {
  const overlayRef = useOverlayRef()
  const [layer, setLayer] = useState<HTMLElement | null>(null)
  const scrimRef = useCallback(
    (node: HTMLElement | null) => {
      overlayRef(node)
      setLayer(node)
    },
    [overlayRef],
  )
  const panelRef = useRef<HTMLDivElement>(null)
  // Closing without choosing puts the caret back where it was.
  useEffect(() => {
    const before = document.activeElement
    return () => {
      const now = document.activeElement
      if (before instanceof HTMLElement && before.isConnected && (!now || now === document.body))
        before.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div
      ref={scrimRef}
      onClick={onClose}
      className="fixed inset-0 z-overlay flex justify-center"
      style={{ background: 'var(--ari-scrim)' }}
    >
      <motion.div
        ref={panelRef}
        initial="hidden"
        animate="visible"
        exit="exit"
        variants={menuInVariants}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return
          const stops = [
            ...(panelRef.current?.querySelectorAll<HTMLElement>(
              'input, button:not([disabled]):not([tabindex="-1"])',
            ) ?? []),
          ]
          const edge = event.shiftKey ? stops[0] : stops.at(-1)
          if (document.activeElement !== edge) return
          event.preventDefault()
          ;(event.shiftKey ? stops.at(-1) : stops[0])?.focus()
        }}
        className={cx(menu, popupPlace, 'w-[min(440px,90vw)]')}
      >
        <ModalLayerContext.Provider value={layer}>{children}</ModalLayerContext.Provider>
      </motion.div>
    </div>
  )
}
