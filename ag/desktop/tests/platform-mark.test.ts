// Integrated row: the workbench marks <html data-platform> so DSH's shortcut client runs
// as Desktop and hands Close Page and Settings to the shell. These checks read
// the installed DSH packages, so a new DSH release that changes either the
// detection or the platform values its styles and scripts single out fails here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { markWorkbenchPlatform, workbenchPlatform } from '../src/main/platform-mark.ts'

const vendor = (path: string) => new URL('../node_modules/@deepseek-ai/' + path, import.meta.url)
type Environment = { runtime: string; platform: string }
type Detect = (document: unknown, navigator: unknown) => Environment

// The shipped detection, taken verbatim from the installed client bundle.
async function shippedDetection(): Promise<Detect> {
  const bundle = await readFile(vendor('dsh-client-shortcuts/lib/client.js'), 'utf8')
  const source = bundle.match(/function detectEnvironment\(document,navigator\)\{[^}]*\}[^}]*\}/)?.[0]
  assert.ok(source, 'Review the DSH shortcut environment detection')
  return new Function('return ' + source)()
}
const page = (platform?: string) => ({
  documentElement: { dataset: platform === undefined ? {} : { platform } }
})

test('the shortcut client runs as Desktop on each marked platform', async () => {
  const detect = await shippedDetection()
  // Unmarked, the workbench was a web page whatever the device: no native shortcuts.
  assert.deepEqual(detect(page(), { platform: 'Win32' }), { runtime: 'web', platform: 'windows' })
  assert.deepEqual(detect(page(workbenchPlatform('win32')), { platform: 'Win32' }), {
    runtime: 'desktop',
    platform: 'windows'
  })
  assert.deepEqual(detect(page(workbenchPlatform('darwin')), { platform: 'MacIntel' }), {
    runtime: 'desktop',
    platform: 'macos'
  })
  assert.deepEqual(detect(page(workbenchPlatform('linux')), { platform: 'Linux x86_64' }), {
    runtime: 'desktop',
    platform: 'linux'
  })
})

test('DSH singles out only darwin, so darwin deliberately enables the integrated native leading seat', async () => {
  // Every client bundle the workbench loads, and the web shell's own assets.
  const files: string[] = []
  for (const name of await readdir(vendor(''))) {
    const lib = await readdir(vendor(name + '/lib')).catch((): string[] => [])
    if (lib.includes('client.js')) files.push(name + '/lib/client.js')
  }
  for (const name of await readdir(vendor('dsh-web-frontend/dist/assets')))
    if (/\.(?:css|js)$/.test(name)) files.push('dsh-web-frontend/dist/assets/' + name)
  const values = new Map<string, Set<string>>()
  let presence = 0
  for (const file of files) {
    const text = await readFile(vendor(file), 'utf8')
    const found = [
      ...Array.from(text.matchAll(/\[data-platform\s*[~|^$*]?=\s*["'`]?([\w-]+)/g), m => m[1]),
      ...Array.from(text.matchAll(/dataset\.platform\s*[!=]==?\s*[`'"]([\w-]+)/g), m => m[1]),
      ...Array.from(text.matchAll(/[`'"]([\w-]+)[`'"]\s*[!=]==?\s*[\w.]*dataset\.platform\b/g), m => m[1])
    ]
    presence += (text.match(/\[data-platform\]|hasAttribute\([`'"]data-platform[`'"]\)/g) ?? []).length
    for (const value of found) values.set(value, (values.get(value) ?? new Set()).add(file))
  }
  // The scan reaches the known users: the darwin layout and the presence checks.
  assert.ok(values.get('darwin')?.has('dsh-client-ui-layout/lib/client.js'))
  assert.ok(presence > 0)
  assert.deepEqual([...values.keys()], ['darwin'])
  for (const platform of ['darwin', 'win32', 'linux']) assert.equal(workbenchPlatform(platform), platform)
})

test('the mark is set at once, or when the root appears', () => {
  const events: string[] = []
  const later: (() => void)[] = []
  const window = {
    addEventListener: (type: string, listener: () => void) => {
      events.push(type)
      later.push(listener)
    }
  } as unknown as Window
  const root = { dataset: {} as DOMStringMap }
  const present = { documentElement: root } as unknown as Document
  markWorkbenchPlatform(present, window, 'win32')
  assert.equal(root.dataset.platform, 'win32')
  assert.deepEqual(events, [])

  // A preload can run before the parser creates <html>.
  const pending: { documentElement: typeof root | null } = { documentElement: null }
  markWorkbenchPlatform(pending as unknown as Document, window, 'darwin')
  assert.deepEqual(events, ['DOMContentLoaded'])
  const created = { dataset: {} as DOMStringMap }
  pending.documentElement = created
  for (const listener of later) listener()
  assert.equal(created.dataset.platform, 'darwin')
})
