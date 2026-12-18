import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { extractFile } from '@electron/asar'
import { getCurrentFuseWire, FuseV1Options as F, FuseState } from '@electron/fuses'
import { output, packageInfo, root, sha } from './runtime.mjs'
import { installFolderLimit } from './installer-plan.mjs'

const siteCheck = process.argv.slice(2).includes('--site-check')
if (process.argv.slice(2).some(arg => arg !== '--site-check')) throw Error('Unknown smoke test option')
const base = realpathSync(tmpdir())
const temp = await mkdtemp(join(base, 'AG-Install-'))
const directory = join(temp, 'payload')
const stage = join(output, 'Windows', 'AG Desktop')
const setup = join(output, 'Windows', 'AG-Desktop-' + packageInfo.version + '-win-x64-setup.exe')
const receipt = { version: packageInfo.version, files: 0, bytes: 0 }
const evidence = join(output, 'evidence')

async function waitUntil(check, timeout = 50000) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    const value = check()
    if (value) return value
    await delay(200)
  }
  throw Error('Timeout waiting for setup, startup or removal')
}
async function installer(bin, args, expected = 0) {
  // NSIS writes its plug-in folder and the uninstaller's running copy
  // (~nsuN.tmp\Un.exe) to TEMP. Keep both inside this fixture so the final
  // cleanup removes them instead of leaving them in the account's TEMP.
  const p = spawn(bin, args, {
    cwd: temp,
    env: { ...process.env, TEMP: temp, TMP: temp },
    windowsHide: true,
    stdio: 'ignore',
    windowsVerbatimArguments: true
  })
  const [status] = await once(p, 'exit')
  assert.equal(status, expected)
}
// The smoke directory has a longer prefix than the compiler's staging
// junction. Measure names only, before invoking the installer.
function smokeLimit(dir) {
  let limit = installFolderLimit('Uninstall.exe'.length, 0)
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    assert.ok(entry.isDirectory() || entry.isFile(), 'Unexpected stage entry')
    const path = join(dir, entry.name)
    const length = relative(stage, path).length
    limit = entry.isDirectory()
      ? Math.min(limit, installFolderLimit(0, length), smokeLimit(path))
      : Math.min(limit, installFolderLimit(length, 0))
  }
  return limit
}
function compare(p) {
  for (const entry of readdirSync(p, { withFileTypes: true })) {
    const source = join(p, entry.name)
    const dest = join(directory, relative(stage, source))
    assert.equal(entry.isSymbolicLink(), false)
    if (entry.isDirectory()) compare(source)
    else {
      assert.ok(existsSync(dest), 'Missing ' + relative(stage, source))
      assert.equal(sha(readFileSync(source)), sha(readFileSync(dest)), relative(stage, source))
      receipt.bytes += statSync(dest).size
      receipt.files++
    }
  }
}
// NSIS /S deliberately omits HKCU and the user's Start menu. Test the same
// shortcut instruction against the installed client inside our temporary
// directory. Windows resolves the new .lnk, uninstaller and both app icons.
function isolatedShortcut() {
  const file = join(root, 'scripts/setup.nsi')
  const template = readFileSync(file, 'utf8')
  const editions = template.match(/^!define AGEDITION .+$/gm)
  assert.deepEqual(editions, ['!define AGEDITION "AG Desktop Managed"', '!define AGEDITION "AG Desktop"'])
  assert.match(template, /^!else\r?\n!define AGEDITION "AG Desktop"$/m)
  const statements = template
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('CreateShortCut '))
  const line =
    'CreateShortCut "$PLUGINSDIR\\AG Desktop.lnk" "$INSTDIR\\AG Desktop.exe" "" "$INSTDIR\\AG Desktop.exe" 0 SW_SHOWNORMAL "" "AG_>"'
  assert.deepEqual(
    statements,
    [line.replaceAll('AG Desktop', '${AGEDITION}')],
    'Review the installer shortcut before reuse'
  )
  const source = join(temp, 'shortcut.nsi')
  const compile = process.env.MAKENSIS || join(root, '../.tmp-ag-lab/nsis-3.13/Bin/makensis.exe')
  writeFileSync(
    source,
    [
      'Unicode true',
      'RequestExecutionLevel user',
      'SilentInstall silent',
      'OutFile "shortcut.exe"',
      'Section',
      'StrCpy $INSTDIR "$EXEDIR\\payload"',
      'SetOutPath "$INSTDIR"',
      line.replace('$PLUGINSDIR', '$EXEDIR'),
      'IfErrors 0 +2',
      'SetErrorLevel 1',
      'SectionEnd'
    ].join('\r\n') + '\r\n',
    { flag: 'wx' }
  )
  execFileSync(compile, ['/NOCD', '/INPUTCHARSET', 'UTF8', '/V2', source], { cwd: temp, windowsHide: true })
  execFileSync(join(temp, 'shortcut.exe'), [], { cwd: temp, windowsHide: true, timeout: 15000 })
}
function installedIcons(pid) {
  const info = JSON.parse(
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        join(root, 'tests/lab/shell-icons.ps1'),
        '-ApplicationId',
        String(pid)
      ],
      { cwd: temp, windowsHide: true, encoding: 'utf8', timeout: 40000 }
    ).replace(/^\uFEFF/, '')
  )
  assert.ok(info.title === 'AG_>' && info.product === 'AG_>' && info.description === 'AG_>')
  assert.equal(Object.keys(info.sizes).length, 10)
  assert.deepEqual(Object.keys(info.pixels), Object.keys(info.sizes))
  assert.equal(typeof info.systemLight, 'boolean')
  info.hashes = {}
  for (const [key, size] of Object.entries(info.sizes)) {
    assert.match(key, /^shell-(application|uninstall|setup|shortcut|window)-(small|large)$/)
    const png = readFileSync(join(evidence, key + '.png'))
    assert.equal(png.readUInt32BE(), 0x89504e47)
    assert.equal(png.readUInt32BE(16), size)
    info.hashes[key] = sha(png)
    // Files, setup, uninstaller and the shortcut keep one dark mark on a
    // light plate. Only the running window follows the Windows mode. The
    // shell draws its link arrow over the lower left of the shortcut icon.
    const pixels = info.pixels[key]
    const dark = key.startsWith('shell-window-') && !info.systemLight
    const shortcut = key.startsWith('shell-shortcut-')
    const ink = shortcut ? [pixels.g] : [pixels.a, pixels.g]
    assert.ok(pixels.width === size && pixels.height === size && pixels.cornerAlpha === 0, key)
    assert.ok(
      dark ? pixels.plate < 30 && Math.min(...ink) > 175 : pixels.plate > 225 && Math.max(...ink) < 80,
      key
    )
    // With a same-size ICO layer, require its exact plate, ink and alpha,
    // outside the arrow for the shortcut. The AND mask must match unless the
    // shell image list returned an empty one and draws from alpha. Other
    // sizes are shell-scaled and keep only the samples above.
    if (pixels.exact) {
      const [want, other] = dark ? [pixels.dark, pixels.light] : [pixels.light, pixels.dark]
      assert.ok(shortcut ? want.outside === 0 : want.color === 0 && want.alpha === 0, key)
      assert.ok(want.mask === 0 || pixels.maskless, key)
      assert.ok(other.color > 0, key)
    }
  }
  return info
}

