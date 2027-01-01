import { icon, iconGrid, iconMiter } from '../assets/icons.ts'
import { dshIcons, fileIcons, pathIcons, placeIcons, secretIcons } from '../assets/icon-map.ts'

// DSH can swap its icons through a registered theme, but choosing one gives up
// the person's System, Light or Dark setting. Resolve DSH's public icon names
// in AG's stylesheet instead, and leave names AG does not know alone.
function mask(name) {
  const { d, f, stroke } = icon(name)
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${iconGrid} ${iconGrid}">` +
    (d
      ? `<path d="${d}" fill="none" stroke="black" stroke-width="${stroke}"` +
        ` stroke-linecap="square" stroke-linejoin="miter" stroke-miterlimit="${iconMiter}"/>`
      : '') +
    (f ? `<path d="${f}"/>` : '') +
    '</svg>'
  return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")'
}

/** Every DSH drawing AG replaces: a selector and the suite name it shows. */
export function iconTargets() {
  return [
    ...Object.entries(dshIcons).flatMap(([id, name]) =>
      ['regular', 'medium'].map(weight => [`svg[data-icon="dsw-icon-${id}-${weight}"]`, name])
    ),
    ...Object.entries(fileIcons).map(([kind, name]) => [
      `svg[viewBox="0 0 28 28"][class*="_icon"][class*="_${kind}"]`,
      name
    ]),
    ...Object.entries(placeIcons),
    ...Object.entries(pathIcons).map(([start, name]) => [
      `svg:not([data-icon]):has(path[d^="${start}"])`,
      name
    ]),
    ...Object.entries(secretIcons).map(([end, name]) => [`svg:not([data-icon]):has(path[d$="${end}"])`, name])
  ]
}

export function iconSheet() {
  const targets = iconTargets()
  const byIcon = Map.groupBy(targets, ([, name]) => name)
  const rules = [...byIcon].map(
    ([name, rows]) => rows.map(([selector]) => selector).join(',') + '{--ag-glyph:' + mask(name) + '}'
  )
  const target = ':is(' + targets.map(([selector]) => selector).join(',') + ')'
  // Keep the host's box, visibility, hit area and accessible name. Only the
  // ink follows hover, focus, selected, disabled and inverse button text.
  rules.push(
    target +
      '{background-color:currentColor!important;mask:var(--ag-glyph) center/contain no-repeat;forced-color-adjust:preserve-parent-color}' +
      target +
      ' > :not(title,desc){visibility:hidden}' +
      '@media(forced-colors:active){:is(:disabled,[aria-disabled="true"]) ' +
      target +
      '{color:GrayText!important}}'
  )
  // Unsupported masks retain the original icon and native fallback.
  return '@supports (mask: none){\n' + rules.join('\n') + '\n}'
}
