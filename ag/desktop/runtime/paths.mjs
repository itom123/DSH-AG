import { join } from 'node:path'
import { existsSync } from 'node:fs'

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
const office = [
  join(root, 'primary-runtime'),
  join(root, '..', '.tmp-build', 'primary-22a53e17f6b4', 'primary-runtime')
].find(p => existsSync(join(p, 'runtime.json')))
if (office) process.env.DSH_PRIMARY_RUNTIME = office
process.env.DSH_DESKTOP_NODE_EXECUTABLE = process.execPath