async function client() {
  const exe = join(directory, 'AG Desktop.exe')
  const fuses = await getCurrentFuseWire(exe)
  for (const flag of [F.RunAsNode, F.EnableNodeOptionsEnvironmentVariable, F.EnableNodeCliInspectArguments]) {
    assert.equal(fuses[flag], FuseState.DISABLE)
  }
  for (const flag of [F.OnlyLoadAppFromAsar, F.EnableEmbeddedAsarIntegrityValidation])
    assert.equal(fuses[flag], FuseState.ENABLE)
  const asar = join(directory, 'resources/app.asar')
  const client = extractFile(asar, 'main/index.mjs').toString()
  assert.ok(
    client.includes('https://api.getag.org') &&
      !client.includes('AG_REVIEW_ORIGIN') &&
      !client.includes('process.send(')
  )
  receipt.identity = 'production site only, ASAR integrity on, Node options and Node inspector off'
  const profile = join(temp, 'private')
  const p = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--disable-gpu'], {
    cwd: temp,
    env: { ...process.env, AG_REVIEW_ORIGIN: 'http://127.0.0.1:1' },
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe']
  })
  const exit = once(p, 'exit')
  let tail = '',
    cdp
  p.stderr.on('data', b => {
    tail = (tail + b.toString()).slice(-3500)
  })
  try {
    const ws = await waitUntil(
      () => /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[-\w]+)/.exec(tail)?.[1],
      20000
    )
    cdp = await chromium.connectOverCDP(ws)
    const page = await waitUntil(() => cdp.contexts()[0]?.pages()?.[0])
    page.setDefaultTimeout(20000)
    await page.getByRole('button', { name: /^(用 AG 账户登录|Sign in with AG)$/ }).waitFor()
    const initial = await page.evaluate(() => window.ag.language())
    if (initial === 'en') await page.getByRole('button', { name: '切换到简体中文' }).click()
    await page.getByRole('button', { name: '用 AG 账户登录' }).waitFor()
    const status = await page.evaluate(async () => {
      const s = await window.ag.send({ type: 'state' })
      return {
        lab: s.lab,
        anonymous: !s.account,
        noNode: !window.process && !window.require,
        markup: document.body.innerText.includes('api.getag.org')
      }
    })
    assert.deepEqual(status, { lab: false, anonymous: true, noNode: true, markup: true })
    receipt.presented = 'login'
    receipt.shell = installedIcons(p.pid)
    if (siteCheck) {
      // No web session, authorization request or upstream model call.
      const cap = await fetch('https://api.getag.org/api/v1/desktop/capabilities', {
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
      })
      assert.equal(cap.status, 200)
      const result = await cap.json()
      assert.equal(result.version, 1)
      assert.equal(result.pkce, 'S256')
      assert.match(cap.headers.get('cache-control') ?? '', /no-store/)
      receipt.publicCapabilityStatus = cap.status
      receipt.capabilities = { version: result.version, pkce: result.pkce }
      receipt.wallets = result.wallets === true
    }
    await page.screenshot({
      path: join(evidence, '11-site-login.png'),
      scale: 'css',
      animations: 'disabled'
    })
    await page.getByRole('button', { name: 'Switch to English' }).click()
    await page.getByRole('button', { name: 'Sign in with AG' }).waitFor()
    assert.equal(await page.evaluate(() => window.ag.language()), 'en')
    await page.screenshot({
      path: join(evidence, '11-site-login-en.png'),
      scale: 'css',
      animations: 'disabled'
    })
    receipt.languages = ['zh', 'en']
    await page.evaluate(() => window.close()).catch(() => {})
    await Promise.race([exit, delay(10000, null, { ref: false })])
    assert.equal(p.exitCode, 0)
    receipt.coldStart = true
    console.log('Installed app opened. Public capability', receipt.publicCapabilityStatus ?? 'not requested')
  } finally {
    if (cdp) await cdp.close().catch(() => {})
    if (p.exitCode === null && !p.signalCode) {
      p.kill()
      await exit
    }
  }
}

