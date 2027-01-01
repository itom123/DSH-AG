// A page with every icon of the suite at 12, 16 and 24px in both themes:
//   node tests/lab/icon-page.mjs <file.html>
import { writeFile } from 'node:fs/promises'
import { icon, iconGrid, iconMiter, iconNames } from '../../assets/icons.ts'
import { agIcons, dshIcons, fileIcons, pathIcons, placeIcons } from '../../assets/icon-map.ts'

const file = process.argv[2]
if (!file) throw Error('Name the file to write')
const uses = Map.groupBy(
  [
    ...Object.entries(dshIcons).map(([id, name]) => [name, 'DSH ' + id]),
    ...Object.entries(agIcons).map(([id, name]) => [name, 'AG ' + id]),
    ...Object.entries(fileIcons).map(([id, name]) => [name, 'file ' + id]),
    ...[...Object.values(placeIcons), ...Object.values(pathIcons)].map(name => [name, 'DSH, unnamed'])
  ],
  ([name]) => name
)
const draw = (name, size) => {
  const { d, f, stroke } = icon(name)
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 ${iconGrid} ${iconGrid}" fill="none" stroke-linecap="square">` +
    (d
      ? `<path d="${d}" stroke="currentColor" stroke-width="${stroke}" stroke-miterlimit="${iconMiter}"/>`
      : '') +
    (f ? `<path d="${f}" fill="currentColor"/>` : '') +
    '</svg>'
  )
}
const cells = iconNames
  .map(name => {
    const places = [...new Set((uses.get(name) ?? []).map(([, place]) => place))].join(', ')
    const gap = icon(name).id ? '' : ' class="gap"'
    return `<li${gap} title="${places}"><span>${[12, 16, 24].map(size => draw(name, size)).join('')}</span>${name}</li>`
  })
  .join('')
await writeFile(
  file,
  `<!doctype html><meta charset="utf-8"><title>AG icons</title><style>
body{margin:0;font:12px/18px ui-monospace,monospace}section{padding:16px}section.dark{background:#000;color:#fff}
ul{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:8px;margin:0;padding:0;list-style:none}
li{display:grid;gap:4px;padding:8px;border:1px solid #8884}li.gap{border-style:dashed}span{display:flex;align-items:center;gap:12px;height:24px}
</style><section>${iconNames.length} icons. A dashed frame marks a drawing AG added to the supplied set.<ul>${cells}</ul></section><section class="dark"><ul>${cells}</ul></section>`
)
console.log(iconNames.length + ' icons: ' + file)
