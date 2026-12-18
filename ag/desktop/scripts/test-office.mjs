// Exercise the packaged workspace runtime without a system Python, network,
// desktop session, customer folder or paid request. All documents are disposable.
import assert from 'node:assert/strict'
import { basename, dirname, join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, realpathSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { extractFile } from '@electron/asar'
import { root, output, sha } from './runtime.mjs'
const mac = process.platform === 'darwin'
assert.ok(mac ? process.arch === 'arm64' : process.platform === 'win32' && process.arch === 'x64')
const product = mac
  ? join(output, 'macOS/AG Desktop.app/Contents/Resources')
  : join(output, 'Windows/AG Desktop/resources')
const dir = join(product, 'runtime/primary-runtime')
const file = join(dir, 'runtime.json')
const manifest = JSON.parse(readFileSync(file, 'utf8'))
assert.equal(manifest.platform, process.platform)
assert.equal(realpathSync(dir), dir)
const dependency = join(
  product,
  'runtime/node_modules/@deepseek-ai/dsh-tool-workspace-dependencies/lib/index.js'
)
const tool = await import(pathToFileURL(dependency).href)
const tmp = realpathSync(tmpdir())
const work = mkdtempSync(join(tmp, 'ag-files-'))
assert.equal(realpathSync(work), work)
const test = join(root, 'tests/lab/office.py')
const files = join(work, 'ag-files-自检')
try {
  mkdirSync(files, { mode: 0o700 })
  // Match the official desktop profile. The carrier is read-only and can
  // have a much longer path than the prepared, per-account Python runtime.
  const installed = join(work, 'profile', 'harness', 'a'.repeat(64), 'dsh-runtimes', 'dsh-primary-runtime')
  const load = async () => {
    let registered, dispose
    tool.apply(
      {
        tools: {
          register(t) {
            registered = t
          }
        },
        effect(init) {
          dispose = init()
        }
      },
      { source: dir, root: installed }
    )
    assert.equal(registered.name, 'load_workspace_dependencies')
    try {
      return await registered.execute({})
    } finally {
      await dispose()
    }
  }
  const first = await load()
  const { python } = first
  assert.ok(realpathSync(python).startsWith(installed + sep))
  assert.deepEqual(await load(), first)
  assert.deepEqual(first.pythonDistributions, manifest.pythonPackages)
  assert.deepEqual(readFileSync(join(installed, 'runtime.json')), readFileSync(file))
  const icon = join(work, 'icon.png')
  writeFileSync(icon, extractFile(join(product, 'app.asar'), 'main/ag.png'), { flag: 'wx' })
  const proof = JSON.parse(
    execFileSync(python, ['-I', '-B', test, installed, icon], {
      cwd: files,
      timeout: 100000,
      windowsHide: true,
      encoding: 'utf8',
      env: {
        ...(mac
          ? { CFFIXED_USER_HOME: work, LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin' }
          : {
              SystemRoot: process.env.SystemRoot,
              WINDIR: process.env.WINDIR,
              PATH: join(process.env.SystemRoot, 'System32'),
              USERPROFILE: work,
              APPDATA: work,
              LOCALAPPDATA: work
            }),
        TMPDIR: work,
        TEMP: work,
        TMP: work,
        HOME: work,
        OPENBLAS_NUM_THREADS: '1',
        OMP_NUM_THREADS: '1',
        NUMEXPR_MAX_THREADS: '1'
      }
    })
  )
  assert.equal(proof.total, 43)
  assert.deepEqual(Object.keys(proof.artifacts).sort(), ['docx', 'pdf', 'pptx', 'xlsx'])
  assert.equal(proof.verifiedLibraries, Object.keys(manifest.pythonPackages).length)
  const dest = join(output, 'evidence', mac ? 'mac' : '')
  assert.equal(realpathSync(dest), dest)
  const result = {
    ...proof,
    tool: 'load_workspace_dependencies',
    preparedAndReused: true,
    nativeEntrySHA256: sha(readFileSync(dependency)),
    testSHA256: sha(readFileSync(test)),
    manifestSHA256: sha(readFileSync(file)),
    executableSHA256: sha(readFileSync(python)),
    source:
      'Round trips with the Office runtime prepared by the shipped DSH tool. No model, desktop helper or system office application.'
  }
  writeFileSync(join(dest, 'office-files.json'), JSON.stringify(result, null, 2) + '\n')
  console.log('Embedded runtime verified', proof)
} finally {
  assert.ok(dirname(work) === tmp && basename(work).startsWith('ag-files-') && realpathSync(work) === work)
  rmSync(work, { recursive: true, maxRetries: 5, retryDelay: 300 })
}
