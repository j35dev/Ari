const RANKS: readonly (readonly string[])[] = [
  ['off', 'none', 'disabled'],
  ['minimal', 'min'],
  ['low', 'light'],
  ['medium', 'med', 'standard', 'normal'],
  ['high'],
  ['xhigh', 'x-high', 'extra-high', 'extra'],
  ['max', 'maximum'],
  ['ultra'],
]

/** Lowest first. Agents name their own levels, so unless every name is a known one their order stands. */
export function orderEfforts<Level extends { id: string; label: string }>(
  options: readonly Level[],
): Level[] {
  const ranked = options.map((option) => ({
    option,
    rank: RANKS.findIndex((names) =>
      [option.id, option.label].some((name) =>
        names.includes(
          name
            .trim()
            .toLowerCase()
            .replace(/[\s_]+/g, '-'),
        ),
      ),
    ),
  }))
  return ranked.some(({ rank }) => rank < 0)
    ? [...options]
    : ranked.toSorted((a, b) => a.rank - b.rank).map(({ option }) => option)
}
