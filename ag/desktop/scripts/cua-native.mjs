// DSH's built-in Computer use rows detect the optional animator by file
// presence. npm ships its native sources. Use the vendor's build in an
// isolated directory and verify its ABI, lock and published executable.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, dirname, resolve, basename } from 'node:path'
import { offlineInputs, windowsOffline } from './build-pnpm.mjs'
import { auditSettings, checkAuditLog, inputFile, offlineRestore } from './cua-offline.mjs'

const pinned = {
  'build.mjs': '25ce32a659a9041d9325ca156d8924565178b3d2171a4ca9afd86425253de1f3',
  'windows/Directory.Build.props': '218bcacdc048352bcb4bec16387d2e286c7ac31e2886b5cda7831b9b8b61b08b',
  'windows/WindowBorder.targets': '7975d02d0a8bf23915b977ab8945fbc0e20874d32a1ce7dc68743ceebb1d953f',
  'windows/animator/CuaAnimator.csproj': 'ba0681f2efca6d49fabe21712804beb2cc38436d5bc53abea12c20cdc86b5c0d',
  'windows/animator/packages.lock.json': 'fb12b4ccc1f94e28911fb01a572c19611ed9a2ef661f26f81b5754d00d959cd9'
}
// Remove this servicing step when upstream ships System.Text.Json >= 11.0.1
// (0.4.0-rc.2 still ships 11.0.0). GHSA-jhxf-6qff-p2jg and GHSA-mr7c-36pq-2g89.
// The four .NET Framework runtime files come from the same NuGet restore as
// the animator. The vendor's Authenticode-signed executable stays unchanged.
export const serviced = {
  'Microsoft.Bcl.AsyncInterfaces': {
    sha256: '43137785829bcfd65fac031f1f7db4d7a6cdb872ae0202ed207913f6774a8bca',
    nuget: 'Osa6UQkXbcAwUCKOUHQrIA+BhHp3y49IccCEE2ZYLwYbvdpPkIbrafd71Ry1psNLBz4pc729bbX1Gkrz/XVjFw=='
  },
  'System.Text.Encodings.Web': {
    sha256: '60c7ccb7c0c39b391d1cfd15053cb0a83f7f5ac15d35df188cfadae5d46cc166',
    nuget: 'v392Ljqdp5GlxJocaEJ+h0md6vf/7aBhSAYki0rMXw4KzZDkhFT6QdVy8njfdrl8T5Xy48GDa0QB0UTgYYzG8g=='
  },
  'System.Text.Json': {
    sha256: '35161a3f03e5112304809de4603ac41182dcbd003a028518ce67d9ce6727c037',
    nuget: 'kG6MwRvVAzYZyiGYddvC9vqL5FXJva0nGCW69oAsCmWh3zxipvz2QC78o+Z42wH8lSCI4E7vP4Hk9TvhcLmCwA=='
  },
  'System.IO.Pipelines': {
    sha256: '6ee3866c537cf73d68967a9b648465816950522220703b1c8117a966453a374a',
    nuget: 'feMBVdqRSSusRELiA8eS5GTUUbo3nacQMsqlLteqQ1BLkHoW960jgcW8fSwYr483UWn2QL6cZfpp7FFqmvu1tw=='
  }
}
const framework = '.NETFramework,Version=v4.8'
const digest = data => createHash('sha256').update(data).digest('hex')
const record = object => JSON.stringify(object, null, 2) + '\n'
const native = join('node_modules', '@deepseek-ai')
const animator = join(native, 'dsh-cua-animations', 'native')
const helper = join(native, 'dsh-cua-windows', 'native', 'bin', 'win-x64')
const desktop = resolve(import.meta.dirname, '..')
const config = 'dsh-cua-windows.exe.config'
const metadata = 'cua-helper.json'

