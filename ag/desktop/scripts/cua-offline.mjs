// A folder feed supplies packages, not vulnerability data. Require the
// independently approved audit of this exact serviced lock as well as
// keeping NuGetAudit enabled on the local publish.
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const hex = /^[a-f0-9]{64}$/
const framework = '.NETFramework,Version=v4.8'
const advisorySource = 'https://api.nuget.org/v3/index.json'

export const auditSettings = {
  NuGetAudit: 'true',
  NuGetAuditMode: 'all',
  NuGetAuditLevel: 'low',
  WarningsAsErrors: 'NU1900;NU1903;NU1904;NU1905'
}

export function checkAuditLog(log) {
  // Also catch zero-exit restores which only emitted a warning.
  if (!log.trim() || log.includes('\0') || /\bNU19(?!0[12]\b)\d\d\b/i.test(log))
    throw Error('Missing NuGet audit data or blocking NuGet advisory')
}

export function auditPackages(lock, bytes, pin, log, now = Date.now()) {
  if (!hex.test(pin) || sha(bytes) !== pin) throw Error('Unapproved offline CUA audit')
  const proof = JSON.parse(bytes)
  const settings = proof.restoreAuditProperties
  const start = Date.parse(proof.checkedAt)
  const end = Date.parse(proof.validUntil)
  if (
    proof.schema !== 'ag-cua-audit/1' ||
    proof.source !== advisorySource ||
    proof.lockSHA256 !== sha(lock) ||
    proof.restoreExitCode !== 0 ||
    proof.restoreLogSHA256 !== sha(log) ||
    settings?.enableAudit !== 'true' ||
    settings.auditMode !== 'all' ||
    settings.auditLevel !== 'low' ||
    !(start <= now && now < end) ||
    new Date(start).toISOString() !== proof.checkedAt ||
    new Date(end).toISOString() !== proof.validUntil
  )
    throw Error('Missing, stale or mismatched offline CUA audit evidence')
  checkAuditLog(log.toString('utf8'))
  const packages = Object.entries(JSON.parse(lock).dependencies[framework])
  if (!packages.length || !proof.packages || Object.keys(proof.packages).length !== packages.length)
    throw Error('Incomplete offline CUA audit coverage')
  return packages.map(([id, { resolved, contentHash }]) => {
    const key = id + '/' + resolved
    const entry = proof.packages[key]
    if (entry?.sha512 !== contentHash || typeof entry.sha256 !== 'string' || !hex.test(entry.sha256))
      throw Error('Missing audited NuGet package: ' + key)
    // NuGet's lock contentHash and a digest of the signed archive have
    // different roles. Check the archive before exposing it to MSBuild.
    return { name: (id + '.' + resolved + '.nupkg').toLowerCase(), hash: entry.sha256 }
  })
}

export async function inputFile(root, name) {
  const file = join(root, name)
  if (
    basename(name) !== name ||
    !(await lstat(root)).isDirectory() ||
    !(await lstat(file)).isFile() ||
    (await realpath(file)) !== file
  )
    throw Error('Expected a regular offline CUA input: ' + name)
  return readFile(file)
}

export async function offlineRestore(work, root, lock, env = process.env) {
  const pin = env.AG_CUA_AUDIT_SHA256
  if (!hex.test(pin)) throw Error('Missing independent AG_CUA_AUDIT_SHA256 for offline packaging')
  const log = await inputFile(root, 'restore.log')
  const packages = auditPackages(lock, await inputFile(root, 'audit.json'), pin, log)
  const warnings = log.toString('utf8').match(/\bNU190[12]\b/gi)
  if (warnings) console.warn('Review advisories in the approved CUA restore.log:', ...new Set(warnings))
  const feed = join(work, 'feed')
  const config = join(work, 'NuGet.Config')
  // Avoid XML, NuGet variable, MSBuild property and source-list expansion.
  const local = process.platform === 'win32' ? /^[a-z]:\\[a-z0-9_. \\-]+$/i : /^\/[a-z0-9_. /-]+$/i
  if (!local.test(work) || (await realpath(work)) !== work)
    throw Error('Use a simple local Windows path for offline CUA scratch')
  await mkdir(feed)
  for (const { name, hash } of packages) {
    const data = await inputFile(root, name)
    if (sha(data) !== hash) throw Error('Offline NuGet archive mismatch: ' + name)
    await writeFile(join(feed, name), data, { flag: 'wx' })
  }
  await writeFile(
    config,
    '<configuration><packageSources><clear/><add key="locked" value="' +
      feed +
      '"/></packageSources><fallbackPackageFolders><clear/></fallbackPackageFolders></configuration>',
    { flag: 'wx' }
  )
  // In particular, do not inherit NuGet sources, plugins, user config,
  // fallback folders, MSBuild overrides or warning suppression settings.
  const keep =
    /^(path|pathext|systemdrive|systemroot|windir|comspec|programfiles(?:\(x86\))?|programw6432|dotnet_root)$/i
  const system = Object.fromEntries(
    Object.keys(env)
      .filter(key => keep.test(key))
      .map(key => [key, env[key]])
  )
  return {
    ...system,
    ...auditSettings,
    TEMP: work,
    TMP: work,
    TMPDIR: work,
    USERPROFILE: work,
    HOME: work,
    APPDATA: join(work, 'roaming'),
    LOCALAPPDATA: join(work, 'local'),
    DOTNET_CLI_HOME: work,
    DOTNET_NOLOGO: '1',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false',
    DOTNET_SKIP_WORKLOAD_INTEGRITY_CHECK: 'true',
    DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: 'true',
    DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
    NUGET_CERT_REVOCATION_MODE: 'offline',
    NUGET_HTTP_CACHE_PATH: join(work, 'http'),
    NUGET_PACKAGES: join(work, 'packages'),
    NUGET_PLUGINS_CACHE_PATH: join(work, 'plugins'),
    NUGET_SCRATCH: join(work, 'scratch'),
    RestoreConfigFile: config,
    RestoreSources: feed,
    ImportDirectoryBuildTargets: 'false',
    ImportDirectoryPackagesProps: 'false',
    RestoreIgnoreFailedSources: 'false',
    RestoreDisableParallel: 'true',
    UseSharedCompilation: 'false',
    MSBUILDDISABLENODEREUSE: '1',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1'
  }
}
