import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { WorkbenchLoad } from '../src/main/workbench-load.ts'
const { workbenchMounted } = await import(
  new URL('../src/native/workbench-mounted.mjs', import.meta.url).href
)

const scripts = (file: string) => import(new URL('../scripts/' + file, import.meta.url).href)

test('compile the real staged model client and reject the exact broken b020 and b021 bytes', async () => {
  const { parseClient, verifyClients } = await scripts('ui-copy.mjs')
  const { supportEntries } = await scripts('workbench-ui.mjs')
  const replace = (s: string, from: string, to: string, count = 1) => {
    assert.equal(s.split(from).length - 1, count)
    return s.split(from).join(to)
  }
  const digest = (s: string) => createHash('sha256').update(s).digest('hex')
  const name = 'dsh-client-ui-model-selection'
  const [, pin, transform] = supportEntries(replace).find(([key]: string[]) => key === name)
  const relative = join('@deepseek-ai', name, 'lib/client.js')
  const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
  const raw = readFileSync(join(stock, relative), 'utf8')
  assert.equal(digest(raw), pin)
  const client = transform(raw)
  const broken = replace(client, 'group.key??group.id)}))', 'group.key??group.id))})')
  assert.equal(digest(broken), '87e3be0eb1d7af491c2f79daf8ac380c56eb89c0d2646b783954313b483e2f80')
  assert.throws(() => parseClient(broken, name), SyntaxError)
  parseClient(client, name)
  const dir = mkdtempSync(join(tmpdir(), 'ag-client-'))
  try {
    const model = join(dir, 'node_modules', relative)
    const ag = join(dir, 'ag-ui/client.js')
    const root = join(stock, '@deepseek-ai')
    const stage = (path: string, text: string) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    }
    // Build the full inventory, including nested files that the direct
    // lib/client.js smoke test used to miss. Only mutate private copies.
    for (const pkg of readdirSync(root)) {
      const source = join(root, pkg)
      const dest = join(dir, 'node_modules', '@deepseek-ai', pkg)
      for (const rel of [
        'lib/client.js',
        'lib/types/client.js',
        'skills/dsh-doc/templates/decoration/client.js'
      ]) {
        if (!existsSync(join(source, rel))) continue
        stage(join(dest, 'package.json'), readFileSync(join(source, 'package.json'), 'utf8'))
        stage(join(dest, rel), readFileSync(join(source, rel), 'utf8'))
      }
    }
    const agManifest = join(dir, 'ag-ui/package.json')
    stage(agManifest, readFileSync(join(import.meta.dirname, '../runtime/ag-ui/package.json'), 'utf8'))
    stage(ag, 'throw Error("compilation must never invoke a factory")')
    stage(model, client)
    const paths = readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(f => join(dir, f))
    const verify = () => verifyClients(dir, paths)
    assert.deepEqual(verify(), { browser: 111, modules: 12, templates: 1 })
    const esm = join(dir, 'node_modules/@deepseek-ai/dsh-agent-team/lib/types/client.js')
    const example = join(
      dir,
      'node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/templates/decoration/client.js'
    )
    const direct = join(dir, 'node_modules/@deepseek-ai/dsh-client-ui-sidebar/lib/client.js')
    for (const file of [ag, model, direct, esm, example]) {
      assert.throws(
        () =>
          verifyClients(
            dir,
            paths.filter(p => p !== file)
          ),
        /Missing required|inventory/
      )
      assert.throws(() => verifyClients(dir, [...paths, file]), /Duplicate client/)
    }
    function change(file: string, text: string, check: () => void) {
      const saved = readFileSync(file)
      writeFileSync(file, text)
      try {
        check()
      } finally {
        writeFileSync(file, saved)
      }
    }
    change(model, broken, () => assert.throws(verify, SyntaxError))
    change(ag, '(() => {', () => assert.throws(verify, SyntaxError))
    for (const file of [ag, direct, example]) {
      change(file, 'export {}', () => assert.throws(verify, SyntaxError))
    }
    change(esm, 'export {}; throw Error("must not run")', verify)
    for (const invalid of ['export {', 'export default 1; export default 2', 'return 1', 'with (x) {}']) {
      change(esm, invalid, () => assert.throws(verify, SyntaxError))
    }
    change(agManifest, '{"type":"module","exports":{"./client":"./client.js"}}', () => assert.throws(verify))
    const extra = join(dirname(esm), 'nested/client.js')
    stage(extra, 'export {}')
    assert.throws(() => verifyClients(dir, [...paths, extra]))
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test('no registration or incomplete registration fails without a visible native fallback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const visible: boolean[] = []
  const load = new WorkbenchLoad(
    v => visible.push(v),
    () => assert.fail('no prior mount')
  )
  load.begin()
  t.mock.timers.tick(15_000)
  load.begin()
  load.mounted(load.current - 1)
  t.mock.timers.tick(5000)
  assert.equal(await load.initial, false)
  load.mounted(load.current)
  assert.equal(load.ready, false)
  assert.equal(visible.includes(true), false)
})

test('retry belongs to one document and loss of a mounted renderer requires recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let exits = 0
  const visible: boolean[] = []
  const load = new WorkbenchLoad(
    v => visible.push(v),
    () => exits++
  )
  load.begin()
  load.mounted(load.current)
  load.mounted(load.current)
  assert.equal(await load.initial, true)
  assert.equal(load.ready, true)
  load.begin()
  load.mounted(load.current - 1)
  assert.equal(load.ready, false)
  t.mock.timers.tick(20_000)
  assert.equal(exits, 1)
  assert.deepEqual(visible, [false, true, false])
  const cancelled = new WorkbenchLoad(
    () => {},
    () => assert.fail()
  )
  cancelled.begin()
  cancelled.close()
  assert.equal(await cancelled.initial, false)
})

test('the plugin waits for both services and profile, rendered UI, and the actual theme', () => {
  let seen = 0,
    css = '',
    node = false,
    stopped = false
  let update!: () => void
  const doc = {
    documentElement: {},
    querySelector: () => node,
    defaultView: {
      getComputedStyle: () => ({ getPropertyValue: () => css }),
      MutationObserver: class {
        constructor(fn: () => void) {
          update = fn
        }
        observe() {}
        disconnect() {
          stopped = true
        }
      }
    }
  }
  const gate = workbenchMounted({ workbenchMounted: () => seen++ }, doc as unknown as Document)
  gate.services()
  assert.equal(seen, 0)
  gate.profile()
  node = true
  update()
  assert.equal(seen, 0)
  css = '#000'
  update()
  assert.equal(stopped, true)
  gate.profile()
  assert.equal(seen, 1)
})
