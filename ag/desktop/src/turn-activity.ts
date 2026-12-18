// VI-00002 / ACT03. Eight adjacent 14-unit cells, matching Strike's strip.svg.
// Each arm pair advances two units, then the flat tip closes the angle.
// The baseline shortens only on key-down and lift.
const angle = [
  [6, 1],
  [6, 11],
  [8, 3],
  [8, 9],
  [10, 5],
  [10, 7],
  [12, 6]
]
export const strikePath = [0, 0, 2, 4, 6, 7, 7, 7]
  .map((length, i) => {
    const rect = (x: number, y: number, width: number) => `M${14 * i + x} ${y}h${width}v2h-${width}Z`
    const base = rect(0, 11, i === 1 || i === 6 ? 3 : 5)
    return (
      base +
      angle
        .slice(0, length)
        .map(([x, y]) => rect(x, y, x === 12 ? 2 : 3))
        .join('')
    )
  })
  .join('')
