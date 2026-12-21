// Offline only. Run the shipping client factories against private in-memory ports.
// No renderer evaluation, URLs, dynamic module resolver or caller-supplied code.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { Script, createContext } from 'node:vm'
import { profileHash, screenWitness } from '../../scripts/qa-customer.mjs'
import { supportEntries, commandClient } from '../../scripts/workbench-ui.mjs'
import { chatClient, heldComposer, savedAppPermission, uiCopy, webSettings } from '../../scripts/ui-copy.mjs'
import { connectorAccount, pluginInstallHost } from '../../scripts/plugin-state.mjs'
import { marketDisplay } from '../../scripts/market-display.mjs'
import { recoveryHost } from '../../scripts/recovery.mjs'
import { permissions } from '../../runtime/presets.mjs'
import { approvalUI, permissionCommand } from '../../scripts/approval-ui.mjs'
import { admissionLedger } from '../../src/native/admission.mjs'

export function offlineOnly() {
  if (
    screenWitness.getStore() !== undefined ||
    !process.permission ||
    ['net', 'child', 'worker', 'addons', 'fs.write'].some(k => process.permission.has(k))
  )
    throw Error('Composer HOLD: isolated single-process offline fixture required')
}

// Independent pins for the staged bytes *before* exposing the private editor
// bindings. A staging change needs review even when upstream is unchanged.
export const clientSHA = Object.freeze({
  'input-trigger': '65d56e2687fe4a9b9744471a2e8ea8c517f80482fca239ebac572096611fa4cc',
  reference: 'f708a14cb6fb5b6d857fe6a8012e385b36d25f186ac221a92f7892565b3563b9',
  skill: '57746761ef3d0d97f2fb7ca30d34f88371fbb77654bceabd5541b2131cf281bc',
  commands: 'd3e606dc5a7a4bd7c207d9f865d90368097db353af69ef366c06070d33995fca',
  conversation: '32ffc254e3c21a5b2cd95ef7cd4e36b12072bbe8dc984acb158f9e0cb7b32528',
  'permission-presets': 'c4a528ae281efda5ad70afdd96b947acfec53db6c097909ae41aaf60accb8369'
})

const restricted = { codeGeneration: { strings: false, wasm: false } }
function replace(text, match, updated, count = 1) {
  assert.equal(text.split(match).length - 1, count, 'Review DSH staging site')
  return text.split(match).join(updated)
}

// The shared projection now belongs to bareDraft. heldComposer no longer
// matches that anchor itself, so guard the actual handoff in the fixture.
export function checkedHeldComposer(source) {
  const update =
    'const changed=projectionContentChanged(this.draftEditor.refreshProjection(),this.projection);'
  assert.equal(source.split(update).length - 1, 1, 'Review shared projection')
  assert.equal(profileHash(source), '7712405076ffc7beda6305c402dbeb22677aeafaf67a7230b9fd26b323d2cd9a')
  return heldComposer(source)
}

