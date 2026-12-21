// Single-process unary RPC fixture. Only the pinned unary methods, generated
// definitions and Zod run. No Host boot, app, registration or transport.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { supportEntries } from '../../scripts/workbench-ui.mjs'

const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../../node_modules')
function pinned(path, hash) {
  const source = readFileSync(join(stock, path), 'utf8')
  assert.equal(createHash('sha256').update(source).digest('hex'), hash, path)
  return source
}
const base = '@deepseek-ai/dsh-'
const cordis = pinned(
  base + 'base/cordis.patch.yml',
  'fe32d4826a6760a87cb9ed18eb431f1db9e6cafba271d7ff5cf1237c24d43153'
)
assert.match(
  cordis.split('\n').slice(19, 53).join('\n'),
  /dsh-plugin-manager'[^]*dsh-typert-registry'[^]*dsh-typert-loader'[^]*dsh-api-gateway'/
)
assert.equal(
  JSON.parse(pinned('zod/package.json', 'cff7e142055a9dd9bc2947a71ca3fb5e3aacdfda966d7728993ff3656245b94a'))
    .version,
  '4.6.6'
)
pinned('zod/index.js', '32e7efd49a94a765f6d10a1a0a3c02c50c246def17c80c6f0225f85525d98505')
const { z } = await import(pathToFileURL(join(stock, 'zod/index.js')))
const lines = (path, hash) => {
  const rows = pinned(base + path + '/lib/index.js', hash).split('\n')
  return (a, b) => rows.slice(a - 1, b).join('\n')
}
const protocol = lines('typert-protocol', 'c86bd72f883132cd6dd9b2a3cb9e8b178c8b779728772cbb4b3bc53bcdb0a2f4')
const loader = lines('typert-loader', 'f04cd2104fe7b577b29bbcc7870634cb3face1176203cb24a03a8959c5ecd127')
const gate = lines('api-gateway', '9040b94bf15da33ff8a0756e7cd408b269c149657d5ca3a1b1692892a22bf1b0')
const browser = pinned(
  base + 'api-gateway/lib/client.browser.js',
  'f4ff736cb9eba31499c95eecdaadb87969b46a5edcff310d9009aa32ef032441'
)
const host = pinned(
  base + 'plugin-manager/lib/typert.host.js',
  '59253901ccc0375cc5ffd47c4cabe43ac4f8de72c2d6b9534814589b9d1a0621'
)
const client = pinned(
  base + 'plugin-manager/lib/typert.remote-client.js',
  '81ab4a1889a27b532ab4b24712ebf95ef9fcf8a048c9ae4b7069f62c3517894c'
)
function replace(source, from, to, count = 1) {
  assert.equal(source.split(from).length, count + 1, from)
  return source.split(from).join(to)
}
const infoPath = base + 'typert-protocol/lib/types/remote-info.js'
pinned(infoPath, 'b09ccf25e7e8e625bebb42daa3cea5a407bc2db966ade815f0b2888413d48f76')
const { createTypertRemoteInfo: info } = await import(pathToFileURL(join(stock, infoPath)))
const validate = Function(
  [loader(40, 40), loader(47, 55), loader(78, 235), 'return validateTypertManifest'].join('\n')
)()
function definitions(source, clientFace = false) {
  const body = source
    .split('\n')
    .slice(4)
    .join('\n')
    .replace('export const ', 'const ')
    .replace('export default TYPERT_REMOTE', '')
  const result = Function(
    'z',
    'createTypertRemoteInfo',
    body + '\nreturn ' + (clientFace ? 'TYPERT_REMOTE' : 'TYPERT')
  )(z, info)
  const rows = clientFace ? result.descriptors : validate(base + 'plugin-manager', result).invocations
  return new Map(rows.map(row => [row.namespace + '/' + row.method, row]))
}
export const original = definitions(host)
export const browserFace = definitions(client, true)
assert.equal(original.size, 15)

