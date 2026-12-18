import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'

const { buildPnpm, windowsOffline } = await import(new URL('../scripts/build-pnpm.mjs', import.meta.url).href)
const { auditPackages, checkAuditLog, offlineRestore } = await import(
  new URL('../scripts/cua-offline.mjs', import.meta.url).href
)

async function scratch(t: TestContext) {
  const root = await realpath(tmpdir())
  const dir = await mkdtemp(join(root, 'ag-inputs-'))
  t.after(async () => {
    assert.equal(await realpath(dir), dir)
    assert.equal(dirname(dir), root)
    await rm(dir, { recursive: true })
  })
  return dir
}

test('package scripts use the build manager and retain the separate runtime dependency', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.packageManager, 'pnpm@9.15.9')
  assert.equal(pkg.dependencies.pnpm, '11.28.5')
  for (const key of ['dev', 'package:win', 'package:review', 'package:mac'])
    assert.match(pkg.scripts[key], /^node scripts\/build-pnpm\.mjs && /)
  assert.equal(pkg.scripts.build, 'vite build && node scripts/build.mjs')
})

test('manager selection ignores PATH and rejects the wrong package, version or entry without execution', async t => {
  const root = await scratch(t)
  async function manager(version: string, name = 'pnpm') {
    const dir = join(root, name + ' ' + version)
    await mkdir(join(dir, 'bin'), { recursive: true })
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ name, version, bin: { pnpm: 'bin/pnpm.cjs' } })
    )
    const entry = join(dir, 'bin/pnpm.cjs')
    await writeFile(entry, 'throw Error("fixture must never execute")')
    return entry
  }
  const build = await manager('9.15.9')
  const runtime = await manager('11.28.5')
  const other = await manager('9.15.9', 'other')
  const shim = join(dirname(build), 'fake-pnpm.cjs')
  await writeFile(shim, '')
  assert.equal(buildPnpm({ npm_execpath: build, PATH: dirname(runtime) }), build)
  assert.equal(buildPnpm({ PNPM_CJS: build, npm_execpath: runtime }), build)
  for (const bad of [runtime, other, shim, 'pnpm.cjs', '']) {
    assert.throws(() => buildPnpm({ npm_execpath: bad }), /pnpm@9\.15\.9/)
    assert.throws(() => buildPnpm({ PNPM_CJS: bad, npm_execpath: build }), /pnpm@9\.15\.9/)
  }
  assert.throws(() => buildPnpm({ PATH: dirname(build) }), /PNPM_CJS/)
})

test('Windows snapshot, offline switch or requested audit all require offline inputs, Mac stays separate', () => {
  for (const env of [
    { AG_BUILD_WT: 'snapshot', npm_config_offline: 'false' },
    { npm_config_offline: 'true' },
    { NPM_CONFIG_OFFLINE: '1' },
    { AG_CUA_AUDIT_SHA256: '' }
  ]) {
    assert.equal(windowsOffline(env, 'win32'), true)
    assert.equal(windowsOffline(env, 'darwin'), false)
  }
})

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const json = (data: unknown) => Buffer.from(JSON.stringify(data))
const archive = Buffer.from('synthetic package bytes')
const lock = json({
  dependencies: {
    '.NETFramework,Version=v4.8': { Fixture: { resolved: '1.0.0', contentHash: 'fixture-content-hash' } }
  }
})
const log = Buffer.from('synthetic restore log')
const proof = {
  schema: 'ag-cua-audit/1',
  source: 'https://api.nuget.org/v3/index.json',
  checkedAt: new Date(Date.now() - 60000).toISOString(),
  validUntil: new Date(Date.now() + 60000).toISOString(),
  lockSHA256: sha(lock),
  restoreExitCode: 0,
  restoreLogSHA256: sha(log),
  restoreAuditProperties: { enableAudit: 'true', auditMode: 'all', auditLevel: 'low' },
  packages: { 'Fixture/1.0.0': { sha512: 'fixture-content-hash', sha256: sha(archive) } }
}
const bytes = json(proof)
const pin = sha(bytes)

