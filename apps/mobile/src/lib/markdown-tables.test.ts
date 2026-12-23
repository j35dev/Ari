// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'

const draw = (text: string): HTMLElement => {
  const host = document.createElement('div')
  host.innerHTML = renderMarkdown(text)
  return host
}

describe('tables on a phone', () => {
  it('lists a table of sentences by row, each cell under its column name', () => {
    const host = draw(
      `| What you saw | Why | Fix |
| --- | --- | --- |
| Pictures won't open | They had no tap action, because the phone could not fetch them. | **Done:** they open full screen now, up to 25 MB each. |
| Queue missing | It was never sent. | |`,
    )
    expect(host.querySelector('table')).toBeNull()
    expect(host.querySelector('.table-lead')?.textContent).toBe('What you saw')
    const [first, second] = host.querySelectorAll('.table-entries > section')
    expect(first?.querySelector('.table-name')?.textContent).toBe("Pictures won't open")
    expect([...first!.querySelectorAll('dt')].map((el) => el.textContent)).toEqual(['Why', 'Fix'])
    expect(first?.querySelector('dd strong')?.textContent).toBe('Done:')
    // An empty cell has nothing to say, so its name is not printed either.
    expect(second?.querySelectorAll('dt')).toHaveLength(1)
  })

  it('keeps many columns of values as a table that scrolls', () => {
    const host = draw(
      `| Model | Jan | Feb | Mar | Apr | May | Jun | Total |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Opus | 1,204 | 1,377 | 1,410 | 1,652 | 1,703 | 1,811 | 9,157 |`,
    )
    const scroller = host.querySelector('.table-wide')
    expect(scroller?.getAttribute('tabindex')).toBe('0')
    expect(scroller?.getAttribute('aria-label')).toBe('Table, scrolls sideways')
    expect(host.querySelectorAll('tbody td.cell-short')).toHaveLength(8)
    expect(host.querySelectorAll('tbody td')[1]?.getAttribute('align')).toBe('right')
  })

  it('leaves a small table alone, and one of two columns with long text', () => {
    const host = draw(
      `| Check | Result |
| --- | --- |
| Tests | Passed |

| Setting | What it does |
| --- | --- |
| Keep awake | Stops your computer from going to sleep while an agent is still working. |`,
    )
    expect(host.querySelectorAll('table')).toHaveLength(2)
    expect(host.querySelector('.table-wide, .table-entries')).toBeNull()
  })

  it('breaks a long path after a slash without changing its text', () => {
    const path = 'apps/desktop/src/renderer/src/features/session/SessionView.tsx'
    const host = draw(`| File | Change |\n| --- | --- |\n| \`${path}\` | New |`)
    const cell = host.querySelector('td.cell-breaks')
    expect(cell?.querySelectorAll('wbr').length).toBeGreaterThan(3)
    expect(cell?.textContent).toBe(path)
  })

  it('draws nothing odd while a table is still being written', () => {
    expect(() => draw('| A | B | C |\n| --- | --- | --- |')).not.toThrow()
    expect(draw('| A | B |\n| --- | --- |').querySelectorAll('th')).toHaveLength(2)
  })
})
