// A single scenario per disposable driver. Neither a journal-shaped string
// nor an environment variable can opt a generic Playwright call into this path.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path, { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { fileHash, json, paths, pinned, root, sha, trees } from '../../scripts/origin-inputs.mjs'
import {
  customerScratch,
  launchCount,
  needsChat,
  screenOptions,
  screenWitness
} from '../../scripts/qa-customer.mjs'
import { screenArgs } from '../../scripts/qa-screens.mjs'
import peer from './customer-peer.cjs'
import journal from './host-journal.cjs'
import hostnet from './customer-hostnet.cjs'
import policy from './playwright-policy.cjs'

const permits = new WeakMap()
const digest = /^[a-f0-9]{64}$/
function requireScreen(ok) {
  // Never include launch options, the challenge or a local path in diagnostics.
  if (!ok) throw Error('Unverified isolated screen launch')
}
function canonical(file) {
  requireScreen(realpathSync(file) === file && !/[\0\r\n"]/.test(file))
  return lstatSync(file)
}
function checkFile(file, expected) {
  requireScreen(digest.test(expected) && canonical(file).isFile() && fileHash(file) === expected)
}

// test-mac stages xml1 and checks the parsed dictionary before signing. Also
// require its exact external pin and these unique keys in the driver itself.
export function checkMacPlist(xml) {
  requireScreen(
    !/<!ENTITY|<!--|<key>NS(?:Camera|Microphone|AudioCapture|Bluetooth).*UsageDescription<\/key>/i.test(xml)
  )
  for (const [key, value] of Object.entries({
    LSUIElement: '<true/>',
    LSBackgroundOnly: '<true/>',
    CFBundleIdentifier: '<string>org.getag.qa.isolated</string>',
    CFBundleName: '<string>AG Capture</string>',
    CFBundleDisplayName: '<string>AG Capture</string>',
    NSQuitAlwaysKeepsWindows: '<false/>'
  })) {
    const parts = xml.split('<key>' + key + '</key>')
    requireScreen(parts.length === 2 && parts[1].trimStart().startsWith(value))
  }
}

export function platformSettings(platform, arch, parent, desktop, scratch, path) {
  const mac = platform === 'darwin'
  requireScreen(mac ? arch === 'arm64' : platform === 'win32' && arch === 'x64')
  requireScreen(path.isAbsolute(desktop) && path.normalize(desktop) === desktop)
  if (mac) {
    const tmp = path.dirname(parent.TMPDIR + 'x')
    const home = path.join(tmp, 'home')
    const bundle = path.join(tmp, 'AG Capture.app/Contents')
    const shell = path.join(bundle, 'MacOS/Electron')
    requireScreen(
      /^ag-capture-[a-zA-Z0-9]{6}$/.test(path.basename(tmp)) &&
        path.isAbsolute(tmp) &&
        path.normalize(tmp) === tmp &&
        !/^\/(?:\/|Volumes\/|Network\/)/.test(tmp) &&
        parent.TMPDIR === tmp + '/' &&
        parent.HOME === home &&
        parent.CFFIXED_USER_HOME === home &&
        parent.AG_QA_ELECTRON === shell &&
        digest.test(parent.AG_SCREEN_MAC_SHA256) &&
        digest.test(parent.AG_SCREEN_PLIST_SHA256)
    )
    return {
      shell,
      shellSHA: parent.AG_SCREEN_MAC_SHA256,
      plist: path.join(bundle, 'Info.plist'),
      plistSHA: parent.AG_SCREEN_PLIST_SHA256,
      tmp,
      env: { LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
    }
  }
  const system = parent.SystemRoot
  requireScreen(
    /^[A-Za-z]:\\Windows$/i.test(system) &&
      /^[A-Za-z]:\\[^\\]/.test(desktop) &&
      !/[:"/\0\r\n]/.test(desktop.slice(2)) &&
      parent.TEMP === scratch &&
      parent.TMP === scratch &&
      !parent.AG_QA_ELECTRON &&
      !parent.AG_SCREEN_MAC_SHA256 &&
      !parent.AG_SCREEN_PLIST_SHA256
  )
  return {
    shell: path.join(desktop, 'node_modules/electron/dist/electron.exe'),
    shellSHA: policy.winShell,
    tmp: scratch,
    env: { SystemRoot: system, WINDIR: system, PATH: path.join(system, 'System32') }
  }
}

export function screenCommand(name, customer, args, pins) {
  needsChat(name)
  const full = pins?.full === true
  if (!pins) requireScreen(same(args, screenArgs(name)))
  if (pins) {
    requireScreen(
      pins.name === name &&
        customer === pins.customer &&
        digest.test(pins.buildSHA) &&
        args[0] === (full ? '--origin-customer=' : '') + pins.buildSHA
    )
    args = args.slice(1)
  }
  if (customer) screenOptions(args, name)
  else requireScreen(!full && !args.includes('--customer') && same(args, screenArgs(name)))
}

// This is a separate precondition for the native driver and batch capture.
// Never collect a partial batch or substitute a reduced appearance check.
export function checkScreenObserver(platform, name) {
  if (platform === 'win32' && name === 'appearance')
    throw Error('HOLD: Windows window artwork observer not approved')
}

// Behind the independent HOLD. Authenticate both inputs before executing any
// verifier code, then keep the original module and remeasure on every check.
function appearanceInputs(files, record, buildSHA) {
  const load = createRequire(import.meta.url)
  const verifier = join(import.meta.dirname, 'appearance-binding.cjs')
  let entry, verify
  return () => {
    checkFile(record, buildSHA)
    for (const name of ['appearance-binding.cjs', 'appearance-inputs.json']) {
      const file = join(import.meta.dirname, name)
      const expected = Object.getOwnPropertyDescriptor(files, 'desktop/tests/lab/' + name)?.value
      const stat = lstatSync(file, { bigint: true })
      requireScreen(stat.nlink === 1n && stat.ino > 0n && realpathSync.native(file) === file)
      checkFile(file, expected)
    }
    requireScreen(load.resolve(verifier) === verifier)
    if (!entry) {
      requireScreen(!Object.hasOwn(load.cache, verifier))
      verify = load(verifier)
      entry = load.cache[verifier]
    }
    requireScreen(
      entry?.loaded === true &&
        entry.filename === verifier &&
        load.cache[verifier] === entry &&
        entry.exports === verify &&
        typeof verify === 'function'
    )
    verify(files)
  }
}

// One disposable screen driver. Only an admitted creation can claim its
// phase. The fourth claim expires with that launch's shutdown witness.
let appearance
export function takeAppearanceStart(phase) {
  const active = appearance
  requireScreen(active && !active.claimed && active.phase === phase)
  active.claimed = true
  if (phase !== 'loading-dark') return
  return (dark, size) => {
    requireScreen(
      appearance === active &&
        !active.pending &&
        active.next < 4 &&
        dark === active.next >= 2 &&
        size === active.next % 2
    )
    // A request alone is not a successful sample. Only its own readback
    // can finish this size and permit the next one.
    const confirm = () => {
      requireScreen(appearance === active && active.pending === confirm)
      active.pending = undefined
      active.next++
    }
    active.pending = confirm
    active.check()
    return confirm
  }
}

export function takeScreen(request) {
  const check = permits.get(request)
  permits.delete(request)
  requireScreen(check)
  return check
}

// The dev tier has its own one-use permits. A dev request can never consume a
// packaged permit (permits above), and takeScreen never returns a dev check.
const devPermits = new WeakMap()
export function takeDevScreen(request) {
  const check = devPermits.get(request)
  devPermits.delete(request)
  requireScreen(check)
  return check
}

// Development evidence: the locally built review entry (dist/main/review.mjs)
// in the project's reviewed Electron, with a disposable profile, an isolated
// home and the loopback fixture. Windows x64 and the VI matrix only. Never
// packaged evidence: no AG_SHIPPED, no build record and no screen fixture.
export function devFixture(env = process.env) {
  requireScreen(!process.exitCode && process.execArgv.length === 0)
  requireScreen(process.platform === 'win32' && process.arch === 'x64')
  requireScreen(resolve(process.argv[1]) === join(root, 'tests/lab/electron-native.mjs'))
  const args = process.argv.slice(2)
  requireScreen(same(args, ['--vi']) || same(args, ['--vi', '--english']))
  policy.assertParent(env)
  const out = env.AG_DEV_EVIDENCE_OUT
  const system = env.SystemRoot
  requireScreen(
    env.AG_DEV_EVIDENCE === '1' &&
      env.AG_SHIPPED === undefined &&
      env.AG_SCREEN_FIXTURE === undefined &&
      env.AG_SCREEN_BUILD_SHA256 === undefined &&
      env.AG_QA_ELECTRON === undefined &&
      typeof system === 'string' &&
      /^[A-Za-z]:\\Windows$/i.test(system) &&
      typeof out === 'string' &&
      /^[A-Za-z]:\\[^\\]/.test(out) &&
      !/[:"/\0\r\n]/.test(out.slice(2)) &&
      path.win32.normalize(out) === out
  )
  // Each run writes into a new, empty, canonical evidence directory.
  requireScreen(canonical(out).isDirectory() && readdirSync(out).length === 0)
  const scratch = join(root, '.tmp-native', 'dev')
  mkdirSync(scratch, { recursive: true })
  requireScreen(canonical(scratch).isDirectory())
  const shell = join(root, 'node_modules/electron/dist/electron.exe')
  checkFile(shell, policy.winShell)
  const entry = join(root, 'dist/main/review.mjs')
  requireScreen(existsSync(entry) && canonical(entry).isFile())
  const entrySHA = fileHash(entry)
  checkFile(entry, entrySHA)
  const source = pathToFileURL(entry).href
  const total = args.includes('--english') ? 2 : 1
  let count = 0
  let first
  const launches = []
  return {
    tier: 'dev',
    source,
    scratch,
    shell,
    entrySHA,
    launch({ home, data, bootstrap, id, site, server, options }) {
      const attempt = ++count
      const prelogin = attempt === 1
      if (prelogin) first = { home, bootstrap, site, server }
      requireScreen(
        attempt <= total &&
          (prelogin || launches[attempt - 2]?.shutdown) &&
          home === first.home &&
          bootstrap === first.bootstrap &&
          site === first.site &&
          server === first.server &&
          id === undefined &&
          dirname(home) === scratch &&
          /^ag-shell-[A-Za-z0-9]{6}$/.test(basename(home)) &&
          data === join(home, 'profile') &&
          peer.localOrigin(site) &&
          typeof bootstrap === 'string' &&
          bootstrap.endsWith(
            '\nimport(process.env.AG_TEST_BEFORE_NAME?null:' + JSON.stringify(source) + ')\n'
          )
      )
      const expected = {
        executablePath: shell,
        timeout: 22000,
        args: ['--user-data-dir=' + data, '--disable-background-networking', join(home, 'main.cjs')],
        env: {
          HOME: home,
          USERPROFILE: home,
          TEMP: home,
          TMP: home,
          APPDATA: home,
          LOCALAPPDATA: home,
          SystemRoot: system,
          WINDIR: system,
          PATH: join(system, 'System32'),
          AG_REVIEW_ORIGIN: site,
          AG_DEV_EVIDENCE: '1'
        }
      }
      const request = Object.freeze({
        ...options,
        args: Object.freeze([...options.args]),
        env: Object.freeze({ ...options.env })
      })
      // Once in the policy and once at the spawn seam, as for packaged screens.
      let checks = 0
      const check = actual => {
        requireScreen(!process.exitCode && checks < 2)
        policy.assertParent(env)
        const address = server.address()
        requireScreen(
          server.listening &&
            address?.address === '127.0.0.1' &&
            site === 'http://127.0.0.1:' + address.port &&
            same(actual, expected)
        )
        for (const dir of [root, scratch, out, home, data]) requireScreen(canonical(dir).isDirectory())
        const boot = expected.args.at(-1)
        requireScreen(canonical(boot).nlink === 1)
        checkFile(boot, sha(bootstrap))
        checkFile(shell, policy.winShell)
        checkFile(entry, entrySHA)
        checks++
      }
      devPermits.set(request, check)
      let record
      return {
        tier: 'dev',
        dev: true,
        request,
        proof: undefined,
        network: undefined,
        prelogin,
        started() {
          requireScreen(!devPermits.has(request) && checks === 2 && !record)
          record = {}
          launches.push(record)
        },
        record(shutdown) {
          requireScreen(record && !record.shutdown && !process.exitCode)
          requireScreen(same(shutdown, { code: 0, signal: null, drained: true }))
          record.shutdown = shutdown
        }
      }
    },
    finish() {
      requireScreen(count === total && launches.length === count && launches.every(l => l.shutdown))
      checkFile(entry, entrySHA)
    }
  }
}

export function screenFixture(name, customer) {
  requireScreen(!process.exitCode && process.execArgv.length === 0)
  const witness = screenWitness.getStore()
  const pins = witness?.pins
  requireScreen(
    witness
      ? pins && resolve(process.argv[1]) === join(root, 'scripts/origin-probe.mjs')
      : resolve(process.argv[1]) === join(root, 'tests/lab/electron-native.mjs')
  )
  screenCommand(name, customer, process.argv.slice(2), pins)
  const { platform, arch, env } = process
  const mac = platform === 'darwin'
  const scratch = join(root, pins?.full ? customerScratch : '.tmp-native')
  const settings = () => platformSettings(platform, arch, env, root, scratch, path)
  const target = settings()
  const version = json(join(root, 'package.json')).version
  requireScreen(/^\d+\.\d+\.\d+$/.test(version))
  const p = paths(mac ? 'mac' : 'win', version)
  const buildSHA = pins ? pins.buildSHA : env.AG_SCREEN_BUILD_SHA256
  requireScreen(digest.test(buildSHA) && env.AG_SHIPPED === p.runtime)
  const record = join(pins?.full ? p.customerEvidence : p.evidence, 'build.json')
  const build = pinned(record, buildSHA)
  const a = build.artifacts
  requireScreen(
    build.exit === 0 &&
      build.platform === platform &&
      build.arch === arch &&
      build.version === version &&
      build.installedLauncher === false &&
      a.customer !== a.review
  )
  const entry = customer ? p.asar : join(p.dist, 'main/review.mjs')
  const source = pathToFileURL(customer ? join(entry, 'main/index.mjs') : entry).href
  const checkArt = !mac && name === 'appearance' ? appearanceInputs(build.files, record, buildSHA) : undefined
  const fixtures = [
    'host-journal.cjs',
    'customer-peer.cjs',
    'customer-hostnet.cjs',
    'customer-hostnet-preload.mjs',
    'screen-launch.mjs',
    'electron-native.mjs',
    'owned-process.mjs',
    'owned-playwright.cjs',
    'playwright-policy.cjs',
    'playwright-launcher.cjs',
    'playwright-owner.cjs',
    'screens.mjs',
    'screen-graph.mjs',
    'screen-status.mjs',
    'screen-branding.mjs',
    'screen-appearance.mjs',
    'screen-indicators.mjs',
    'screen-approvals.mjs',
    'screen-models.mjs',
    'screen-mark.mjs',
    'screen-lifecycle.mjs',
    ...(name === 'appearance' ? ['appearance-host.cjs'] : [])
  ]
  const verify = () => {
    policy.assertParent(env)
    requireScreen(
      env.AG_SHIPPED === p.runtime &&
        same(settings(), target) &&
        canonical(root).isDirectory() &&
        canonical(target.tmp).isDirectory() &&
        canonical(p.runtime).isDirectory() &&
        canonical(scratch).isDirectory()
    )
    if (mac) {
      checkFile(target.plist, target.plistSHA)
      checkMacPlist(readFileSync(target.plist, 'utf8'))
    }
    checkFile(target.shell, target.shellSHA)
    checkFile(p.node, a.node)
    hostnet.checkHost(p.runtime, checkFile)
    checkFile(join(p.runtime, hostnet.workspaceFile), hostnet.WORKSPACE)
    checkFile(entry, customer ? a.asar : a.review)
    for (const file of fixtures)
      checkFile(join(import.meta.dirname, file), build.files['desktop/tests/lab/' + file])
    for (const file of ['origin-probe.mjs', 'origin-inputs.mjs', 'qa-customer.mjs', 'qa-screens.mjs'])
      checkFile(join(root, 'scripts', file), build.files['desktop/scripts/' + file])
    checkArt?.()
  }
  verify()
  if (pins) requireScreen(target.shellSHA === pins.shellSHA && target.plistSHA === pins.plistSHA)
  else requireScreen(same(trees(p.runtime)[0], a.runtime))
  if (!customer) requireScreen(same(trees(p.dist)[0], a.dist))
  let count = 0
  let first
  const launches = []
  return {
    source,
    scratch,
    shell: target.shell,
    launch({ home, data, bootstrap, id, site, server, options }) {
      const attempt = ++count
      const prelogin = attempt === 1
      if (prelogin) first = { home, bootstrap, id, site, server }
      requireScreen(
        attempt <= launchCount(name) &&
          (prelogin || launches[attempt - 2]?.shutdown) &&
          home === first.home &&
          bootstrap === first.bootstrap &&
          id === first.id &&
          site === first.site &&
          server === first.server &&
          dirname(home) === scratch &&
          /^ag-shell-[A-Za-z0-9]{6}$/.test(basename(home)) &&
          data ===
            join(home, customer ? 'AG Desktop' : name === 'branding' ? 'AG Desktop Review' : 'profile') &&
          peer.localOrigin(site) &&
          /^[a-f0-9]{32}$/.test(id)
      )
      const network = hostnet.arm({
        screen: name,
        attempt,
        home,
        site,
        nodeSHA: a.node,
        buildSHA,
        review: !customer
      })
      const file = join(home, 'screen-host-' + attempt + '.json')
      const proof = journal.launch({
        file,
        root,
        data,
        shipped: p.runtime,
        source,
        guard: network.guard,
        scenario: prelogin ? 'prelogin' : 'screen'
      })
      const request = Object.freeze({
        ...options,
        args: Object.freeze([...options.args]),
        env: Object.freeze({ ...options.env, ...proof.env })
      })
      const expected = {
        executablePath: target.shell,
        timeout: 22000,
        ...(name === 'appearance' && { colorScheme: null }),
        args: [
          '--user-data-dir=' + data,
          '--disable-background-networking',
          ...(mac
            ? [
                '--noerrdialogs',
                '--use-mock-keychain',
                '--disable-breakpad',
                '--disable-crash-reporter',
                '--mute-audio',
                '--disable-renderer-backgrounding',
                '--disable-background-timer-throttling',
                '--disable-backgrounding-occluded-windows'
              ]
            : []),
          ...(name === 'approvals' ? ['--force-device-scale-factor=1'] : []),
          join(home, 'main.cjs')
        ],
        env: {
          HOME: home,
          USERPROFILE: home,
          TEMP: home,
          TMP: home,
          APPDATA: home,
          LOCALAPPDATA: home,
          ...(mac && { CFFIXED_USER_HOME: home, TMPDIR: home + '/' }),
          ...target.env,
          AG_REVIEW_ORIGIN: site,
          AG_SCREEN_FIXTURE: id,
          ...proof.env,
          ...(!customer && { AG_SHIPPED: p.runtime }),
          ...(name === 'appearance' && attempt >= 3 && { AG_TEST_LOADING: '1' })
        }
      }
      let checks = 0
      const check = actual => {
        requireScreen(!process.exitCode && checks < 2)
        const address = server.address()
        requireScreen(
          server.listening &&
            address?.address === '127.0.0.1' &&
            site === 'http://127.0.0.1:' + address.port &&
            same(actual, expected) &&
            !existsSync(file) &&
            screenWitness.getStore() === witness
        )
        for (const dir of [home, data, join(home, 'Documents E')]) requireScreen(canonical(dir).isDirectory())
        if (prelogin) {
          const folder = join(home, 'Documents E')
          requireScreen(same(readdirSync(folder), ['counts.csv']))
          const sample = join(folder, 'counts.csv')
          requireScreen(canonical(sample).nlink === 1)
          checkFile(sample, sha('label,count\norchid,17\niris,26\n'))
          requireScreen(same(readdirSync(data), customer ? [] : ['ag-language']))
          if (!customer) checkFile(join(data, 'ag-language'), sha('zh'))
        }
        const boot = expected.args.at(-1)
        requireScreen(canonical(boot).nlink === 1)
        checkFile(boot, sha(bootstrap))
        verify()
        checks++
      }
      const ready = witness?.(request)
      permits.set(request, check)
      let record
      return {
        request,
        proof,
        network,
        prelogin,
        started() {
          requireScreen(!permits.has(request) && checks === 2 && !record)
          record = { attest: ready?.() }
          if (checkArt) {
            requireScreen(!appearance)
            const phase = ['login-light', 'login-dark', 'loading-light', 'loading-dark'][attempt - 1]
            appearance = { record, phase, check: checkArt, next: 0 }
          }
          launches.push(record)
        },
        record(shutdown, evidence) {
          requireScreen(record && !record.shutdown && !process.exitCode)
          if (checkArt) {
            const active = appearance
            requireScreen(active?.record === record)
            appearance = undefined
            requireScreen(
              active.claimed &&
                !active.pending &&
                active.next === (attempt === 4 ? 4 : 0) &&
                same(shutdown, { code: 0, signal: null, drained: true, hosts: prelogin ? 0 : 1 })
            )
          }
          record.attest?.(shutdown, evidence)
          record.network = evidence
          record.shutdown = shutdown
        }
      }
    },
    finish(report, traffic) {
      requireScreen(
        count === launchCount(name) && launches.length === count && launches.every(l => l.shutdown)
      )
      checkArt?.()
      hostnet.replay(launches, name, a.node, buildSHA, report, !customer, traffic)
    }
  }
}