test('audit approval binds the lock, archive list, independent digest, restore log and review interval', () => {
  assert.deepEqual(auditPackages(lock, bytes, pin, log), [
    { name: 'fixture.1.0.0.nupkg', hash: sha(archive) }
  ])
  for (const delta of [
    { lockSHA256: sha(archive) },
    { source: 'local' },
    { restoreExitCode: 1 },
    { restoreAuditProperties: { ...proof.restoreAuditProperties, enableAudit: 'false' } },
    { restoreAuditProperties: { ...proof.restoreAuditProperties, auditMode: 'direct' } },
    { packages: {} },
    { packages: { 'Fixture/1.0.0': { sha512: 'changed', sha256: sha(archive) } } }
  ]) {
    const changed = json({ ...proof, ...delta })
    assert.throws(() => auditPackages(lock, changed, sha(changed), log))
  }
  assert.throws(() => auditPackages(lock, bytes, sha(log), log))
  assert.throws(() => auditPackages(lock, bytes, pin, archive))
  assert.throws(() => auditPackages(lock, bytes, pin, log, Date.parse(proof.checkedAt) - 1))
  assert.throws(() => auditPackages(lock, bytes, pin, log, Date.parse(proof.validUntil)))
})

test('missing vulnerability data and blocking advisories fail even on exit zero', () => {
  for (const code of ['NU1900', 'NU1903', 'NU1904', 'NU1905']) {
    const warning = Buffer.from('warning ' + code + ': fixture')
    const changed = json({ ...proof, restoreLogSHA256: sha(warning) })
    assert.throws(() => auditPackages(lock, changed, sha(changed), warning), /NuGet/)
    assert.throws(() => checkAuditLog(warning.toString()), /NuGet/)
  }
  assert.throws(() => checkAuditLog('  '), /NuGet/)
  checkAuditLog('warning NU1901 and warning NU1902')
})

test('a private local feed admits only approved bytes and excludes ambient restore and audit overrides', async t => {
  const root = await scratch(t)
  const work = await scratch(t)
  const env = {
    AG_CUA_AUDIT_SHA256: pin,
    DOTNET_CLI_HOME: 'ambient',
    DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'true',
    DOTNET_SKIP_WORKLOAD_INTEGRITY_CHECK: 'false',
    NUGET_PACKAGES: 'ambient',
    RestoreAdditionalProjectSources: 'https://invalid.example',
    RestoreConfigFile: 'ambient',
    NuGetAudit: 'false',
    NoWarn: 'NU1900',
    WarningsNotAsErrors: 'NU1903'
  }
  await assert.rejects(offlineRestore(work, root, lock, {}), /AG_CUA_AUDIT_SHA256/)
  await writeFile(join(root, 'audit.json'), bytes)
  await writeFile(join(root, 'restore.log'), log)
  await writeFile(join(root, 'extra.nupkg'), archive)
  await assert.rejects(offlineRestore(await scratch(t), root, lock, env), /ENOENT/)
  const file = 'fixture.1.0.0.nupkg'
  await writeFile(join(root, file), 'damaged')
  await assert.rejects(offlineRestore(await scratch(t), root, lock, env), /archive mismatch/)
  await writeFile(join(root, file), archive)
  const result = await offlineRestore(work, root, lock, env)
  const feed = join(work, 'feed')
  assert.equal(result.RestoreSources, feed)
  assert.deepEqual(await readdir(feed), [file])
  assert.deepEqual(await readFile(join(feed, file)), archive)
  assert.equal(result.NUGET_PACKAGES, join(work, 'packages'))
  assert.equal(result.NUGET_CERT_REVOCATION_MODE, 'offline')
  assert.equal(result.DOTNET_CLI_HOME, work)
  assert.equal(result.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH, 'false')
  assert.equal(result.DOTNET_SKIP_WORKLOAD_INTEGRITY_CHECK, 'true')
  assert.equal(result.DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE, 'true')
  assert.equal(result.NuGetAudit, 'true')
  assert.equal(result.NuGetAuditMode, 'all')
  assert.equal(result.WarningsAsErrors, 'NU1900;NU1903;NU1904;NU1905')
  for (const key of ['NoWarn', 'WarningsNotAsErrors', 'RestoreAdditionalProjectSources'])
    assert.equal(result[key], undefined)
  const config = await readFile(result.RestoreConfigFile, 'utf8')
  assert.ok(config.includes('<packageSources><clear/><add key="locked" value="' + feed + '"/>'))
  assert.doesNotMatch(config, /https?:|ambient/i)
})
