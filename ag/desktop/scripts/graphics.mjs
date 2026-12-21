import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { ready, source } from './upstream.mjs'
import pin from './dsh-sources.json' with { type: 'json' }
import { readFile, mkdir, copyFile, writeFile, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'

// Run the official Node-API build, using a Developer Command Prompt or the
// toolchain chosen by upstream's Visual Studio discovery. It emits no installer.
const root = resolve(import.meta.dirname, '..')
export const addons = join(root, 'lib', 'native', process.platform + '-' + process.arch)
const platform = process.platform + '-' + process.arch
const stamp = join(addons, 'source.json')
const buildId = () =>
  JSON.stringify({
    ref: pin.ref,
    source: createHash('sha256').update(JSON.stringify(pin.files)).digest('hex')
  })
const names = ['frame-forwarding', 'shared-texture-ingress', 'shared-texture-hop']
export async function prepareTextures() {
  await ready()
  let current
  try {
    current = await readFile(stamp, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (current !== buildId()) await buildTextures()
  if ((await realpath(addons)) !== addons) throw Error('Unexpected native directory')
  for (const name of names) {
    const file = join(addons, name + '.node')
    const info = JSON.parse(await readFile(join(addons, name + '.json'), 'utf8'))
    if (
      (await realpath(file)) !== file ||
      info.platform !== platform ||
      createHash('sha256')
        .update(await readFile(file))
        .digest('hex') !== info.sha256
    )
      throw Error('Invalid texture module: ' + name)
  }
}
export async function buildTextures() {
  const base = await ready()
  if (!['win32-x64', 'darwin-arm64'].includes(platform)) throw Error('Unsupported desktop platform')
  const entry = source('apps/desktop/native/shared-texture/scripts/build.ts')
  const result = spawnSync(process.execPath, [entry, '--arch', process.arch], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit'
  })
  if (result.status !== 0) throw Error('Official shared-texture build failed')
  const built = join(base, 'apps/desktop/lib/native', platform)
  await mkdir(addons, { recursive: true })
  for (const name of names) {
    const info = JSON.parse(await readFile(join(built, name + '.json'), 'utf8'))
    const file = join(built, name + '.node')
    if (
      info.platform !== platform ||
      createHash('sha256')
        .update(await readFile(file))
        .digest('hex') !== info.sha256
    )
      throw Error('Invalid desktop build record')
    for (const ext of ['json', 'node'])
      await copyFile(join(built, name + '.' + ext), join(addons, name + '.' + ext))
  }
  await copyFile(join(built, 'frame-forwarding.LICENSE'), join(addons, 'frame-forwarding.LICENSE'))
  if (process.platform === 'win32')
    await copyFile(
      source('apps/desktop/native/shared-texture/win-delay-load.LICENSE'),
      join(addons, 'win-delay-load.LICENSE')
    )
  await writeFile(stamp, buildId())
}
if (import.meta.main) await buildTextures()
