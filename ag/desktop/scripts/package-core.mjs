// Both platforms use the same edition-specific entry, notices, integrity
// data and Electron settings. Review is only available for personal builds.
import { brandImages } from './brand-art.mjs'
import { desktopIdentity } from '../src/branding.ts'
import { source as upstream } from './upstream.mjs'
import { join } from 'node:path'
import { createPackage, getRawHeader, extractFile } from '@electron/asar'
import { flipFuses, FuseVersion, FuseV1Options as F, getCurrentFuseWire, FuseState } from '@electron/fuses'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { addons } from './graphics.mjs'
import { copy, root, packageInfo, sha } from './runtime.mjs'

const appName = (review, employee) =>
  employee ? 'ag-desktop-managed' : review ? 'ag-desktop-review' : 'ag-desktop'

export async function packEntry(resources, name, review = false, employee = false) {
  const identity = desktopIdentity(review, employee)
  const build = employee ? 'dist/managed' : 'dist'
  // Electron reads productName before main. It must keep selecting the
  // same appData directory, including on the first run after an upgrade.
  if (
    name !== identity.internal ||
    packageInfo.productName !== desktopIdentity(false).internal ||
    packageInfo.displayName !== desktopIdentity(false).display
  )
    throw Error('Check application identity')
  const app = join(resources, 'app.asar')
  const stage = join(root, employee ? '.tmp-build/managed' : '.tmp-build')
  mkdirSync(stage, { recursive: true })
  const source = mkdtempSync(join(stage, 'app-'))
  const version = packageInfo.version
  // The detached ordinary Node broker lives outside ASAR. Its digest is
  // compiled into Electron main; native owner revalidates its protected image.
  mkdirSync(join(resources, 'ag-updater'), { recursive: true })
  copyFileSync(join(root, build, 'main/update-broker.mjs'), join(resources, 'ag-updater/update-broker.mjs'))
  try {
    writeFileSync(
      join(source, 'package.json'),
      JSON.stringify({
        name: appName(review, employee),
        productName: name,
        displayName: identity.display,
        version,
        main: 'main/index.mjs',
        type: 'module'
      })
    )
    copy(join(root, build, 'ui'), join(source, 'ui'))
    mkdirSync(join(source, 'main'))
    for (const asset of [...brandImages, 'preload.cjs', 'harness.cjs', 'decision.cjs'])
      copyFileSync(join(root, build, 'main', asset), join(source, 'main', asset))
    copyFileSync(
      join(root, build, 'main', review ? 'review.mjs' : 'index.mjs'),
      join(source, 'main/index.mjs')
    )
    await createPackage(source, app)
  } finally {
    if (realpathSync(source) !== source || !source.startsWith(join(realpathSync(stage), 'app-')))
      throw Error('Invalid staging directory')
    rmSync(source, { recursive: true, maxRetries: 3 })
  }
  verifyEntry(app, review, employee)
  return sha(getRawHeader(app).headerString)
}

// Recheck the staged ASAR at installer and reopened archive boundaries.
// These are entry selection checks. Host lifetime and capability proofs
// belong to verifyReviewBridge, independently of the edition markers.
export function verifyEntry(app, review, employee) {
  const identity = desktopIdentity(review, employee)
  const metadata = JSON.parse(extractFile(app, 'package.json'))
  if (
    metadata.name !== appName(review, employee) ||
    metadata.productName !== identity.internal ||
    metadata.displayName !== identity.display ||
    metadata.version !== packageInfo.version ||
    metadata.main !== 'main/index.mjs'
  )
    throw Error('Mismatched application identity')
  const script = extractFile(app, metadata.main).toString()
  const preload = extractFile(app, 'main/preload.cjs').toString()
  const html = extractFile(app, 'ui/index.html').toString()
  const reviewOnly = /AG_REVIEW_ORIGIN|AG_SHIPPED|AG_QA_ELECTRON|process\.send\(/
  if (
    html.includes('<meta name="ag-edition" content="managed">') !== employee ||
    [script, preload].some(
      text =>
        text.includes('employee:input') !== employee ||
        (employee && (text.includes('ag:action') || reviewOnly.test(text)))
    ) ||
    (employee && (!script.includes(identity.id) || !script.includes(identity.internal))) ||
    script.includes('AG_REVIEW_ORIGIN') !== review ||
    (!review &&
      (!script.includes('https://api.getag.org') ||
        script.includes('process.send(') ||
        script.includes('AG_SHIPPED')))
  ) {
    throw Error('Mismatched client environment')
  }
}
export function packAssets(resources, notices) {
  mkdirSync(notices, { recursive: true })
  copy(join(root, 'notices'), notices)
  copy(addons, join(resources, 'lib/native', process.platform + '-' + process.arch))
  copyFileSync(upstream('LICENSE'), join(notices, 'DeepSeek-Harness-LICENSE.txt'))
  copyFileSync(join(root, 'node_modules/zod/LICENSE'), join(notices, 'zod-LICENSE.txt'))
  for (const f of ['JetBrainsMono-LICENSE.txt', 'NotoSansSC-LICENSE.txt']) {
    copyFileSync(join(root, '../frontend/public/fonts', f), join(notices, f))
  }
  for (const name of ['elkjs', 'chart.js'])
    copyFileSync(join(root, 'node_modules', name, 'LICENSE.md'), join(notices, name + '-LICENSE.txt'))
  for (const pkg of [
    'vue',
    'marked',
    '@fontsource-variable/noto-sans-sc',
    'beautiful-mermaid',
    'entities',
    '@kurkle/color',
    'yaml',
    'smol-toml'
  ]) {
    copyFileSync(
      join(root, 'node_modules', pkg, 'LICENSE'),
      join(notices, pkg.replace('/', '-') + '-LICENSE.txt')
    )
  }
}
function configuration(inspect) {
  return {
    [F.RunAsNode]: false,
    [F.EnableNodeOptionsEnvironmentVariable]: false,
    [F.EnableNodeCliInspectArguments]: inspect,
    [F.EnableEmbeddedAsarIntegrityValidation]: true,
    [F.OnlyLoadAppFromAsar]: true,
    [F.EnableCookieEncryption]: true
  }
}
export async function harden(exe, inspect = false) {
  await flipFuses(exe, { version: FuseVersion.V1, ...configuration(inspect) })
  await verifyFuses(exe, inspect)
}
export async function verifyFuses(exe, inspect = false) {
  const fuses = configuration(inspect)
  const actual = await getCurrentFuseWire(exe)
  for (const [k, v] of Object.entries(fuses))
    if (actual[k] !== (v ? FuseState.ENABLE : FuseState.DISABLE)) throw Error('Fuse mismatch ' + k)
}
