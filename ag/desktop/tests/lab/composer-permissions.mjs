// Detached command registry and preset projection. No Host, tool or shell
// implementation. Only the in-memory session below can receive log appends.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { profileHash } from '../../scripts/qa-customer.mjs'
import { permissions } from '../../runtime/presets.mjs'
import { offlineOnly } from './composer-clients.mjs'

const pins = {
  commands: 'a2dac35e18b2ff827655000101da45b5e363372765f94e89b9a4d31c91401f3e',
  'permission-presets': 'ef1ce297b4a21ddc33868fe39595c6b46162c3993f5eb6489b63af4286f84872',
  scope: '2829df71d76e08941457d4dd173eac60783e55354921137c8b75e8b5c0d2ecca',
  'sandbox-policy': '0dedd0d9392852c604a06d0c7aa195a39cf47a47f2f96e5243ab8ba175fedfc5',
  'user-approval': '2d0cc727cd5758f5402158f5ea51908cf410775c14ac8710d225ce1f513a812d'
}

function stock(name) {
  const root = process.env.AG_STOCK ?? join(import.meta.dirname, '../../node_modules')
  const raw = readFileSync(join(root, '@deepseek-ai', 'dsh-' + name, 'lib/index.js'))
  assert.equal(profileHash(raw), pins[name], 'Review DSH permission peer ' + name)
  return raw.toString('utf8')
}

const noop = () => {}
class Service {
  static init = Symbol()
  constructor(ctx, key) {
    this.ctx = ctx
    ctx[key] = this
  }
}

// One global registration layer. No scoped plugins, transport decorators or
// config parsing. Presets are supplied by the shipping AG configuration.
class ScopedLayers {
  constructor(create) {
    this.layer = create()
  }
  effect(_ctx, fn) {
    return fn(this.layer)
  }
  merge(_agent, fn) {
    return fn(this.layer)
  }
}

function compile() {
  const schema = Object.fromEntries(
    'object dict union required string literal nullable boolean strict default volatile min'
      .split(' ')
      .map(name => [name, () => schema])
  )
  const scope = stock('scope')
  const sandbox = stock('sandbox-policy').split('\n')
  const approval = stock('user-approval').split('\n')
  // Keep executable dependencies closed. These pins cover the entire files
  // including the exact slices for the registry and canonical log setters.
  const declarations = [
    scope.slice(scope.indexOf('var NamedEntries = class'), scope.indexOf('var AnonymousEntries = class')),
    ...sandbox.slice(26, 43),
    approval[37],
    ...approval.slice(82, 86)
  ]
  for (const [name, binding] of [
    ['commands', 'CommandRuntime'],
    ['permission-presets', 'PermissionPresetService']
  ]) {
    const body = stock(name)
      .replace(/^import .*;$/gm, '')
      .replace(/^export \{.*\};$/gm, '')
    assert.doesNotMatch(body, /^\s*(?:import |export )|import\(/m)
    declarations.push('{\n' + body + '\nglobalThis.' + binding + ' = ' + binding + '\n}')
  }
  return new Script(
    declarations.join('\n') + '\n;({CommandRuntime, PermissionPresetService, setApprovalPolicy})'
  ).runInNewContext(
    {
      Service,
      TypertRemoteService: Service,
      ScopedLayers,
      Remote: (...args) => (args.length === 1 ? noop : undefined),
      brandString: value => value,
      randomUUID: () => '00000000-0000-4000-8000-000000000001',
      z: schema,
      z$1: schema
    },
    { contextCodeGeneration: { strings: false, wasm: false } }
  )
}

let classes
export async function permissionPeer(locale, id, face) {
  offlineOnly()
  classes ??= compile()
  const { CommandRuntime, PermissionPresetService, setApprovalPolicy } = classes
  const events = []
  const ids = new Set()
  let unit, state
  const view = () => structuredClone(unit.wire.view(state))
  const session = {
    id,
    append(type, data) {
      assert.ok(events.length < 64, 'Unbounded permission log')
      const entry = { type, data, seq: events.length }
      events.push(entry)
      const next = unit.apply(state, entry)
      if (next !== state) {
        state = next
        face.set(view())
      }
      return entry
    }
  }
  const agent = { id, session }
  const ctx = {
    on: noop,
    events: { dispatch: () => [] },
    effect: fn => fn(),
    inject: (keys, fn) => {
      if (keys.includes('commands')) fn(ctx)
    },
    agents: { list: () => [agent] },
    shell: { sandboxMode: 'workspace-write' },
    approval: {
      config: { policy: 'ask' },
      setPolicy(target, value) {
        assert.equal(target, agent)
        setApprovalPolicy(session, value)
      }
    },
    sessionProjections: {
      register(projection) {
        assert.equal(projection.key, 'permissions')
        assert.equal(unit, undefined)
        unit = projection
        state = unit.init()
        return {
          stateOf(target) {
            assert.equal(target, session)
            return state
          }
        }
      }
    }
  }
  const registry = new CommandRuntime(ctx)
  const { config } = permissions('ask', locale).find(row => row.id === 'permission')
  const service = new PermissionPresetService(ctx, {
    presets: config.presets,
    defaultPreset: { get: () => config.defaultPreset }
  })
  await service[Service.init]()
  service.registerAuto(noop)
  const entries = structuredClone(registry.list(agent))
  assert.deepEqual(
    entries.map(row => row.name),
    ['permission']
  )
  assert.equal(face.getSnapshot().currentValue, 'always-ask')
  return {
    descriptor: entries[0],
    catalog: () => structuredClone(service.catalog()),
    async execute(line, attachments) {
      assert.deepEqual(Array.from(attachments), [])
      const start = events.length
      const result = await registry.execute(agent, line, attachments, new AbortController().signal)
      const {
        commandId,
        result: { kind }
      } = result
      assert.ok(commandId.trim() && !ids.has(commandId))
      ids.add(commandId)
      const delta = events.slice(start)
      assert.deepEqual(
        delta.filter(e => e.type.startsWith('command/')).map(e => [e.type, e.data.commandId]),
        [
          ['command/run', commandId],
          ['command/done', commandId]
        ]
      )
      assert.equal(delta[0].data.name, 'permission')
      assert.equal(delta.at(-1).data.kind, kind)
      assert.deepEqual(events.reduce(unit.apply, unit.init()), state)
      assert.equal(service.current(session), view().currentValue)
      assert.deepEqual(face.getSnapshot(), view())
      return structuredClone(result)
    }
  }
}
