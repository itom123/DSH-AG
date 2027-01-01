// The icon suite: every interface icon in AG, in one file and on one grid.
// To replace the suite, replace icons.json and keep the names (README.md here).
// DSH icons, React, Vue and the approval window all draw from it; icon-map.ts
// says which DSH icon uses which drawing. Brand marks, provider logos, plugin
// artwork and illustrations belong to their owners and are not in the suite.
import suite from './icons.json' with { type: 'json' }

export interface Icon {
  name: string
  /** Outline and solid layers: absolute SVG path commands on the suite's grid. */
  d?: string
  f?: string
  /** Line weight on the suite's grid. */
  stroke: number
  /** The supplier's own reference, when there is one. */
  id?: string
}

export const iconGrid = suite.grid
export const iconMiter = suite.miter

const command = /^M[0-9MLHVZAQ .]+$/
const icons = new Map<string, Icon>(
  Object.entries(suite.icons as Record<string, Partial<Icon>>).map(([name, art]) => {
    // The native sheet writes these paths into SVG attributes. Accept drawing
    // commands only, never markup or URLs.
    if (!(art.d || art.f) || ![art.d, art.f].every(path => !path || command.test(path)))
      throw Error('Invalid icon ' + name)
    return [name, { stroke: suite.stroke, ...art, name }]
  })
)
export const iconNames = [...icons.keys()]
export function icon(name: string): Icon {
  const art = icons.get(name)
  if (!art) throw Error('No icon named ' + name)
  return art
}
