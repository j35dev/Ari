/**
 * Files dropped anywhere in the window, not only on a message field. Each
 * composer registers here; a drop nothing else handled goes to the visible
 * composer nearest the drop point (the one in the same pane or chat), and
 * between equally near ones to the one used last.
 */
export interface FileDropTarget {
  /** The composer's root; hidden or detached targets are skipped. */
  element: () => HTMLElement | null
  receive: (files: File[]) => void
}

/** Registered targets, least recently used first. */
const targets: FileDropTarget[] = []
let installed = false

export function registerFileDropTarget(target: FileDropTarget): () => void {
  targets.push(target)
  install()
  return () => {
    const index = targets.indexOf(target)
    if (index >= 0) targets.splice(index, 1)
  }
}

/** Marks a composer as the one last used, so it wins a drop that is equally near to several. */
export function noteFileDropUse(target: FileDropTarget): void {
  const index = targets.indexOf(target)
  if (index < 0 || index === targets.length - 1) return
  targets.splice(index, 1)
  targets.push(target)
}

function hasFiles(transfer: DataTransfer | null): transfer is DataTransfer {
  return transfer !== null && Array.from(transfer.types).includes('Files')
}

function depth(node: Node): number {
  let count = 0
  for (let at: Node | null = node; at; at = at.parentNode) count++
  return count
}

/** How deep the closest element holding both the drop point and `element` sits. */
function nearness(point: Node | null, element: HTMLElement): number {
  for (let at: Node | null = point; at; at = at.parentNode)
    if (at.contains(element)) return depth(at)
  return 0
}

export function fileDropTargetAt(point: EventTarget | null): FileDropTarget | null {
  const node = point instanceof Node ? point : null
  let best: FileDropTarget | null = null
  let bestNearness = -1
  for (let index = targets.length - 1; index >= 0; index--) {
    const target = targets[index]!
    const element = target.element()
    if (!element?.isConnected || element.getClientRects().length === 0) continue
    const near = nearness(node, element)
    if (near > bestNearness) {
      best = target
      bestNearness = near
    }
  }
  return best
}

let marked: HTMLElement | null = null

/** Shows which composer the files in hand would land in. */
function mark(element: HTMLElement | null): void {
  if (marked === element) return
  marked?.removeAttribute('data-drop-target')
  element?.setAttribute('data-drop-target', '')
  marked = element
}

function install(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  // Bubble phase: a drop zone that handled the event (a pane split, a sidebar
  // row, the field itself) has already called preventDefault by now.
  window.addEventListener('dragover', (event) => {
    if (!hasFiles(event.dataTransfer)) return
    const element = fileDropTargetAt(event.target)?.element() ?? null
    if (event.defaultPrevented) {
      // The field takes its own drops; any other zone means it for itself.
      mark(element?.contains(event.target as Node) ? element : null)
      return
    }
    mark(element)
    if (!element) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  })
  window.addEventListener('dragleave', (event) => {
    if (event.relatedTarget === null) mark(null)
  })
  window.addEventListener('drop', () => mark(null), true)
  window.addEventListener('drop', (event) => {
    if (event.defaultPrevented || !hasFiles(event.dataTransfer)) return
    const target = fileDropTargetAt(event.target)
    if (!target) return
    event.preventDefault()
    const files = Array.from(event.dataTransfer.files)
    if (files.length > 0) target.receive(files)
  })
}
