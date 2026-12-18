// pnpm run prepends node_modules/.bin, where the Office runtime's pnpm
// shadows the build tool. Never resolve a nested pnpm command through PATH.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const desktop = resolve(import.meta.dirname, '..')
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const pin = json(join(desktop, 'package.json')).packageManager
export const offlineInputs = join(desktop, '.tmp-build', 'cua-offline')

export function windowsOffline(env = process.env, platform = process.platform) {
  return (
    platform === 'win32' &&
    (env.AG_BUILD_WT !== undefined ||
      env.AG_CUA_AUDIT_SHA256 !== undefined ||
      /^(1|true)$/i.test(env.npm_config_offline ?? env.NPM_CONFIG_OFFLINE ?? '') ||
      existsSync(offlineInputs))
  )
}

export function buildPnpm(env = process.env) {
  const candidate = env.PNPM_CJS ?? env.npm_execpath
  if (!candidate || !isAbsolute(candidate)) throw Error('Set PNPM_CJS to the absolute entry of ' + pin)
  const entry = realpathSync(candidate)
  const root = dirname(dirname(entry))
  const pkg = json(join(root, 'package.json'))
  if (
    pkg.name !== 'pnpm' ||
    'pnpm@' + pkg.version !== pin ||
    pkg.bin?.pnpm !== 'bin/pnpm.cjs' ||
    entry !== join(root, pkg.bin.pnpm)
  )
    throw Error('Expected the bin/pnpm.cjs entry of ' + pin)
  return entry
}

export function runPnpm(cwd, args) {
  const pnpm = buildPnpm()
  execFileSync(process.execPath, [pnpm, ...args], {
    cwd,
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      PNPM_CJS: pnpm,
      npm_config_manage_package_manager_versions: 'false',
      ...(windowsOffline() && { npm_config_offline: 'true' }),
      ...(args[0] === 'install' && { CI: '1' })
    }
  })
}

// One production install and stamp writer. A protected seed supplies a synchronous
// verifier and must start from an absent runtime, even on a fingerprint match.
export function installRuntime(verifySeed) {
  const fresh = verifySeed !== undefined
  const source = join(desktop, '.tmp-runtime')
  const manifests = ['package.json', 'pnpm-lock.yaml', '.npmrc']
  const store = process.env.npm_config_store_dir
  if (
    fresh &&
    (typeof verifySeed !== 'function' ||
      process.cwd() !== desktop ||
      process.env.AG_BUILD_WT !== dirname(desktop) ||
      process.env.npm_config_offline !== 'true' ||
      !store ||
      !isAbsolute(store) ||
      realpathSync(store) !== store ||
      realpathSync(desktop) !== desktop)
  )
    throw Error('Invalid offline seed context')
  mkdirSync(source, { recursive: !fresh })
  if (realpathSync(source) !== source) throw Error('Unexpected runtime install path')
  const inputs = manifests.map(name => readFileSync(join(desktop, name), 'utf8'))
  const fingerprint = createHash('sha256').update(inputs.join('\n')).digest('hex')
  const installed = join(source, '.fingerprint')
  if (
    !fresh &&
    existsSync(installed) &&
    readFileSync(installed, 'utf8') === fingerprint &&
    existsSync(join(source, 'node_modules/@deepseek-ai/dsh/package.json'))
  )
    return
  for (const name of manifests) copyFileSync(join(desktop, name), join(source, name))
  runPnpm(source, [
    'install',
    '--prod',
    '--frozen-lockfile',
    '--ignore-scripts',
    '--reporter=append-only',
    ...(fresh || windowsOffline() ? ['--offline'] : []),
    ...(fresh ? ['--store-dir', store, '--package-import-method=copy', '--ignore-workspace'] : [])
  ])
  if (fresh) {
    const dsh = join(source, 'node_modules/@deepseek-ai/dsh/package.json')
    if (
      verifySeed(source) !== true ||
      realpathSync(source) !== source ||
      !existsSync(dsh) ||
      realpathSync(dsh) !== dsh ||
      manifests.some((name, i) => readFileSync(join(source, name), 'utf8') !== inputs[i])
    )
      throw Error('Incomplete offline seed')
  }
  writeFileSync(installed, fingerprint, { flag: fresh ? 'wx' : 'w' })
}

if (import.meta.main) runPnpm(desktop, ['run', 'build'])
