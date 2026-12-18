import { build } from 'esbuild'
import { mkdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { releaseInputs } from '../src/main/updates/release-inputs.mjs'
import { stageBrand } from './brand-art.mjs'

const employee = process.argv[2] === '--managed'
if (process.argv.length !== (employee ? 3 : 2)) throw Error('Expected only the optional --managed build flag')
await import('./identity.mjs')
const { desktopAdapters } = await import('./bridges.mjs')
const main = employee ? 'dist/managed/main' : 'dist/main'
const edition = { __AG_EMPLOYEE__: String(employee) }
const common = {
  define: edition,
  bundle: true,
  platform: 'node',
  target: 'node24',
  external: ['electron', 'original-fs'],
  legalComments: 'eof',
  treeShaking: true,
  plugins: [desktopAdapters],
  minifySyntax: true
}
await mkdir(main, { recursive: true })
await stageBrand(main)
if (
  releaseInputs.enabled &&
  createHash('sha256').update(readFileSync('src/main/updates/native-host.mjs')).digest('hex') !==
    releaseInputs.nativeHostSha256
)
  throw Error('Review native updater adapter provenance')
// Separate detached Node entry: it must survive Electron shutdown.
await build({
  ...common,
  entryPoints: ['src/main/updates/broker-entry.mjs'],
  format: 'esm',
  outfile: main + '/update-broker.mjs'
})
const brokerDigest = createHash('sha256')
  .update(readFileSync(main + '/update-broker.mjs'))
  .digest('hex')
edition.__AG_UPDATE_BROKER_SHA256__ = JSON.stringify(brokerDigest)
await build({
  ...common,
  entryPoints: [employee ? 'src/main/managed/preload.ts' : 'src/main/preload.ts'],
  format: 'cjs',
  outfile: main + '/preload.cjs'
})
await build({
  ...common,
  entryPoints: ['src/main/harness.ts'],
  format: 'cjs',
  outfile: main + '/harness.cjs'
})
await build({
  ...common,
  entryPoints: ['src/main/decision-preload.ts'],
  format: 'cjs',
  loader: { '.woff2': 'dataurl' },
  outfile: main + '/decision.cjs'
})
for (const lab of employee ? [false] : [false, true]) {
  await build({
    ...common,
    entryPoints: [employee ? 'src/main/managed/main.ts' : 'src/main/index.ts'],
    format: 'esm',
    outfile: main + '/' + (lab ? 'review' : 'index') + '.mjs',
    define: { ...edition, __AG_REVIEW__: String(lab) }
  })
}
