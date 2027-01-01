import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'

const runtime = new URL('../runtime/', import.meta.url)
const hostSource = await readFile(new URL('host.mjs', runtime), 'utf8')
const patchSource = hostSource.match(/^function patch\([\s\S]*?^\}/m)?.[0]
assert.ok(patchSource, 'U3 boot seam: host.mjs no longer exposes its patch composition function')
const [{ managedRows }, { resumeRowsFor }, { mcpRows }, { safeRows, savedProfileRows }] = await Promise.all([
  import(new URL('ag-ui/managed.mjs', runtime).href),
  import(new URL('ag-ui/quit-inspection.mjs', runtime).href),
  import(new URL('ag-ui/mcp-credentials.mjs', runtime).href),
  import(new URL('startup-recovery.mjs', runtime).href)
])

const makePatch = Function(
  'managedRows',
  'resumeRowsFor',
  'speechRows',
  'base',
  `return (${patchSource.replaceAll('import.meta.url', 'base')})`
)(managedRows, resumeRowsFor, () => [], new URL('host.mjs', runtime).href) as (
  primary: string,
  model: string,
  port: number,
  language: string,
  resume: Record<string, unknown> | undefined,
  paused: boolean
) => Record<string, unknown>[]

const profileLayers = PROFILE_TEMPLATES.web.bundles.map(name =>
  loadOverlayPatches('dsh', fileURLToPath(import.meta.resolve(name + '/cordis.patch.yml')))
)
const mcp = mcpRows(composeEntries, profileLayers)
const runtimePath = fileURLToPath(runtime)

function stableName(value: unknown) {
  if (typeof value !== 'string') return value
  try {
    const path = fileURLToPath(value)
    if (path.startsWith(runtimePath)) return path.slice(runtimePath.length).replaceAll('\\', '/')
  } catch {
    // Package names and ordinary strings are already stable expected values.
  }
  return value
}

function stableRow(row: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const key of ['id', 'disabled', 'config', 'isolate']) if (key in row) result[key] = row[key]
  if ('name' in row) result.name = stableName(row.name)
  if (Array.isArray(row.insert)) result.insert = row.insert.map(value => stableRow(value))
  return result
}

function rows(paused: boolean) {
  return [
    ...makePatch('ag-7', 'fixture-model', 43123, 'en', undefined, paused),
    ...mcp,
    ...(paused ? [...safeRows, ...savedProfileRows] : [])
  ].map(stableRow)
}

// This is intentionally a literal compatibility record. During U3, update all
// four records from the rc.4 Host composition, then review each changed row;
// do not replace the lists with a broad "contains these ids" assertion.
const expectedNormal = [
  { id: 'authentication-token', disabled: true },
  { id: 'desktop-product-telemetry', disabled: true },
  { id: 'product-analytics', disabled: true },
  { id: 'session-log-deepseek', disabled: true },
  { id: 'plugin-package-inventory-deepseek', disabled: true },
  { id: 'ui-settings-session-log', disabled: true },
  { id: 'session-telemetry-otel', config: { mode: 'DISABLED' } },
  { id: 'ui-brand-official', disabled: true },
  { id: 'deepseek-account', disabled: true },
  { id: 'ui-settings-account', disabled: true },
  { id: 'ui-account-notifications', disabled: true },
  { id: 'llm-deepseek', disabled: true },
  { id: 'llm-deepseek-account', disabled: true },
  { id: 'ui-settings-models', disabled: true },
  { id: 'remote-connection', disabled: true },
  { id: 'web-search-deepseek', disabled: true },
  { id: 'web-deepseek-api', disabled: true },
  { id: 'speech-to-text-deepseek', config: { providerId: 'ag-deepseek-asr' } },
  { id: 'text-to-speech-deepseek', config: { providerId: 'ag-deepseek-tts' } },
  {
    insert: [{ id: 'ag-ui', name: 'ag-ui/index.mjs', config: { provider: 'ag-7', model: 'fixture-model' } }]
  },
  { id: 'web-runtime', config: { openBrowser: false, printUrl: false } },
  { id: 'webserver', config: { host: '127.0.0.1', port: 43123 } },
  { id: 'agent-default-model', disabled: true },
  { id: 'llm-pi-ai', config: { providers: {} } },
  { id: 'session-auto-resume', config: { policy: 'ask', unsettledPolicy: 'ask' } },
  { id: 'credentials', disabled: true },
  { insert: [{ id: 'ag-mcp-credentials', name: 'ag-ui/mcp-credentials.mjs' }] }
]