// Run shipping stage and inventory on the same virtual files. No disk
// target exists. Only the six reviewed client factories may run below.
function stage(stock) {
  const bytes = readFileSync(new URL('../../scripts/ui-copy.mjs', import.meta.url))
  assert.equal(profileHash(bytes), '31195164b07c44636f12a6a7e9ea6cc328e176d7c7e213939ef0b09993e648f2')
  assert.equal(
    profileHash(readFileSync(new URL('../../scripts/workbench-ui.mjs', import.meta.url))),
    '9655c56053e646b656b281c70e2db65d29dcedf1161b21fb2aaff726a7054f3c'
  )
  assert.equal(
    profileHash(readFileSync(new URL('../../scripts/plugin-state.mjs', import.meta.url))),
    '281c66891112199f0798c98cdb1e2f163a41c2181834f379179fc5803373a3bb'
  )
  assert.equal(
    profileHash(readFileSync(new URL('../../scripts/market-display.mjs', import.meta.url))),
    'd2df1b432f49c839f401004eae9eb7d1aa3f58846e19e331eaf9cde3d1e2b5c6'
  )
  const src = bytes.toString('utf8')
  const table = src.slice(src.indexOf('const receipts = ['), src.indexOf('export function uiCopy('))
  const staged = new Map()
  const originals = new Map()
  const file = (name, asset = 'client.js') =>
    join('target', 'node_modules', '@deepseek-ai', name, 'lib', asset)
  const reads = []
  const readbacks = []
  const copy = new Script(table + ';\n(' + uiCopy + ')').runInNewContext(
    {
      assert,
      join,
      sha: profileHash,
      replace,
      approvalUI,
      permissions,
      permissionCommand,
      commandClient(source, apply) {
        assert.equal(profileHash(source), 'c261283e6f422330e4ffe609c3ab1187919160535398e7985068f3a54e7464fc')
        return commandClient(source, apply)
      },
      supportEntries,
      heldComposer: checkedHeldComposer,
      chatClient,
      savedAppPermission,
      webSettings,
      connectorAccount,
      recoveryHost,
      pluginInstallHost,
      marketDisplay,
      realpathSync: path => path,
      lstatSync: () => ({ nlink: 1 }),
      readFileSync(path, encoding) {
        const [root, modules, org, pkg, lib, asset, ...rest] = path.split(sep)
        assert.ok(root === 'source' || root === 'target')
        assert.deepEqual([modules, org, lib, ...rest], ['node_modules', '@deepseek-ai', 'lib'])
        assert.match(pkg, /^dsh-[a-z-]+$/)
        assert.ok(asset === 'client.js' || asset === 'index.js')
        if (staged.has(path)) {
          readbacks.push(path)
          return staged.get(path)
        }
        const raw = readFileSync(join(stock, org, pkg, lib, asset))
        assert.deepEqual(Buffer.from(raw.toString('utf8')), raw, 'Review upstream ' + pkg)
        if (root === 'source') {
          const target = file(pkg, asset)
          reads.push(target)
          if (originals.has(target)) assert.equal(profileHash(raw), originals.get(target))
          else originals.set(target, profileHash(raw))
        }
        return encoding ? raw.toString(encoding) : raw
      },
      writeFileSync(path, code) {
        assert.ok(path.startsWith('target' + sep) && !staged.has(path))
        staged.set(path, code)
      }
    },
    { contextCodeGeneration: restricted.codeGeneration }
  )
  const rows = copy('source', 'target', true)
  assert.equal(rows.length, 19)
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ['name', 'sha256', 'sourceSHA256'])
  assert.equal(rows[2].name, 'dsh-client-ui-commands')
  assert.equal(rows[10].name, 'dsh-client-ui-connectors')
  assert.equal(rows[11].name, 'dsh-client-ui-plugin-manager')
  assert.equal(rows[16].name, 'dsh-client-ui-attachment')
  assert.equal(rows[17].name, 'dsh-client-ui-message-feedback')
  assert.equal(rows[18].name, 'dsh-client-ui-plugin-market')
  // Auto-resume has both assets. Bind each Host by its index.js path
  // separately from the client receipts. No Host is evaluated.
  const hosts = ['dsh-mcp-account', 'dsh-session-auto-resume', 'dsh-plugin-manager']
  assert.equal(staged.size, rows.length + hosts.length)
  const order = [...hosts.map(name => file(name, 'index.js')), ...rows.map(row => file(row.name))]
  assert.deepEqual([...staged.keys()], order)
  assert.deepEqual(reads, order)
  assert.deepEqual(readbacks, order)
  reads.length = 0
  readbacks.length = 0
  assert.deepEqual(copy('source', 'target'), rows)
  assert.deepEqual(reads, order)
  assert.deepEqual(readbacks, order)
  const hostRows = hosts.map(name => {
    const path = file(name, 'index.js')
    return [name, originals.get(path), profileHash(staged.get(path))]
  })
  assert.equal(
    profileHash(JSON.stringify(hostRows)),
    'cc91f5d9c170d5a9d85ad4c24656699c62fb727073681225e1fac1e5f4441c10'
  )
  const triples = rows.map(({ name, sourceSHA256, sha256 }) => [name, sourceSHA256, sha256])
  assert.equal(
    profileHash(JSON.stringify(triples)),
    'd478c9950f0a6dfc115f2d11a554da142878fc6f9a0c113622e653890c39b62b'
  )
  const clients = new Map()
  for (const { name, sourceSHA256, sha256 } of rows) {
    assert.ok(!clients.has(name))
    assert.equal(originals.get(file(name)), sourceSHA256, 'Review upstream ' + name)
    const code = staged.get(file(name))
    assert.equal(profileHash(code), sha256)
    clients.set(name, code)
  }
  assert.equal(
    profileHash(clients.get('dsh-cua')),
    'e5e69a3062dcad658d20acca5fbac585d53492abca3e9fa75f91a84fe65284ce'
  )
  // These adjacent UI bundles are data here. Keep the six-factory allowlist.
  assert.equal(
    profileHash(clients.get('dsh-client-ui-attachment')),
    '1684b0f21428a44c3ac8a55daf03d268945019f7419f389b9063868eaf4cbcb1'
  )
  assert.equal(
    profileHash(clients.get('dsh-client-ui-message-feedback')),
    'e7c999de065dd717b8d19350262d983346ce162214c08b580309c421a248b015'
  )
  assert.equal(
    profileHash(clients.get('dsh-client-ui-plugin-market')),
    'dd196f45d0cc16426a533b028105c226b7a5523e32fa131aa57586394daf5a07'
  )
  return clients
}