try {
  await mkdir(evidence, { recursive: true })
  assert.ok(
    !existsSync(directory) && !/\s/.test(directory),
    'Isolated NSIS silent destination must be new and unquoted'
  )
  const limit = smokeLimit(stage)
  assert.ok(
    directory.length <= limit,
    'Use a shorter TEMP. Smoke destination exceeds ' + limit + ' UTF-16 units.'
  )
  receipt.installerSHA256 = sha(readFileSync(setup))
  await installer(setup, ['/S', '/D=' + directory])
  assert.equal(await realpath(directory), directory)
  compare(stage)
  console.log('Verified installation files', receipt.files, receipt.bytes)
  receipt.installed = true
  isolatedShortcut()
  await client()
  // Mirror the diagnostic generated by the optional native Windows helper.
  // Never operate a real user's computer during installation checks.
  const helper = join(
    directory,
    'resources/runtime/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64'
  )
  assert.ok(existsSync(join(helper, 'dsh-cua-windows.exe')))
  await writeFile(join(helper, 'dsh-cua-windows.log'), 'isolated test diagnostic', { flag: 'wx' })
  await installer(join(directory, 'Uninstall.exe'), ['/S'])
  await waitUntil(() => !existsSync(directory), 180000)
  receipt.diagnosticsRemoved = true
  await installer(setup, ['/S', '/D=' + directory])
  assert.equal(await realpath(directory), directory)
  assert.equal(
    sha(readFileSync(join(directory, 'resources/app.asar'))),
    sha(readFileSync(join(stage, 'resources/app.asar')))
  )
  receipt.reinstalled = true
  const sentinel = join(directory, 'reviewer-document.txt')
  await writeFile(sentinel, 'leave this document alone', { flag: 'wx' })
  const nested = join(directory, 'resources', 'user-data')
  await mkdir(nested)
  const note = join(nested, 'notes.txt')
  await writeFile(note, 'nested personal document', { flag: 'wx' })
  const snapshot = dir =>
    readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(entry => {
        assert.ok(entry.isFile() || entry.isDirectory())
        const file = join(dir, entry.name)
        return [entry.name, entry.isDirectory() ? snapshot(file) : sha(readFileSync(file))]
      })
  const before = snapshot(directory)
  await installer(setup, ['/S', '/D=' + directory], 2)
  assert.deepEqual(snapshot(directory), before, 'Refusal must leave the entire install intact')
  assert.equal(await readFile(sentinel, 'utf8'), 'leave this document alone')
  receipt.nonemptyBlocked = true
  await installer(join(directory, 'Uninstall.exe'), ['/S'])
  const remaining = [
    ['resources', [['user-data', [['notes.txt', sha(Buffer.from('nested personal document'))]]]]],
    ['reviewer-document.txt', sha(Buffer.from('leave this document alone'))]
  ]
  // The uninstaller's launcher may exit before its worker has pruned empty folders.
  await waitUntil(
    () =>
      !existsSync(join(directory, 'Uninstall.exe')) &&
      readdirSync(directory).length === 2 &&
      readdirSync(join(directory, 'resources')).length === 1,
    180000
  )
  assert.deepEqual(snapshot(directory), remaining)
  assert.equal(await readFile(sentinel, 'utf8'), 'leave this document alone')
  receipt.removed = true
  receipt.unmanagedFilePreserved = true
  await writeFile(join(evidence, 'setup.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log('Verified reinstall, nonempty folder protection and removal of managed files only')
} finally {
  if (
    (await realpath(temp)) !== temp ||
    dirname(temp) !== base ||
    !/^AG-Install-[a-zA-Z0-9]+$/.test(basename(temp))
  )
    throw Error('Invalid fixture')
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
