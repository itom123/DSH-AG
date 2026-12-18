import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// On macOS the labs that start Electron run only in the hidden QA bundle from
// scripts/test-mac.mjs. These checks use stand-in bundles whose "Electron" is a
// text file, so nothing can start even if a check were missing.
const root = resolve(import.meta.dirname, '..')
const { hiddenElectron } = await import(new URL('./lab/hidden-electron.mjs', import.meta.url).href)
const hidden = { CFBundleIdentifier: 'org.getag.qa.isolated', LSUIElement: true, LSBackgroundOnly: true }

async function bundle(
  base: string,
  name: string,
  info: Record<string, string | boolean>,
  app = 'AG Capture'
) {
  const contents = join(base, name, app + '.app', 'Contents')
  await mkdir(join(contents, 'MacOS'), { recursive: true })
  const entries = Object.entries(info).map(
    ([key, value]) =>
      `<key>${key}</key>` + (typeof value === 'boolean' ? `<${value}/>` : `<string>${value}</string>`)
  )
  await writeFile(
    join(contents, 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0"><dict>' +
      entries.join('') +
      '</dict></plist>\n'
  )
  const executable = join(contents, 'MacOS', 'Electron')
  await writeFile(executable, 'not an executable\n', { mode: 0o644 })
  return executable
}

test('macOS labs accept only the background-only QA bundle with its own identifier', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS only')
  const base = await mkdtemp(join(await realpath(tmpdir()), 'ag-hidden-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const good = await bundle(base, 'good', hidden)
  assert.equal(hiddenElectron(good), good)
  await symlink(join(base, 'good'), join(base, 'linked'))
  const refused: Record<string, string> = {
    empty: '',
    stock: await bundle(base, 'stock', hidden, 'Electron'),
    foreground: await bundle(base, 'foreground', { ...hidden, LSBackgroundOnly: false }),
    dock: await bundle(base, 'dock', {
      CFBundleIdentifier: hidden.CFBundleIdentifier,
      LSBackgroundOnly: true
    }),
    text: await bundle(base, 'text', { ...hidden, LSUIElement: 'true' }),
    other: await bundle(base, 'other', { ...hidden, CFBundleIdentifier: 'com.github.Electron' }),
    linked: join(base, 'linked', 'AG Capture.app', 'Contents', 'MacOS', 'Electron'),
    missing: join(base, 'missing', 'AG Capture.app', 'Contents', 'MacOS', 'Electron')
  }
  for (const [name, executable] of Object.entries(refused))
    assert.throws(() => hiddenElectron(executable), Error, name)
})

test('the instruction and client-state labs stop before anything starts without that bundle', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS only')
  const base = await mkdtemp(join(await realpath(tmpdir()), 'ag-hidden-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const stock = await bundle(base, 'stock', hidden, 'Electron')
  const labs = [['tests/lab/client-state-probe.mjs'], ['--test', 'tests/lab/instructions-ui.mjs']]
  for (const lab of labs)
    for (const executable of [undefined, stock]) {
      const temp = await mkdtemp(join(base, 'temp-'))
      const run = spawnSync(process.execPath, lab, {
        cwd: root,
        encoding: 'utf8',
        timeout: 60000,
        env: { PATH: process.env.PATH, HOME: temp, TMPDIR: temp + '/', AG_QA_ELECTRON: executable }
      })
      assert.notEqual(run.status, 0, lab.join(' '))
      assert.match(run.stdout + run.stderr, /scripts\/test-mac\.mjs/, lab.join(' '))
      assert.deepEqual(
        (await readdir(temp)).filter(name => /^ag-(client-state|instructions-ui)-/.test(name)),
        [],
        lab.join(' ')
      )
    }
})
