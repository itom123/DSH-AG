import { desktopIdentity } from '../src/branding.ts'
import { buildReplacement } from './installer-replacement.mjs'
import { installerPlan } from './installer-plan.mjs'
import { verifyEntry } from './package-core.mjs'
import { fileHash } from './origin-inputs.mjs'
import { strikeArt } from './installer-strike.mjs'
import { join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import {
  readdirSync,
  writeFileSync,
  existsSync,
  symlinkSync,
  mkdtempSync,
  lstatSync,
  realpathSync,
  unlinkSync,
  rmdirSync
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { root, packageInfo, packageTarget } from './runtime.mjs'

const { employee, stage, output, prefix, icon } = packageTarget(process.argv.slice(2))
const { internal } = desktopIdentity(false, employee)
const compiled = join(output, 'Windows', internal)
const destination = join(output, 'Windows', prefix + packageInfo.version + '-win-x64-setup.exe')
const nsis = process.env.MAKENSIS || resolve(root, '../.tmp-ag-lab/nsis-3.13/Bin/makensis.exe')
if (!existsSync(nsis)) throw Error('Set MAKENSIS to the NSIS 3.13 compiler')
function* collect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile()))
      throw Error('Installer requires plain files and directories')
    yield {
      name: relative(compiled, full),
      sha256: entry.isDirectory() ? null : fileHash(full),
      bytes: entry.isDirectory() ? 0 : lstatSync(full).size
    }
    if (entry.isDirectory()) yield* collect(full)
  }
}
if (realpathSync(compiled) !== compiled || realpathSync(stage) !== stage)
  throw Error('Unexpected installer source')
const { files, folders, required, include, maxFolder } = installerPlan(collect(compiled), employee)
for (const name of required) if (!files.has(name)) throw Error('Missing installation file: ' + name)
if (employee && fileHash(join(stage, icon)) !== files.get('resources\\ag.ico'))
  throw Error('Mismatched managed installer icon')
verifyEntry(join(compiled, 'resources', 'app.asar'), false, employee)
const probe = join(tmpdir(), 'ag-setup-XXXXXX', 'payload')
if (probe.length > maxFolder)
  throw Error(
    'TEMP is too long for the NSIS compiler: ' +
      probe.length +
      ' > ' +
      maxFolder +
      ' characters. Use a shorter TEMP.'
  )
const list = join(stage, employee ? 'employee-files.nsh' : 'managed-files.nsh')
writeFileSync(list, include)
// NSIS uses legacy MAX_PATH internally. A temporary directory junction
// shortens nested dependency paths without moving or duplicating the build.
const temporary = mkdtempSync(join(tmpdir(), 'ag-setup-'))
const short = join(temporary, 'payload')
try {
  symlinkSync(compiled, short, 'junction')
  const run = spawnSync(
    nsis,
    [
      '/NOCD',
      '/INPUTCHARSET',
      'UTF8',
      '/V2',
      ...(employee ? ['/DAG_EMPLOYEE'] : []),
      '/DOUTFILE=' + destination,
      '/DVERSION=' + packageInfo.version,
      '/DAGICON=' + join(stage, icon),
      ...(await strikeArt(stage)),
      ...buildReplacement(stage, employee, packageInfo.version, files, folders),
      '/DFILELIST=' + list,
      '/DAGMAXINSTDIR=' + maxFolder,
      join(root, 'scripts/setup.nsi')
    ],
    { cwd: short, windowsHide: true, stdio: 'inherit' }
  )
  if (run.status !== 0) throw Error('Installer build failed')
} finally {
  if (lstatSync(short).isSymbolicLink() && realpathSync(short) === realpathSync(compiled)) unlinkSync(short)
  rmdirSync(temporary)
}
console.log('Built Windows setup', destination)
