// Photograph every setup page in both languages, without installing anything.
//   node tests/lab/installer-preview.mjs --out <new folder> [--managed]
// Needs MAKENSIS. The pictures show the real setup scripts with a stand-in
// helper, so they say nothing about the files a setup installs.
import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { compile, engine } from '../../scripts/installer-helper.mjs'
import { windowsIcon } from '../../scripts/brand-art.mjs'
import { strikeArt } from '../../scripts/installer-strike.mjs'
import { packageInfo, root } from '../../scripts/runtime.mjs'

const { values } = parseArgs({ options: { out: { type: 'string' }, managed: { type: 'boolean' } } })
if (!values.out) throw Error('Name a new folder with --out')
if (!process.env.MAKENSIS) throw Error('Set MAKENSIS to the NSIS 3.13 compiler')
const out = resolve(values.out)
mkdirSync(out)
const work = realpathSync(mkdtempSync(join(tmpdir(), 'ag-view-')))
try {
  const preview = join(work, 'preview.exe')
  const icon = join(work, 'ag.ico')
  const sample = join(work, 'sample.bin')
  const setup = join(work, 'ag-preview-setup.exe')
  const uninstaller = join(work, 'Uninstall.exe')
  const target = join(work, 'target')
  mkdirSync(target)
  writeFileSync(sample, 'Test payload')
  writeFileSync(icon, await windowsIcon(false))
  compile(
    preview,
    [...engine, 'InstallShell.cs', join(root, 'tests/lab/installer-preview.cs')],
    ['/main:Preview', '/target:exe', '/reference:System.Drawing.dll']
  )
  execFileSync(
    process.env.MAKENSIS,
    [
      '/NOCD',
      '/INPUTCHARSET',
      'UTF8',
      '/V2',
      ...(values.managed ? ['/DAG_EMPLOYEE'] : []),
      '/DOUTFILE=' + setup,
      '/DVERSION=' + packageInfo.version,
      '/DAGICON=' + icon,
      ...(await strikeArt(work)),
      '/DAGINSTALL=' + preview,
      '/DAGREMOVE=' + preview,
      '/DAGPAYLOAD=' + sample,
      '/DAGUNINSTALLER=' + uninstaller,
      join(root, 'scripts/setup.nsi')
    ],
    { cwd: work, windowsHide: true, stdio: 'inherit' }
  )
  const run = promisify(execFile)
  const results = await Promise.allSettled(
    ['en', 'zh', 'remove'].map(part => {
      // Setups that start together in one folder can pick the same private name.
      const temporary = join(work, 'temp-' + part)
      mkdirSync(temporary)
      return run(preview, [setup, uninstaller, out, target, part], {
        windowsHide: true,
        env: { ...process.env, TEMP: temporary, TMP: temporary }
      })
    })
  )
  for (const { value, reason } of results) console.log((value ?? reason).stdout.trim())
  if (results.some(result => result.status === 'rejected')) process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
console.log('Pictures in', out)
