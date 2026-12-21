import { copyFileSync, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { fixtures, hash } from './sources.mjs'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { build as bundle } from 'esbuild'
import { copy, root, output, packageInfo } from './runtime.mjs'

const local = join(output, 'Local')
const host = join(local, 'host')
const source = join(root, 'tests/lab')
const lab = resolve(root, '../.tmp-ag-lab')
mkdirSync(host, { recursive: true })
if (realpathSync(host) !== resolve(host) || !existsSync(join(local, 'app/AG Desktop Review.exe')))
  throw Error('Prepare the review executable first')

const sources = Object.fromEntries(fixtures.map(f => [f.name, f.digest]))
if (!process.argv.includes('--launcher-only')) {
  for (const [f, expected] of Object.entries(sources))
    if ((await hash(join(lab, f))) !== expected) throw Error('Unexpected local dependency ' + f)
  for (const f of [
    'ag-web.exe',
    'seed.exe',
    'redis.exe',
    'llama.LICENSE',
    'PostgreSQL.LICENSE',
    'Qwen.LICENSE'
  ]) {
    copyFileSync(join(lab, f), join(host, f))
  }
  for (const name of ['qwen.gguf', 'qwen-small.gguf']) {
    const dest = join(host, name)
    if (existsSync(dest) && (await hash(dest)) === sources[name]) continue
    if (existsSync(dest)) throw Error('Unexpected existing model in the review directory')
    copyFileSync(join(lab, name), dest)
    if ((await hash(dest)) !== sources[name]) throw Error('Model copy error')
  }
  copy(join(lab, 'pg/package/native'), join(host, 'pg/package/native'))
  copyFileSync(join(lab, 'pg/package/LICENSE.md'), join(host, 'pg/LICENSE.md'))
  copy(join(lab, 'llama'), join(host, 'llama'), (_p, f) =>
    /^(?:ggml(?:-base|-cpu-[a-z0-9_-]+)?\.dll|libomp\.dll|llama(?:-common|-server-impl)?\.dll|llama-server\.exe|mtmd\.dll|LICENSE-LLVM-OpenMP)$/.test(
      f.name
    )
  )
  copy(join(lab, 'python'), join(host, 'python'))
  copy(join(root, 'node_modules/playwright-core'), join(host, 'node_modules/playwright-core'))
  copyFileSync(join(root, '../LICENSE'), join(host, 'AG-LICENSE.txt'))
  const wrapper = process.env.SAFE_RUN
  if (!wrapper || !statSync(wrapper).isFile()) throw Error('Load the project safe-run environment')
  copyFileSync(wrapper, join(host, 'safe_run.py'))
}
await bundle({
  entryPoints: [join(source, 'stack.mjs')],
  outfile: join(host, 'stack.mjs'),
  format: 'esm',
  platform: 'node',
  bundle: true
})
for (const file of ['interactive.mjs', 'live.mjs']) copyFileSync(join(source, file), join(host, file))
const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
if (!/^\d+\.\d+\.\d+$/.test(packageInfo.version)) throw Error('Expected a numeric Windows version')
const versionSource = join(root, '.tmp-build/ReviewVersion.cs')
writeFileSync(
  versionSource,
  '[assembly: System.Reflection.AssemblyVersion("' + packageInfo.version + '.0")]\n'
)
const build = spawnSync(
  compiler,
  [
    '/nologo',
    '/codepage:65001',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/win32icon:' + join(root, '.tmp-build/ag.ico'),
    '/out:' + join(local, 'AG Desktop Review.exe'),
    versionSource,
    join(source, 'Launcher.cs')
  ],
  { stdio: 'inherit', windowsHide: true }
)
if (build.status !== 0) throw Error('Windows review launcher compilation failed')
console.log('Windows review launcher ready')