function compile() {
  const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../../node_modules')
  const clients = stage(stock)
  const reference = 'dsh-client-ui-reference'
  assert.ok(!clients.has(reference))
  const raw = readFileSync(join(stock, '@deepseek-ai', reference, 'lib/client.js'))
  assert.equal(profileHash(raw), clientSHA.reference, 'Review upstream ' + reference)
  clients.set(reference, raw.toString('utf8'))
  return Object.entries(clientSHA).map(([name, pin]) => {
    const pkg = 'dsh-client-ui-' + name
    let code = clients.get(pkg)
    assert.equal(profileHash(code), pin, 'Review staged ' + pkg)
    // Sole bundle modification. Export handles from inside its own factory.
    // nl is bundled Lexical $getRoot. Never substitute the editor or keymap.
    if (name === 'conversation')
      code = replace(code, 'return module.exports}', 'return {InputHub,installDraftKeymap,root:nl}}')
    return [name, new Script(code, { filename: pkg + '.js' })]
  })
}

export function store(value) {
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    set(next) {
      value = next
      for (const listener of listeners) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

const noop = () => {}
const identity = x => x
const element = (type, props) => ({ type, props })
// Only construction of the unused persistence schema is supported. Parsing
// and storage writes have no implementation in this fixture.
const schema = Object.fromEntries(
  ['int', 'nonnegative', 'positive', 'optional', 'refine'].map(k => [k, () => schema])
)
const imports = {
  '@deepseek-ai/cordis': {
    Service: class {
      constructor(ctx, id) {
        this.ctx = ctx
        ctx[id] = this
      }
    }
  },
  '@deepseek-ai/dsh-client-store': { createSnapshotStore: store },
  '@deepseek-ai/dsh-client-ui-primitives/client': {
    relativeTime: () => ({ unit: 'now', n: 0 }),
    useAnchoredMaxHeight: () => 250
  },
  '@deepseek-ai/dsh-client-ui-slots/client': {},
  'react/jsx-runtime': { jsx: element, jsxs: element },
  react: {
    memo: identity,
    useSyncExternalStore: (_, read) => read(),
    useMemo: fn => fn(),
    useRef: current => ({ current }),
    useState: value => [value, noop],
    useCallback: identity,
    useEffect: noop,
    useLayoutEffect: noop
  },
  'react-dom': {},
  zod: {
    z: Object.fromEntries(
      ['string', 'number', 'object', 'array', 'enum', 'boolean'].map(k => [k, () => schema])
    )
  }
}

let compiled
export function editorClients(locale) {
  return instantiate(locale, null, imports.zod)
}

// Only the cold tests need the real schema. A new realm receives one JSON
// string, never the previous editor, a claim object or a storage callback.
export async function coldEditorClients(locale, json) {
  offlineOnly()
  assert.equal(typeof json, 'string')
  return instantiate(locale, json, await import('zod'))
}

function instantiate(locale, json, zod) {
  offlineOnly()
  assert.ok(['en', 'zh'].includes(locale))
  compiled ??= compile()
  const window = new EventTarget()
  const timers = new Set()
  const diagnostics = []
  let time = 500
  const context = createContext(
    {
      window,
      AbortController,
      AbortSignal,
      queueMicrotask,
      TextEncoder,
      TextDecoder,
      document: { documentElement: { dataset: { agLocale: locale } } },
      __agAdmissions: admissionLedger(),
      localStorage: { getItem: key => (key === 'dsh.conversation.A' ? json : null), removeItem: noop },
      Date: class extends Date {
        static now() {
          return time
        }
      },
      performance: { now: () => time },
      // Lexical schedules a zero-delay cascade counter reset. No real timers.
      setTimeout(fn, delay) {
        assert.equal(delay, 0, 'Unsupported timer')
        timers.add(fn)
        return fn
      },
      clearTimeout: fn => timers.delete(fn),
      console: {
        error: message => diagnostics.push(String(message)),
        warn: message => diagnostics.push(String(message))
      }
    },
    restricted
  )
  const clients = {}
  for (const [name, script] of compiled) {
    let spec
    window.__ModuleLoader__ = {
      load(value) {
        assert.equal(spec, undefined)
        spec = value
      }
    }
    script.runInContext(context)
    assert.equal(spec.id, '@deepseek-ai/dsh-client-ui-' + name)
    clients[name] = spec.factory(id => {
      assert.ok(Object.hasOwn(imports, id), 'Unknown DSH dependency')
      return id === 'zod' ? zod : imports[id]
    })
  }
  return {
    clients,
    diagnostics,
    now: () => time,
    advance(ms) {
      time += ms
    },
    flushTimers() {
      const pending = [...timers]
      timers.clear()
      for (const timer of pending) timer()
      return pending.length
    }
  }
}
