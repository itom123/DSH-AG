import { desktopIdentity } from '../src/branding.ts'
import { prepareTextures } from './graphics.mjs'
import { packEntry, packAssets, harden } from './package-core.mjs'
import { join, resolve } from 'node:path'
import { windowsBinary } from './windows-brand.mjs'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { computerNotices } from './cua-native.mjs'
import { copy, root, packageTarget, packageInfo, sha, stageRuntime } from './runtime.mjs'
import { runPnpm } from './build-pnpm.mjs'

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Package on Windows x64')
const { employee, output, stage, icon } = packageTarget(process.argv.slice(2))
const review = process.argv.includes('--review')
const inspect = process.argv.includes('--test-inspector')
if (inspect && !review) throw Error('Only test the isolated review app with an inspector')
const { internal: name, display } = desktopIdentity(review, employee)
if (employee) runPnpm(root, ['run', 'build:managed'])
await prepareTextures()
const dest = review ? join(output, 'Local/app') : join(output, 'Windows', name)
const exe = join(dest, name + '.exe')
const resources = join(dest, 'resources')
const dist = join(root, 'node_modules/electron/dist')
mkdirSync(stage, { recursive: true })
mkdirSync(resources, { recursive: true })
if (realpathSync(dest) !== resolve(dest) || realpathSync(stage) !== resolve(stage))
  throw Error('Unexpected output path')
if (existsSync(join(resources, 'default_app.asar')) || existsSync(join(resources, 'app')))
  throw Error('Unexpected default Electron app')
const version = packageInfo.version
const asarHash = await packEntry(resources, name, review, employee)
copy(dist, dest, (_path, item) => item.name !== 'resources' && item.name !== 'electron.exe')
const notices = join(dest, 'licenses')
packAssets(resources, notices)
for (const file of ['ag.ico', 'ag-dark.ico'])
  copyFileSync(join(root, employee ? 'dist/managed/main' : 'dist/main', file), join(resources, file))
const ico = readFileSync(join(resources, 'ag.ico'))
writeFileSync(join(stage, icon), ico)
writeFileSync(
  exe,
  windowsBinary(readFileSync(join(dist, 'electron.exe')), ico, version, asarHash, review, employee)
)
await harden(exe, inspect)
await stageRuntime(join(resources, 'runtime'), employee)
await computerNotices(notices)
console.log(JSON.stringify({ product: display, version, inspect, asarHash, sha256: sha(readFileSync(exe)) }))
