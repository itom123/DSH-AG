import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Run the shared writer with a memory filesystem and no child-process capability.
const script = readFileSync(new URL('../scripts/build-pnpm.mjs', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '')
  .replace(/^export /gm, '')
  .replaceAll('import.meta', 'meta')
const inputs = ['{"packageManager":"pnpm@9.15.9"}\n', 'locked\n', 'ignore-scripts=true\n']
const digest = createHash('sha256').update(inputs.join('\n')).digest('hex')
const root = '/job/desktop'
const stage = root + '/.tmp-runtime'
const tool = '/tool/bin/pnpm.cjs'

function fixture(platform: string) {
  const files = new Map([
    [root + '/package.json', inputs[0]],
    [root + '/pnpm-lock.yaml', inputs[1]],
    [root + '/.npmrc', inputs[2]],
    ['/tool/package.json', '{"name":"pnpm","version":"9.15.9","bin":{"pnpm":"bin/pnpm.cjs"}}']
  ])
  const env = {
    AG_BUILD_WT: '/job',
    PNPM_CJS: tool,
    npm_config_offline: 'true',
    npm_config_store_dir: '/job/store'
  }
  const calls: string[][] = []
  let fail = false
  const sandbox = {
    ...posix,
    createHash,
    meta: { dirname: root + '/scripts' },
    process: { platform, env, cwd: () => root, execPath: '/tool/node' },
    realpathSync: (p: string) => p,
    existsSync: (p: string) => files.has(p),
    readFileSync: (p: string) => files.get(p),
    mkdirSync(p: string, { recursive }: { recursive: boolean }) {
      assert.equal(p, stage)
      if (!recursive && files.has(p)) throw Error('reused')
      files.set(p, '')
    },
    copyFileSync(from: string, to: string) {
      files.set(to, files.get(from)!)
    },
    writeFileSync(p: string, data: string, { flag }: { flag: string }) {
      if (flag === 'wx' && files.has(p)) throw Error('stale stamp')
      files.set(p, data)
    },
    execFileSync(
      exe: string,
      argv: string[],
      opts: { cwd: string; windowsHide: boolean; env: NodeJS.ProcessEnv }
    ) {
      assert.equal(exe, '/tool/node')
      assert.equal(opts.cwd, stage)
      assert.equal(opts.windowsHide, true)
      assert.equal(opts.env.CI, '1')
      assert.equal(opts.env.npm_config_manage_package_manager_versions, 'false')
      calls.push([...argv])
      if (fail) throw Error('install failed')
      files.set(stage + '/node_modules/@deepseek-ai/dsh/package.json', '{}')
    }
  }
  const install = runInNewContext(script + '\ninstallRuntime', sandbox)
  return { files, calls, env, install, reject: () => (fail = true) }
}

for (const os of ['win32', 'darwin']) {
  test(os + ' seeds only a new production runtime and the normal build reuses it', () => {
    const { files, calls, install } = fixture(os)
    install((dir: string) => {
      assert.equal(dir, stage)
      assert.equal(calls.length, 1)
      assert.equal(files.has(stage + '/.fingerprint'), false)
      return true
    })
    assert.deepEqual(calls, [
      [
        tool,
        'install',
        '--prod',
        '--frozen-lockfile',
        '--ignore-scripts',
        '--reporter=append-only',
        '--offline',
        '--store-dir',
        '/job/store',
        '--package-import-method=copy',
        '--ignore-workspace'
      ]
    ])
    for (const name of ['package.json', 'pnpm-lock.yaml', '.npmrc'])
      assert.equal(files.get(stage + '/' + name), files.get(root + '/' + name))
    assert.equal(files.get(stage + '/.fingerprint'), digest)
    assert.throws(() => install(() => true), /reused/)
    install()
    assert.equal(calls.length, 1)
  })
}

test('failed, partial and ambiguous seeds cannot publish the install fingerprint', () => {
  for (const verify of [() => false, () => Promise.resolve(true), () => undefined]) {
    const { files, install } = fixture('darwin')
    assert.throws(() => install(verify), /Incomplete/)
    assert.equal(files.has(stage + '/.fingerprint'), false)
    assert.throws(() => install(() => true), /reused/)
  }
  for (const file of ['pnpm-lock.yaml', 'node_modules/@deepseek-ai/dsh/package.json']) {
    const f = fixture('darwin')
    assert.throws(() => f.install(() => f.files.delete(stage + '/' + file)), /Incomplete/)
    assert.equal(f.files.has(stage + '/.fingerprint'), false)
  }
  const { files, reject, install } = fixture('win32')
  reject()
  assert.throws(() => install(() => true), /install failed/)
  assert.equal(files.has(stage + '/.fingerprint'), false)
})

test('refuse stale stamps, foreign paths and online seed context', () => {
  const { files, install } = fixture('win32')
  assert.throws(
    () =>
      install(() => {
        files.set(stage + '/.fingerprint', 'foreign')
        return true
      }),
    /stale stamp/
  )
  assert.equal(files.get(stage + '/.fingerprint'), 'foreign')
  for (const patch of [
    { AG_BUILD_WT: '/wrong' },
    { npm_config_offline: 'false' },
    { npm_config_store_dir: 'relative' }
  ]) {
    const f = fixture('win32')
    Object.assign(f.env, patch)
    assert.throws(() => f.install(() => true), /context/)
    assert.equal(f.calls.length, 0)
    assert.equal(f.files.has(stage), false)
  }
})