// Hold Cordis, peer identity and the RPC carrier in memory. Use the actual
// validation and result flow, including both optional cancellation slots.
export const { RemoteError, Gateway } = Function(
  'HarnessError',
  [
    protocol(14, 41),
    gate(765, 765),
    gate(771, 792),
    gate(1386, 1400),
    gate(1500, 1534),
    gate(1576, 1578),
    gate(1657, 1754),
    gate(1785, 1868),
    'const symbols={original:Symbol()}, EMPTY_ASYNC_ITERABLE=[];',
    'class Gateway {',
    gate(958, 968),
    gate(1200, 1269),
    gate(1342, 1384),
    '}',
    'return {RemoteError, Gateway}'
  ].join('\n')
)(Error)
function part(from, to) {
  const a = browser.indexOf(from)
  const b = browser.indexOf(to, a)
  assert.ok(a >= 0 && b > a, from)
  return browser.slice(a, b)
}
const Browser = Function(
  'RemoteError',
  [
    part('function endpointOf(descriptor)', 'function scopedProjection('),
    part('function withdrawn(endpoint)', 'async function*normalizeConnectionStream'),
    'return class {',
    part('async invoke(descriptor,', 'invokeStream(descriptor,'),
    part(
      'prepareInvocation(descriptor,projection,token,callerCtx,values,boundIdentity){',
      '};var ClientStreamHandle='
    ),
    '}'
  ].join('\n')
)(RemoteError)
const json = value => JSON.parse(JSON.stringify(value))
export function wire(receiver) {
  const token = { active: true, abort: new AbortController() }
  const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const host = new Gateway()
  receiver.typertRemote = { service: receiver, namespace: 'pluginManager', serviceKey: 'pluginManager' }
  host.ctx = {
    typert: {
      get local() {
        return original
      }
    },
    get: key => (key === 'pluginManager' ? receiver : undefined),
    extend: () => host.ctx
  }
  let budget = 40
  const rpc = {
    async call(path, endpoint, payload, signal) {
      assert.ok(--budget >= 0)
      assert.equal(path, '/api')
      const data = json(payload)
      const result = await host.invokeRpc(endpoint, data, signal, owner)
      return json(result)
    }
  }
  const browser = new Browser()
  browser.ownerCtx = { get: key => (key === 'connection' ? { rpc } : undefined) }
  const remote = {}
  for (const method of [
    'registries',
    'inspect',
    'installBundle',
    'listVersions',
    'updateBundle',
    'cancelInstall',
    'waitForInstall'
  ]) {
    const descriptor = browserFace.get('pluginManager/' + method)
    assert.equal(descriptor.result.decode, undefined)
    remote[method] = (...args) => browser.invoke(descriptor, undefined, token, {}, args)
  }
  return remote
}

const jsx = (type, props) => ({ type, props })
const noop = () => {}
// Exercise the pinned factory after the actual staging order. Only its
// imports are stubbed. The dialog, callbacks and controller run together.
export function clientFactory(id, bindings, native = false, hooks = {}) {
  const [name, pin, stage] = supportEntries(replace).find(([pkg]) => pkg === 'dsh-client-ui-' + id)
  const source = readFileSync(join(stock, '@deepseek-ai', name, 'lib/client.js'), 'utf8')
  assert.equal(createHash('sha256').update(source).digest('hex'), pin)
  const anchor = 'exports.inject=inject;return module.exports}'
  const code = replace(
    native ? source : stage(source),
    anchor,
    'exports.fixture={' + bindings + '};' + anchor
  )
  const inert = new Proxy(() => inert, { get: () => inert })
  const ports = {
    react: {
      useRef: current => ({ current }),
      useId: () => 'id',
      useEffect: noop,
      useLayoutEffect: noop,
      useState: x => [typeof x === 'function' ? x() : x, noop],
      useCallback: f => f,
      useMemo: f => f(),
      useSyncExternalStore: (_, read) => read(),
      ...hooks
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '@deepseek-ai/dsh-client-store': {
      createSnapshotStore: value => ({
        getSnapshot: () => value,
        set: next => {
          value = next
        }
      })
    },
    '@deepseek-ai/dsh-client-ui-primitives/client': new Proxy(
      { useDismissOnOutsidePointer: noop },
      { get: (o, k) => o[k] ?? k }
    ),
    '@deepseek-ai/dsh-client-ui-slots/client': inert,
    zod: inert
  }
  let factory
  vm.runInNewContext(
    code,
    {
      URL,
      AbortController,
      crypto: { getRandomValues: buf => buf.fill(1) },
      window: {
        __ModuleLoader__: {
          load: m => {
            factory = m.factory
          }
        }
      }
    },
    { timeout: 500, contextCodeGeneration: { strings: false, wasm: false } }
  )
  return factory(Object.assign(key => ports[key] ?? assert.fail(key), { asset: () => '' })).fixture
}
export const ui = clientFactory(
  'plugin-manager',
  'PluginManagerPage,PluginManagerController,zh,en,noticeText,UpdateDialog,summaryOf,outcomeOf'
)
