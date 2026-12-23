export interface DictationTarget {
  insert(text: string, current?: () => boolean): Promise<void>
  cancel(): void
  /** The field the words go to, and where in it they land. Absent outside Ari's own page. */
  element?: Element
  range?(): { start: number; end: number }
}

export interface DictationBridge {
  acquire(token?: string): Promise<string>
  release(token: string): Promise<void>
}
