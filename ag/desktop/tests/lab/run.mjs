import { resolve } from 'node:path'
import { requireWindowsLab } from './windows.mjs'
import { basename } from 'node:path'

const name = process.argv[2] || 'window'
if (
  ![
    'devices',
    'window',
    'permissions',
    'engine',
    'review',
    'consent',
    'catalog',
    'providers',
    'subscriptions',
    'workflow',
    'limited-task'
  ].includes(name)
)
  throw Error('Unknown test')
if (['window', 'workflow', 'review'].includes(name)) requireWindowsLab(name)
const { withStack } = await import('./stack.mjs')
const fixtures = resolve(import.meta.dirname, '../../../.tmp-ag-lab')
const scenario = await import('./' + name + '.mjs')
try {
  let publish
  const deferred = name === 'window' || name === 'workflow'
  const run = deferred
    ? async ctx => {
        publish = await scenario.default(ctx)
      }
    : scenario.default
  await withStack(fixtures, run, {
    devices: name === 'devices',
    workflow: ['providers', 'workflow'].includes(name),
    nativeCatalog: ['subscriptions', 'devices'].includes(name),
    withoutModel: ['devices', 'permissions', 'consent', 'catalog', 'subscriptions'].includes(name)
  })
  if (deferred) await publish()
} catch (e) {
  const line = String(e.stack).match(
    /(?:devices(?:-ui|-native)?|window|subscriptions|providers|workflow|permissions|consent|engine|limited-task|review|windows|stack|consent|catalog)\.mjs:\d+/
  )
  console.error(
    'Isolated test failed',
    basename(name),
    line?.[0] ?? 'startup',
    e.name,
    String(e.message)
      .split('\n')[0]
      .replace(/([a-zA-Z0-9_-]{31,})/g, '[opaque]')
      .replace(/(password|secret|authorization|cookie|api[_ -]?key|bearer)[^,\n}]*/gi, '[redacted]')
      .slice(0, 140)
  )
  process.exitCode = 1
}
