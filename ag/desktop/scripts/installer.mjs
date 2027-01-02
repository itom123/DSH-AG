import { desktopIdentity } from '../src/branding.ts'
import { buildHelper, packPayload } from './installer-helper.mjs'
import { installerPlan } from './installer-plan.mjs'
import { verifyEntry } from './package-core.mjs'
import { fileHash } from './origin-inputs.mjs'
import { strikeArt } from './installer-strike.mjs'
import { join, relative, resolve } from 'node:path'
import { readdirSync, writeFileSync, existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { root, packageInfo, packageTarget } from './runtime.mjs'

const { employee, stage, output, prefix, icon } = packageTarget(process.argv.slice(2))
const { internal } = desktopIdentity(false, employee)
const { version } = packageInfo
const compiled = join(output, 'Windows', internal)
const destination = join(output, 'Windows', prefix + version + '-win-x64-setup.exe')
const nsis = process.env.MAKENSIS || resolve(root, '../.tmp-ag-lab/nsis-3.13/Bin/makensis.exe')
if (!existsSync(nsis)) throw Error('Set MAKENSIS to the NSIS 3.13 compiler')
function* collect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile()))
      throw Error('Installer requires plain files and directories')
    yield { name: relative(compiled, full), sha256: entry.isDirectory() ? null : fileHash(full) }
    if (entry.isDirectory()) yield* collect(full)
  }
}
if (realpathSync(compiled) !== compiled || realpathSync(stage) !== stage)
  throw Error('Unexpected installer source')
const { files, required, maxFolder } = installerPlan(collect(compiled), employee)
for (const name of required) if (!files.has(name)) throw Error('Missing installation file: ' + name)
if (employee && fileHash(join(stage, icon)) !== files.get('resources\\ag.ico'))
  throw Error('Mismatched managed installer icon')
verifyEntry(join(compiled, 'resources', 'app.asar'), false, employee)

const work = join(stage, 'setup')
rmSync(work, { recursive: true, force: true })
mkdirSync(work)
const helper = buildHelper(work, employee, version, files)
const payload = packPayload(work, compiled, files)
const uninstaller = join(work, 'Uninstall.exe')
const run = spawnSync(
  nsis,
  [
    '/NOCD',
    '/INPUTCHARSET',
    'UTF8',
    '/V2',
    ...(employee ? ['/DAG_EMPLOYEE'] : []),
    '/DOUTFILE=' + destination,
    '/DVERSION=' + version,
    '/DAGICON=' + join(stage, icon),
    ...(await strikeArt(stage)),
    '/DAGINSTALL=' + helper.install.exe,
    '/DAGREMOVE=' + helper.remove.exe,
    '/DAGPAYLOAD=' + payload,
    '/DAGUNINSTALLER=' + uninstaller,
    '/DAGMAXINSTDIR=' + maxFolder,
    join(root, 'scripts/setup.nsi')
  ],
  { cwd: work, windowsHide: true, stdio: 'inherit' }
)
if (run.status !== 0) throw Error('Installer build failed')

// What a later setup needs to replace this release. The table goes into
// AG_INSTALLER_HISTORY and the entry into installer-helper.mjs.
const name = version.replaceAll('.', '') + (employee ? '-managed' : '') + '.json'
const table = join(output, 'Windows', 'installer-' + name)
writeFileSync(table, JSON.stringify(Object.fromEntries(files)))
const entry = {
  name,
  version,
  count: files.size,
  setup: fileHash(destination),
  inventory: fileHash(table),
  recovery: fileHash(uninstaller)
}
writeFileSync(join(stage, 'installer.json'), JSON.stringify({ entry, maxFolder, helper }, null, 2) + '\n')
rmSync(work, { recursive: true, force: true })
console.log('Built Windows setup', destination)
