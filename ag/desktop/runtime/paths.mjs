import { join, parse, resolve } from 'node:path'
import fs, { existsSync, readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

// DSH creates a session's project folder before it uses it. Windows answers
// EPERM when that folder is a drive (E:\), even though it exists and nothing
// has to be made, so no session could start there. Report it as present, as
// Node does for every other existing folder.
if (process.platform === 'win32') {
  const { mkdir, stat } = fs.promises
  fs.promises.mkdir = async (path, options) => {
    try {
      return await mkdir(path, options)
    } catch (error) {
      if (error.code !== 'EPERM' || options?.recursive !== true || typeof path !== 'string') throw error
      const full = resolve(path)
      if (full !== parse(full).root || !(await stat(full)).isDirectory()) throw error
    }
  }
  syncBuiltinESMExports()
}

// The packaged and development launchers both use the same official payload.
// Keep this independent from PATH, an external DSH install and the user's cwd.
const root = import.meta.dirname
const receiver = join(
  root,
  '..',
  'lib',
  'native',
  process.platform + '-' + process.arch,
  'frame-forwarding.node'
)
export const frameReceiver = existsSync(receiver) ? receiver : undefined
// A package carries the payload. A source checkout keeps it in the build
// cache, in the folder scripts/primary.mjs names after the pinned DSH commit.
const pin = join(root, '..', 'scripts', 'dsh-sources.json')
const office = [
  join(root, 'primary-runtime'),
  ...(existsSync(pin)
    ? [
        join(
          root,
          '..',
          '.tmp-build',
          'primary-' + JSON.parse(readFileSync(pin, 'utf8')).ref.slice(0, 12),
          'primary-runtime'
        )
      ]
    : [])
].find(p => existsSync(join(p, 'runtime.json')))
if (office) process.env.DSH_PRIMARY_RUNTIME = office
process.env.DSH_DESKTOP_NODE_EXECUTABLE = process.execPath
