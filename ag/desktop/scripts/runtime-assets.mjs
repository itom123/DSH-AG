import { existsSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export const retiredRuntimeAssets = Object.freeze(['orchestra.mjs'])
export const includeRuntimeAsset = path =>
  !retiredRuntimeAssets.includes(path.replaceAll('\\', '/').split('/').at(-1))
export function retireRuntimeAssets(target) {
  for (const name of retiredRuntimeAssets) {
    const path = join(target, 'ag-ui', name)
    if (!existsSync(path)) continue
    if (realpathSync(path) !== path) throw Error('Unexpected retired runtime asset')
    rmSync(path)
  }
}
