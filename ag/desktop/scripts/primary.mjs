import { ready, source } from './upstream.mjs'
import { windowsOffline } from './build-pnpm.mjs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { workspaceDependencyPaths } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { pathToFileURL } from 'node:url'
import { readFile, realpath, mkdir, stat, mkdtemp, rmdir } from 'node:fs/promises'
import pin from './dsh-sources.json' with { type: 'json' }
const root = resolve(import.meta.dirname, '..')
const target = process.platform === 'darwin' && process.arch === 'arm64' ? 'mac-arm64' : 'win-x64'
const layout = join(root, '.tmp-build', 'primary-' + pin.ref.slice(0, 12))
export const primary = join(layout, 'primary-runtime')

export async function prepareOffice() {
  await ready()
  if (target === 'win-x64' && (process.platform !== 'win32' || process.arch !== 'x64'))
    throw Error('Unsupported primary runtime')
  const upstream = await import(pathToFileURL(source('scripts/primary-runtime/prepare.ts')).href)
  await mkdir(layout, { recursive: true })
  if ((await realpath(layout)) !== layout) throw Error('Invalid primary runtime directory')
  const present = await stat(primary).catch(e => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!present && windowsOffline()) throw Error('Offline build needs the pinned primary runtime')
  if (!present)
    await upstream.preparePrimaryRuntime({
      target,
      output: layout,
      cache: join(layout, 'cache'),
      version: pin.release.slice(5)
    })
  if ((await realpath(primary)) !== primary) throw Error('Unexpected runtime location')
  const manifest = JSON.parse(await readFile(join(primary, 'runtime.json'), 'utf8'))
  const lock = JSON.parse(await readFile(source('scripts/primary-runtime/lock.json'), 'utf8'))
  const pnpm = JSON.parse(await readFile(join(root, 'node_modules/pnpm/package.json'), 'utf8'))
  if (
    manifest.payloadDigest !== upstream.primaryRuntimePayloadDigest(target, lock, pnpm.version) ||
    manifest.desktopVersion !== pin.release.slice(5)
  )
    throw Error('Primary runtime version mismatch')
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/(?:KEY|SECRET|TOKEN|PASSWORD)/i.test(key))
  )
  // The development checkout pins its own pnpm. Smoke-test the packaged
  // executable outside that project to avoid a project version handoff.
  const cwd = process.cwd()
  const neutral = await mkdtemp(join(tmpdir(), 'ag-office-'))
  try {
    process.chdir(neutral)
    const env = {
      ...environment,
      npm_config_manage_package_manager_versions: 'false',
      npm_config_offline: 'true'
    }
    upstream.smokePrimaryRuntime(primary, env)
    const entries = workspaceDependencyPaths(primary, manifest)
    const version = execFileSync(entries.node, [entries.pnpm, '--version'], {
      encoding: 'utf8',
      env,
      timeout: 30000,
      windowsHide: true
    }).trim()
    if (version !== manifest.pnpm) throw Error('Primary package manager version mismatch')
  } finally {
    process.chdir(cwd)
    await rmdir(neutral)
  }
  console.log(
    'Office runtime checked',
    manifest.python,
    manifest.node,
    manifest.pnpm,
    Object.keys(manifest.pythonPackages).length
  )
}
if (import.meta.main) await prepareOffice()
