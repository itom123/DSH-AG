// Strike A.1, VI-00149. The editable catalogue contains only interface art.
// Neither the Studio launcher nor a provider or extension is sourced here.
import catalogue from './strike-icons.json' with { type: 'json' }

export const strikeGrid = 16
export const strikeStroke = 1.5
export const strikeMiter = 2.5

const icons = new Map(catalogue.map(icon => [icon.name, icon]))
export function strikeIcon(name: string) {
  const icon = icons.get(name)
  // The native sheet embeds these paths in SVG attributes. Accept only the
  // catalogue's absolute drawing commands, never arbitrary markup or URLs.
  if (!icon || !(icon.d || icon.f) || ![icon.d, icon.f].every(d => !d || /^M[0-9MLHVZAQ .]+$/.test(d)))
    throw Error('Invalid Strike icon ' + name)
  return icon
}
