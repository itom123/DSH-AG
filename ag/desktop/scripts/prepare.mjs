import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, renameSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fixtures, compiler, hash } from './sources.mjs'
import { root } from './runtime.mjs'

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Use Windows x64')
const args = new Set(process.argv.slice(2))
if ([...args].some(x => !['--nsis', '--offline', '--verify-only'].includes(x)))
  throw Error('Unexpected option')
const tools = join(process.env.SystemRoot, 'System32')
const lab = resolve(root, '../.tmp-ag-lab')
const backend = resolve(root, '../backend')
mkdirSync(lab, { recursive: true })
if (realpathSync(lab) !== lab) throw Error('Expected a private build directory')
function run(exe, params, cwd = lab) {
  const step = spawnSync(exe, params, { cwd, stdio: 'inherit', windowsHide: true })
  if (step.status !== 0) throw Error('Build step failed with ' + step.status)
}

for (const file of args.has('--nsis') ? [compiler] : fixtures) {
  const local = join(lab, file.name)
  if (!existsSync(local)) {
    if (args.has('--offline') || args.has('--verify-only')) throw Error('Missing ' + file.name)
    const temp = join(lab, randomUUID() + '.download')
    console.log('Downloading', file.name)
    try {
      run(join(tools, 'curl.exe'), [
        '-q',
        '-fsSL',
        '--proto',
        '=https',
        '--proto-redir',
        '=https',
        '--retry',
        '2',
        '--connect-timeout',
        '20',
        '--max-time',
        '2700',
        '--output',
        temp,
        file.url
      ])
      if ((await hash(temp)) !== file.digest) throw Error('Incorrect download for ' + file.name)
      renameSync(temp, local)
    } finally {
      if (existsSync(temp)) unlinkSync(temp)
    }
  }
  if (realpathSync(local) !== local || (await hash(local)) !== file.digest)
    throw Error('Checksum failed for ' + file.name)
  console.log('Verified', file.name)
  if (file.directory && !args.has('--verify-only')) {
    const dest = join(lab, file.directory)
    mkdirSync(dest, { recursive: true })
    if (realpathSync(dest) !== dest) throw Error('Unexpected archive destination')
    run(join(tools, 'tar.exe'), [
      '-xf',
      local,
      '-C',
      dest,
      ...(file.strip ? ['--strip-components', String(file.strip)] : [])
    ])
  }
}

if (!args.has('--nsis') && !args.has('--verify-only')) {
  if (!existsSync(join(backend, 'internal/web/dist/index.html'))) throw Error('Build the AG web client first')
  for (const [name, source, flags] of [
    ['redis', '../desktop/tests/lab/cache/main.go', []],
    ['seed', '../desktop/tests/lab/seed/main.go', []],
    // Windows has no system IANA database. Keep the review service independent
    // of the Go toolchain and the build machine's absolute paths.
    ['ag-web', './cmd/server', ['-trimpath', '-buildvcs=false', '-tags', 'embed,timetzdata']]
  ]) {
    console.log('Building', name)
    run('go', ['build', '-p', '3', ...flags, '-o', join(lab, name + '.exe'), source], backend)
  }
}
