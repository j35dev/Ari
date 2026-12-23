export interface DictationPlace {
  draft: string
  start: number
  end: number
}

export interface DictationTarget {
  insert(text: string, current?: () => boolean): Promise<void>
  cancel(): void
  /** The field the words go to, and where in it they land. Absent outside Ari's own page. */
  element?: Element
  range?(): { start: number; end: number }
  /** The same place as last seen, with the draft it is in, for when the field is gone. */
  place?(): DictationPlace
}

export interface DictationBridge {
  acquire(token?: string): Promise<string>
  release(token: string): Promise<void>
}
