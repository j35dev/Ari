import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearComposerFocus,
  focusedComposerSession,
  noteComposerFocus,
  subscribeComposerFocus,
} from './composer-focus'

describe('composer-focus', () => {
  beforeEach(() => noteComposerFocus(undefined))

  it('remembers the last composer the user worked in across split panes', () => {
    noteComposerFocus('sess_a')
    noteComposerFocus('sess_b')
    expect(focusedComposerSession()).toBe('sess_b')
  })

  it('drops a closed pane without forgetting a newer one', () => {
    noteComposerFocus('sess_a')
    clearComposerFocus('sess_b')
    expect(focusedComposerSession()).toBe('sess_a')
    clearComposerFocus('sess_a')
    expect(focusedComposerSession()).toBeNull()
  })

  it('notifies subscribers only when the target changes', () => {
    let calls = 0
    const unsubscribe = subscribeComposerFocus(() => calls++)
    noteComposerFocus('sess_a')
    noteComposerFocus('sess_a')
    expect(calls).toBe(1)
    unsubscribe()
    noteComposerFocus(undefined)
  })
})