export function patchAnimatorFile(name, source) {
  if (!pinned[name] || digest(source) !== pinned[name])
    throw Error('Review updated Computer Use inputs: ' + name)
  const content = source.toString('utf8')
  if (name.endsWith('.csproj'))
    return content.replace('System.Text.Json" Version="11.0.0"', 'System.Text.Json" Version="11.0.1"')
  if (name.endsWith('packages.lock.json')) {
    const lock = JSON.parse(
      content.replaceAll('"11.0.0"', '"11.0.1"').replaceAll('"[11.0.0, )"', '"[11.0.1, )"')
    )
    for (const [id, pin] of Object.entries(serviced)) {
      const entry = lock.dependencies[framework][id]
      if (entry.resolved !== '11.0.1') throw Error('Unexpected animator dependency')
      entry.contentHash = pin.nuget
    }
    return record(lock)
  }
  return content
}
function bindings(current) {
  let text = current.replaceAll('11.0.0.0', '11.0.0.1')
  for (const name of Object.keys(serviced)) {
    if (text.includes('name="' + name + '"')) continue
    text = text.replace(
      '</runtime>',
      '<assemblyBinding xmlns="urn:schemas-microsoft-com:asm.v1"><dependentAssembly>' +
        '<assemblyIdentity name="' +
        name +
        '" publicKeyToken="cc7b13ffcd2ddd51" culture="neutral" />' +
        '<bindingRedirect oldVersion="0.0.0.0-11.0.0.1" newVersion="11.0.0.1" />' +
        '</dependentAssembly></assemblyBinding>\n  </runtime>'
    )
  }
  if (text.split('newVersion="11.0.0.1"').length !== 5) throw Error('Review the Windows assembly bindings')
  return text
}
async function outputFile(root, name, bytes) {
  const path = join(root, name)
  if ((await realpath(root)) !== root || basename(name) !== name) throw Error('Unexpected native output')
  if (
    await stat(path).catch(e => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
  ) {
    if ((await realpath(path)) !== path) throw Error('Unexpected output link')
  }
  await writeFile(path, bytes)
}
async function serviceProvider(target, runtime) {
  const host = join(desktop, helper)
  // The lockfile's integrity hash fixes the package. Each listed file is then
  // checked against the vendor's own manifest below.
  const source = await readFile(join(host, metadata))
  const manifest = JSON.parse(source)
  if (
    manifest.platform !== 'windows' ||
    manifest.architecture !== 'x64' ||
    manifest.signing !== 'authenticode'
  )
    throw Error('Review the updated Computer Use manifest')
  const folder = join(target, helper)
  const files = {}
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (name.endsWith('.pdb')) continue
    const original = await readFile(join(host, name))
    if (digest(original) !== hash) throw Error('Unexpected upstream helper file ' + name)
    const module = name.slice(0, -4)
    const content =
      name === config
        ? Buffer.from(bindings(original.toString('utf8')))
        : name.endsWith('.dll') && Object.hasOwn(serviced, module)
          ? await readFile(join(runtime, name))
          : original
    files[name] = digest(content)
    if (!original.equals(content)) await outputFile(folder, name, content)
    if (digest(await readFile(join(folder, name))) !== files[name])
      throw Error('Computer Use staging mismatch ' + name)
  }
  if (files[manifest.executable] !== manifest.sha256) throw Error('The vendor executable must be unmodified')
  // Preserve the original release record separately. The package manifest
  // declares the exact, serviced dependencies and omits debug symbols.
  await outputFile(
    folder,
    metadata,
    record({ ...manifest, files, distribution: 'AG_>', upstreamManifestSHA256: digest(source) })
  )
  return manifest
}
// These notices ship verbatim with packages restored for the animator.
export const dependencyNotices = {
  'DotNet-LICENSE.txt': [
    'microsoft.bcl.hashcode/1.1.1/LICENSE.TXT',
    'd7a68596ab69b06f51ca278a6545148e4269a9381c26d597c13df5d88e08cf5b'
  ],
  'DotNet-THIRD-PARTY-NOTICES.txt': [
    'system.text.json/11.0.1/THIRD-PARTY-NOTICES.TXT',
    '51fe2cc0347f36b3a22952fc7490e7ced90a557d5ce71344c1692f027285e66d'
  ],
  'Bcl-THIRD-PARTY-NOTICES.txt': [
    'microsoft.bcl.hashcode/1.1.1/THIRD-PARTY-NOTICES.TXT',
    '388c07f579998286e5df706a2e68bf6e01100187ccb0ff0310e26c3383f7b2b2'
  ]
}
export async function computerNotices(folder) {
  for (const [name, [path, hash]] of Object.entries(dependencyNotices)) {
    const content = windowsOffline()
      ? await inputFile(offlineInputs, name)
      : await readFile(join(process.env.NUGET_PACKAGES || join(homedir(), '.nuget', 'packages'), path))
    if (digest(content) !== hash) throw Error('Review updated notice: ' + name)
    await outputFile(folder, name, content)
  }
}
export async function stageComputerUse(target) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Expected Windows x64')
  const temp = await realpath(tmpdir())
  const work = await mkdtemp(join(temp, 'ag-cua-'))
  try {
    const input = join(desktop, animator)
    const src = join(work, 'native')
    await cp(input, src, {
      recursive: true,
      filter: name => !['bin', 'obj', '.build', 'tests'].includes(basename(name))
    })
    for (const name of Object.keys(pinned)) {
      const path = join(src, name)
      const checked = patchAnimatorFile(name, await readFile(path))
      if (name !== 'build.mjs') await writeFile(path, checked)
    }
    const lock = join(src, 'windows/animator/packages.lock.json')
    const offline = windowsOffline()
    const env = offline
      ? await offlineRestore(work, offlineInputs, await readFile(lock))
      : {
          ...process.env,
          ...auditSettings,
          DOTNET_NOLOGO: '1',
          DOTNET_CLI_TELEMETRY_OPTOUT: '1',
          RestoreSources: 'https://api.nuget.org/v3/index.json'
        }
    if (offline) console.log('CUA local feed. Separate NuGet audit SHA-256', process.env.AG_CUA_AUDIT_SHA256)
    const run = spawnSync(process.execPath, [join(src, 'build.mjs'), '--arch', 'x64'], {
      cwd: work,
      windowsHide: true,
      encoding: 'utf8',
      env
    })
    if (run.stdout) process.stdout.write(run.stdout)
    if (run.stderr) process.stderr.write(run.stderr)
    if (run.error) throw run.error
    if (run.status !== 0) throw Error('Computer Use animator publish failed')
    checkAuditLog(run.stdout + '\n' + run.stderr)
    const runtime = join(src, 'bin', 'win32-x64')
    const folder = join(target, animator, 'bin', 'win32-x64')
    await mkdir(folder, { recursive: true })
    const files = {}
    for (const file of await readdir(runtime, { withFileTypes: true })) {
      if (file.name.endsWith('.pdb')) continue
      if (!file.isFile() || !/(?:\.dll|^dsh-cua-animator\.(?:exe|exe\.config|json))$/.test(file.name))
        throw Error('Unexpected animator output')
      const bytes = await readFile(join(runtime, file.name))
      files[file.name] = digest(bytes)
      await outputFile(folder, file.name, bytes)
    }
    const built = JSON.parse(await readFile(join(folder, 'dsh-cua-animator.json'), 'utf8'))
    if (built.platform !== 'win32-x64' || !built.sha256 || files['dsh-cua-animator.exe'] !== built.sha256)
      throw Error('Unexpected animator record')
    for (const [name, entry] of Object.entries(serviced))
      if (files[name + '.dll'] !== entry.sha256) throw Error('Unexpected .NET package: ' + name)
    const upstream = await serviceProvider(target, runtime)
    await outputFile(
      target,
      'ag-computer-use.json',
      record({ upstream, animator: files, serviced: '11.0.1' })
    )
    console.log('Official Computer Use: Windows backend, interaction feedback and .NET dependencies verified')
  } finally {
    if (dirname(work) !== temp || (await realpath(work)) !== work || !basename(work).startsWith('ag-cua-'))
      throw Error('Unexpected build directory')
    await rm(work, { recursive: true, maxRetries: 4, retryDelay: 100 })
  }
}