const expectedPaused = [
  { id: 'authentication-token', disabled: true },
  { id: 'desktop-product-telemetry', disabled: true },
  { id: 'product-analytics', disabled: true },
  { id: 'session-log-deepseek', disabled: true },
  { id: 'plugin-package-inventory-deepseek', disabled: true },
  { id: 'ui-settings-session-log', disabled: true },
  { id: 'session-telemetry-otel', config: { mode: 'DISABLED' } },
  { id: 'ui-brand-official', disabled: true },
  { id: 'deepseek-account', disabled: true },
  { id: 'ui-settings-account', disabled: true },
  { id: 'ui-account-notifications', disabled: true },
  { id: 'llm-deepseek', disabled: true },
  { id: 'llm-deepseek-account', disabled: true },
  { id: 'ui-settings-models', disabled: true },
  { id: 'remote-connection', disabled: true },
  { id: 'web-search-deepseek', disabled: true },
  { id: 'web-deepseek-api', disabled: true },
  { id: 'speech-to-text-deepseek', config: { providerId: 'ag-deepseek-asr' } },
  { id: 'text-to-speech-deepseek', config: { providerId: 'ag-deepseek-tts' } },
  {
    insert: [
      {
        id: 'ag-ui',
        name: 'ag-ui/index.mjs',
        config: { provider: 'ag-7', model: 'fixture-model', paused: true }
      }
    ]
  },
  { id: 'web-runtime', config: { openBrowser: false, printUrl: false } },
  { id: 'webserver', config: { host: '127.0.0.1', port: 43123 } },
  { id: 'agent-default-model', disabled: true },
  { id: 'llm-pi-ai', config: { providers: {} } },
  { id: 'session-auto-resume', config: { policy: 'ask', unsettledPolicy: 'ask' } },
  { id: 'credentials', disabled: true },
  { insert: [{ id: 'ag-mcp-credentials', name: 'ag-ui/mcp-credentials.mjs' }] },
  { id: 'hmr', disabled: true },
  { id: 'config-editor', disabled: true },
  { id: 'settings', disabled: true },
  { insert: [{ id: 'ag-paused-config', name: 'paused-config.mjs' }] },
  { id: 'plugin-manager', isolate: { profileContext: 'ag-saved' } },
  { id: 'shell-env', isolate: { profileContext: 'ag-saved' } },
  { id: 'upstream-skills', isolate: { profileContext: 'ag-saved' } },
  { id: 'creation-recommendations', isolate: { profileContext: 'ag-saved' } },
  {
    insert: [
      { id: 'ag-saved-profile', name: 'startup-recovery.mjs', isolate: { profileContext: 'ag-saved' } }
    ]
  }
]

test('Host overlay keeps the rc.1 row order for Personal and Employee normal and paused launches', () => {
  // host.mjs is shared by both separately packaged editions. Keeping the same
  // four comparisons makes that shared composition an explicit fact.
  for (const edition of ['Personal', 'Employee']) {
    assert.deepEqual(rows(false), expectedNormal, `${edition} normal Host rows changed`)
    assert.deepEqual(rows(true), expectedPaused, `${edition} paused Host rows changed`)
  }
})

test('Host authentication keeps AG secret and cookie fields', () => {
  assert.match(
    hostSource,
    /message\.profile === undefined \? message\.secret : message\.profile\?\.secret/,
    'U3 auth seam: profile.secret is no longer the Host secret source'
  )
  assert.match(
    hostSource,
    /await ctx\.plugin\(desktopAuth, \{ readSecret: \(\) => secret \}\)\.await\(\)/,
    'U3 auth seam: desktopAuth no longer receives the launch secret'
  )
  assert.match(
    hostSource,
    /ctx\.connection\.authentication\.authenticate\(\{\s*headers: \{ cookie: 'dsh-desktop-session=' \+ secret \}\s*\}\)/,
    'U3 auth seam: dsh-desktop-session cookie field changed'
  )
})
