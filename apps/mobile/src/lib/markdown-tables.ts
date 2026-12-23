/** The parts of a hast node the table layout reads and writes. */
export interface TableNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: TableNode[]
}

/** What a phone leaves a reply, less its margins. */
const ROOM = 350
/** Longer than this and a cell is a sentence, not a value. */
const SENTENCE = 40
/** A cell this short stays on one line. */
const SHORT = 18
/** A path or an id longer than this may break; ordinary words never do. */
const LONG_WORD = 22

const element = (
  tagName: string,
  properties: Record<string, unknown>,
  children: TableNode[],
): TableNode => ({ type: 'element', tagName, properties, children })

const named = (node: TableNode, ...names: string[]): TableNode[] =>
  (node.children ?? []).filter((child) => names.includes(child.tagName ?? ''))

const textOf = (node: TableNode | undefined): string =>
  node === undefined ? '' : (node.value ?? (node.children ?? []).map(textOf).join(''))

const longestWord = (text: string): number =>
  Math.max(0, ...text.split(/\s+/).map((word) => word.length))

/** Lets a path break after its slashes rather than in the middle of a name. */
function breakPaths(node: TableNode): void {
  node.children = node.children?.flatMap((child): TableNode[] => {
    if (child.type !== 'text') {
      breakPaths(child)
      return [child]
    }
    const parts = (child.value ?? '').split(/(?<=[^/\\][/\\])(?=[^/\\])/)
    return parts.flatMap((value, i) => [
      ...(i === 0 ? [] : [element('wbr', {}, [])]),
      { type: 'text', value },
    ])
  })
}

interface Column {
  longest: number
  /** About how wide it has to be to read well. */
  width: number
}

function measure(rows: TableNode[][]): Column[] {
  const count = Math.max(0, ...rows.map((row) => row.length))
  return Array.from({ length: count }, (_, i) => {
    const longest = Math.max(...rows.map((row) => textOf(row[i]).trim().length))
    return { longest, width: longest <= SHORT ? longest * 7.5 + 20 : longest > 60 ? 190 : 140 }
  })
}

/** Each row as an entry: its first cell names it, every other cell sits under its column's name. */
function asEntries(head: TableNode[], body: TableNode[][]): TableNode {
  const content = (cell: TableNode | undefined): TableNode[] => cell?.children ?? []
  const lead = textOf(head[0]).trim()
  return element('div', { className: ['table-entries'] }, [
    ...(lead ? [element('p', { className: ['table-lead'] }, content(head[0]))] : []),
    ...body.map((row) =>
      element('section', {}, [
        ...(textOf(row[0]).trim()
          ? [element('p', { className: ['table-name'] }, content(row[0]))]
          : []),
        element(
          'dl',
          {},
          row
            .slice(1)
            .flatMap((cell, i) =>
              textOf(cell).trim()
                ? [
                    element('div', {}, [
                      element('dt', {}, content(head[i + 1])),
                      element('dd', {}, content(cell)),
                    ]),
                  ]
                : [],
            ),
        ),
      ]),
    ),
  ])
}

function asGrid(table: TableNode, rows: TableNode[][], columns: Column[]): TableNode {
  for (const row of rows)
    row.forEach((cell, i) => {
      const classes = [(columns[i]?.longest ?? 0) <= SHORT ? 'cell-short' : 'cell-text']
      if (longestWord(textOf(cell)) > LONG_WORD) {
        classes.push('cell-breaks')
        breakPaths(cell)
      }
      cell.properties = { ...cell.properties, className: classes }
    })
  const wide = columns.reduce((sum, column) => sum + column.width, 0) > ROOM
  return element(
    'div',
    {
      className: wide ? ['table-scroll', 'table-wide'] : ['table-scroll'],
      ...(wide ? { tabIndex: 0, role: 'region', ariaLabel: 'Table, scrolls sideways' } : {}),
    },
    [table],
  )
}

/**
 * Fits tables to a phone. Values stay a table and scroll sideways when there are
 * many; a table of sentences becomes a list, since three columns of prose leave
 * each one a few letters wide.
 */
export function phoneTables() {
  const visit = (node: TableNode): void => {
    node.children = node.children?.map((child) => {
      if (child.type !== 'element' || child.tagName !== 'table') {
        visit(child)
        return child
      }
      const rows = named(child, 'thead', 'tbody')
        .flatMap((group) => named(group, 'tr'))
        .map((row) => named(row, 'th', 'td'))
      const [head, ...body] = rows
      if (head === undefined) return child
      const columns = measure(rows)
      const crowded = columns.reduce((sum, column) => sum + column.width, 0) > ROOM
      const prose = columns.slice(1).some((column) => column.longest > SENTENCE)
      return columns.length > 2 && crowded && prose && body.length > 0
        ? asEntries(head, body)
        : asGrid(child, rows, columns)
    })
  }
  return visit
}
