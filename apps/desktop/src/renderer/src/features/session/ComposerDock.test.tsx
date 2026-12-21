import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { ComposerDock } from './ComposerDock'

afterEach(() => vi.restoreAllMocks())

it('measures the parent after mount and retargets without replacing the focused editor', async () => {
  const canvasRef = createRef<HTMLDivElement>()
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100)
  const onStart = vi.fn()
  const view = (centered: boolean) => (
    <div ref={canvasRef}>
      <ComposerDock centered={centered} canvasRef={canvasRef} reducedMotion onStart={onStart}>
        <textarea aria-label="Draft" defaultValue="Keep my draft" />
      </ComposerDock>
    </div>
  )
  const { rerender } = render(view(true))
  const editor = screen.getByLabelText('Draft')
  const dock = editor.closest('.ari-composer-dock')
  await waitFor(() => expect(dock).toHaveStyle({ transform: 'translateY(-190px)' }))
  // The scene band is sized from the dock, so it ends above the heading.
  expect(canvasRef.current?.style.getPropertyValue('--ari-scene-height')).toMatch(/px$/)
  fireEvent.click(screen.getByRole('button', { name: 'Write tests for …' }))
  expect(onStart).toHaveBeenCalledWith('Write tests for ')
  editor.focus()
  ;(editor as HTMLTextAreaElement).setSelectionRange(3, 8)
  rerender(view(false))
  await waitFor(() => expect(dock).toHaveStyle({ transform: 'none' }))
  expect(screen.getByLabelText('Draft')).toBe(editor)
  expect(editor).toHaveFocus()
  expect(editor).toHaveValue('Keep my draft')
  expect((editor as HTMLTextAreaElement).selectionStart).toBe(3)
  expect(screen.queryByRole('button', { name: 'Write tests for …' })).not.toBeInTheDocument()
})

it('offers the latest sessions in place of the first prompts once there are some', () => {
  const canvasRef = createRef<HTMLDivElement>()
  const onOpenRecent = vi.fn()
  render(
    <div ref={canvasRef}>
      <ComposerDock
        centered
        canvasRef={canvasRef}
        reducedMotion
        onStart={vi.fn()}
        recents={[{ id: 'sess_1', title: 'Trim the cold start', updatedAt: Date.now() }]}
        onOpenRecent={onOpenRecent}
      >
        <textarea aria-label="Draft" />
      </ComposerDock>
    </div>,
  )
  expect(screen.queryByRole('button', { name: 'Write tests for …' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Trim the cold start/ }))
  expect(onOpenRecent).toHaveBeenCalledWith('sess_1')
})
