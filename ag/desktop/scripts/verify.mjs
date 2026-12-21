import assert from 'node:assert/strict'
import { verifyNetworks } from './verify-networks.mjs'
import { verifyReviewBridge, verifyRuntimeInputs } from './parity/runtime-inputs.mjs'
import { join, relative, resolve, sep } from 'node:path'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { getCurrentFuseWire, FuseV1Options as F, FuseState } from '@electron/fuses'
import { extractFile } from '@electron/asar'
import { root, output, packageInfo, sha } from './runtime.mjs'
import { fixtures, hash } from './sources.mjs'

// Employee packages have no review app or personal evidence suite. Only the
// explicitly requested, read-only components check is available for them.
const args = process.argv.slice(2)
if (args.includes('--managed')) {
  assert.deepEqual(args, ['--managed', '--components-only'])
  await import('./verify-native.mjs')
} else {
  const write = process.argv.includes('--write')
  if (process.argv.slice(2).some(x => x !== '--write')) throw Error('Only --write is supported')
  assert.equal(realpathSync(output), output)
  const read = name => readFileSync(join(output, name), 'utf8')
  const receipt = name => JSON.parse(read('evidence/' + name + '.json'))
  const report = name => join(root, 'review', name)
  const store = (name, value) => {
    const path = join(output, name)
    if (write) writeFileSync(path, value)
    else assert.ok(readFileSync(path).equals(Buffer.from(value)), 'Stale receipt ' + name)
  }

  for (const [base, product, review] of [
    ['Windows/AG Desktop', 'AG Desktop.exe', false],
    ['Local/app', 'AG Desktop Review.exe', true]
  ]) {
    const path = join(output, base)
    const fuses = await getCurrentFuseWire(join(path, product))
    for (const flag of [
      F.RunAsNode,
      F.EnableNodeOptionsEnvironmentVariable,
      F.EnableNodeCliInspectArguments
    ]) {
      assert.equal(fuses[flag], FuseState.DISABLE)
    }
    for (const flag of [
      F.EnableCookieEncryption,
      F.OnlyLoadAppFromAsar,
      F.EnableEmbeddedAsarIntegrityValidation
    ]) {
      assert.equal(fuses[flag], FuseState.ENABLE)
    }
    const asar = join(path, 'resources/app.asar')
    const main = extractFile(asar, 'main/index.mjs')
    const harness = extractFile(asar, 'main/harness.cjs')
    assert.ok(main.equals(readFileSync(join(root, 'dist/main', review ? 'review.mjs' : 'index.mjs'))))
    assert.ok(harness.equals(readFileSync(join(root, 'dist/main/harness.cjs'))))
    assert.ok(
      extractFile(asar, 'main/decision.cjs').equals(readFileSync(join(root, 'dist/main/decision.cjs')))
    )
    const text = main.toString()
    verifyReviewBridge(text, harness)
    verifyRuntimeInputs(join(path, 'resources/runtime'), root)
    assert.equal(text.includes('AG_REVIEW_ORIGIN'), review)
    assert.equal(text.includes('process.send('), review)
    if (!review) assert.ok(text.includes('https://api.getag.org'))
    for (const name of [
      'worker.mjs',
      'draft.mjs',
      'presets.mjs',
      'paths.mjs',
      'desktop-host.mjs',
      'host.mjs',
      'startup-recovery.mjs',
      'paused-config.mjs',
      'ask.mjs',
      'plugin-consent.mjs',
      'ag-ui/index.mjs',
      'ag-ui/web-search.mjs',
      'ag-ui/quit-inspection.mjs',
      'ag-ui/package.json',
      'ag-ui/instructions.mjs',
      'ag-ui/held-input.mjs',
      'ag-ui/managed.mjs',
      'ag-ui/orchestra.mjs',
      'ag-ui/retry.mjs',
      'ag-ui/client.js'
    ]) {
      assert.ok(
        readFileSync(join(root, 'runtime', name)).equals(readFileSync(join(path, 'resources/runtime', name)))
      )
    }
  }
  const setup = receipt('setup')
  const installer = 'Windows/AG-Desktop-' + packageInfo.version + '-win-x64-setup.exe'
  assert.equal(setup.installerSHA256, await hash(join(output, installer)))
  assert.ok(setup.installed && setup.removed && setup.coldStart && setup.unmanagedFilePreserved)
  const enabled = setup.publicCapabilityStatus === 200
  assert.equal(setup.version, packageInfo.version)
  assert.equal(setup.presented, 'login')
  if (enabled) {
    assert.deepEqual(setup.capabilities, { version: 1, pkce: 'S256' })
    assert.equal(typeof setup.wallets, 'boolean')
  } else {
    assert.equal(setup.publicCapabilityStatus, undefined)
    assert.equal(setup.capabilities, undefined)
  }
  const desktop = receipt('desktop'),
    native = receipt('native'),
    sample = receipt('sample'),
    workflow = receipt('workflow')
  const reader = existsSync(join(output, 'evidence/reader.json')) ? receipt('reader') : undefined
  if (reader) {
    assert.ok(reader.exportReadback && reader.reader)
    assert.equal(reader.sha256, desktop.artifact.sha256)
  }
  for (const [name, digest] of [
    [desktop.artifact.name, desktop.artifact.sha256],
    [workflow.saved.artifact, workflow.saved.sha256],
    ...(reader ? [[reader.name, reader.sha256]] : []),
    [sample.artifact, sample.sha256],
    [native.artifact, native.sha256]
  ]) {
    assert.match(name, /^[a-z]+(?:-[a-z]+)*\.md$/)
    assert.equal(sha(readFileSync(join(output, 'evidence', name))), digest)
    assert.doesNotMatch(read('evidence/' + name), /<\/?(?:think(?:ing)?|reasoning)>/i)
  }
  assert.ok(desktop.restart && desktop.logout && desktop.encryptedFiles >= 3)
  assert.ok(desktop.artifact.savedAfterApproval && desktop.artifact.exportReadback)
  assert.ok(native.sourcePreviewMatches && native.confirmed && native.usage.siteModelVisible)
  assert.deepEqual(native.fileDialogs, ['folder', 'attachment', 'export'])
  for (const item of [desktop, native]) {
    const u = item.usage
    assert.equal(u.requests, u.site.length)
    assert.ok(u.requests >= 2 && u.site.every(r => r.model === item.model))
    assert.equal(
      u.tokens,
      u.site.reduce((sum, r) => sum + r.input + r.output + r.cacheRead + r.cacheWrite, 0)
    )
    assert.ok(Math.abs(u.cost - u.site.reduce((sum, r) => sum + r.cost, 0)) < 1e-8)
    assert.ok(u.cost > 0 && Math.abs(10 - u.cost - (u.balance ?? u.remaining)) < 1e-8)
  }
  const nativeCatalog = receipt('subscriptions')
  assert.deepEqual(
    [
      nativeCatalog.site,
      nativeCatalog.accountType,
      nativeCatalog.modelMapping,
      nativeCatalog.upstreamCredentials
    ],
    ['isolated', 'oauth', 'absent', false]
  )
  const platforms = ['anthropic', 'composite', 'openai']
  assert.deepEqual(nativeCatalog.groups.map(g => g.platform).sort(), platforms)
  for (const g of nativeCatalog.groups) {
    assert.ok(g.exclusive && g.check === 'available' && g.checkDidNotIssueKey)
    assert.ok(g.models.length && g.stableAfterRefresh && g.requests === 0 && g.revoked)
    if (g.platform !== 'composite')
      assert.ok(g.models.every(id => id.startsWith(g.platform === 'anthropic' ? 'claude-' : 'gpt-')))
  }
  const listed = platform => nativeCatalog.groups.find(g => g.platform === platform).models
  assert.deepEqual(listed('composite'), [...listed('anthropic'), ...listed('openai')].sort())

  const providers = receipt('providers')
  const small = 'Qwen3-0.6B',
    large = 'Qwen3-1.7B'
  assert.equal(providers.environment, 'isolated')
  assert.deepEqual(providers.providers, {
    anthropic: 'llama.cpp /v1/messages',
    openai: 'llama.cpp /v1/chat/completions'
  })
  assert.deepEqual(providers.runs.map(r => r.platform).sort(), platforms)
  function checkLedger(usage, expected, turns = 1) {
    assert.ok(usage.deviceAndSiteMatch && usage.requests >= 1 && usage.requests <= 4 * turns)
    assert.equal(usage.requests, usage.site.length)
    assert.deepEqual(usage.site.map(r => r.model).sort(), [...expected].sort())
    assert.equal(
      usage.tokens,
      usage.site.reduce((n, r) => n + r.input + r.output + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0), 0)
    )
    assert.ok(
      usage.tokens > 0 &&
        usage.cost > 0 &&
        Math.abs(usage.cost - usage.site.reduce((n, r) => n + r.cost, 0)) < 1e-8
    )
  }
  function checkStages(stages, expected, usage) {
    assert.deepEqual(
      stages.map(s => s.model),
      expected
    )
    const scheduled = stages.flatMap((s, i) => {
      const count = s.steps ?? s.requests
      assert.ok(s.state === 'done' && Number.isSafeInteger(count) && count >= 1 && count <= 4)
      if (i < stages.length - 1) assert.equal(count, 1)
      return Array(count).fill(s.model)
    })
    checkLedger(usage, scheduled)
  }
  for (const r of providers.runs) {
    assert.equal(r.drafts, 0)
    assert.ok(r.exclusive && r.nonEmptyAnswer && r.revoked && r.catalog === 'available')
    if (r.platform === 'composite') {
      assert.deepEqual([...r.models].sort(), [small, large])
      checkStages(r.stages, [small, large], r.usage)
    } else {
      const model = r.platform === 'anthropic' ? small : large
      assert.deepEqual(r.models, [model])
      checkLedger(
        r.usage,
        r.usage.site.map(() => model)
      )
    }
  }
  assert.equal(workflow.site, 'isolated')
  assert.ok(workflow.platform === 'composite' && workflow.mode === 'auto' && workflow.automaticPlanPreview)
  assert.ok(workflow.narrowWidth <= 720 && workflow.signedOutAndRevoked && workflow.resetToSingle)
  assert.equal(workflow.automaticDrafts, 0)
  assert.equal(workflow.saved.trigger, 'exportAnswer')
  assert.ok(workflow.saved.readBack && workflow.saved.artifact === 'workflow-result.md')
  checkStages(workflow.stages, [small, large, large], workflow.usage)
  const launched = read('evidence/launcher.txt')
  assert.ok(launched.includes('Verified two independent model servers.') && launched.includes('Clean exit.'))

  const packaged = receipt('packaged')
  assert.equal(packaged.environment, 'packaged-isolated')
  assert.equal(packaged.app, await hash(join(output, 'Local/app/resources/app.asar')))
  assert.equal(packaged.server, await hash(join(output, 'Local/host/ag-web.exe')))
  assert.equal(packaged.fixtures, await hash(join(output, 'Local/host/seed.exe')))
  assert.deepEqual(packaged.runs.map(r => r.platform).sort(), platforms)
  for (const r of packaged.runs) {
    assert.ok(r.pairedAndApproved && r.revoked)
    assert.equal(r.scopeSize, 1)
    const { text: content, ...counts } = r.chat
    assert.deepEqual(counts, { drafts: 0, cards: 0, files: 0 })
    assert.ok(content.trim())
    assert.doesNotMatch(content, /<\/?(?:think(?:ing)?|reasoning)>/i)
    if (r.platform === 'composite') {
      assert.deepEqual(r.models, [small, large])
      checkStages(r.stages, [small, large], r.usage)
    } else {
      const id = r.platform === 'anthropic' ? small : large
      assert.deepEqual(r.models, [id])
      assert.match(content.trim(), /^READY[.!]?$/i)
      assert.equal(r.sameWallet.profile, 'review')
      assert.equal(r.sameWallet.files, 0)
      assert.deepEqual(r.sameWallet.stages, Array(2).fill({ state: 'done', model: id, steps: 1 }))
      checkLedger(r.sameWallet.cumulative, Array(r.usage.requests + 2).fill(id), 2)
      checkLedger(
        r.usage,
        r.usage.site.map(() => id)
      )
    }
  }
  const layout = receipt('layout')
  assert.equal(layout.environment, 'packaged-isolated')
  for (const key of ['app', 'server', 'fixtures']) assert.equal(layout[key], packaged[key])
  assert.ok(
    layout.keyboardAndReload &&
      layout.running &&
      layout.switchedTask &&
      layout.inlineOrPanel &&
      layout.revoked
  )
  assert.deepEqual(layout.aborted, ['escape', 'blur', 'lostpointercapture', 'pointercancel'])
  assert.deepEqual(layout.actions, [
    'light',
    'minimum',
    'compact',
    'regular',
    'dark',
    'maximize',
    'maximized',
    'restore',
    'minimize',
    'restore',
    'progress',
    'close'
  ])
  checkStages(layout.stages, [small, large, large], layout.usage)
  const checked = layout.checks
  assert.ok(checked.compact.compact && checked.compact.width <= 710)
  assert.equal(checked.light.scheme, 'rgb(255, 255, 255)')
  assert.equal(checked.dark.scheme, 'rgb(0, 0, 0)')
  assert.ok(checked.maximized.width > checked.compact.width && checked.normal.width > checked.compact.width)
  for (const name of ['light', 'compact', 'restored', 'dark', 'maximized', 'normal', 'progress']) {
    const view = checked[name]
    assert.ok(view.device === 'win32' && view.native && view.noDrag && view.aligned)
    assert.ok(view.end <= view.available + 1 && view.available < view.width && view.mark >= 30)
    assert.ok(Math.abs(view.barHeight - view.captionHeight) <= 2 && Math.abs(view.captionHeight - 50) <= 1)
    assert.ok(view.fonts.length >= 5 && view.fonts.every(f => f === '14px'))
    if (!view.compact) {
      assert.ok(
        Math.abs(view.footer - view.account) < 1 && view.line > view.rail && view.line - view.rail <= 20
      )
    }
    assert.deepEqual(view.overflow, [])
  }
  const renderer = receipt('renderer-layout')
  assert.equal(renderer.environment, 'renderer-fixture')
  assert.equal(renderer.externalRequests, 0)
  assert.equal(renderer.modelRequests, 0)
  assert.deepEqual(
    renderer.platforms.map(p => p.platform),
    ['win32', 'darwin']
  )
  for (const branch of renderer.platforms) {
    assert.ok(branch.charts && branch.diagrams && branch.scroll && branch.stop && branch.keyboard)
    assert.ok(branch.sizes.some(v => v.width === 960) && branch.sizes.some(v => v.width === 350))
    for (const size of branch.sizes) {
      assert.ok(size.compact || size.widths >= 440)
      assert.deepEqual(size.hiddenOverflow, [])
      assert.ok(branch.platform === 'darwin' ? size.widthLeft >= 82 : size.widthRight >= 130)
    }
  }
  // Tie the HTML and every application JS/CSS asset to both binaries.
  const page = readFileSync(join(root, 'dist/ui/index.html'))
  assert.equal(sha(page), renderer.html)
  const entries = [...page.toString().matchAll(/(?:src|href)="\.\/(assets\/[\w.-]+\.(?:js|css))"/g)].map(
    m => m[1]
  )
  assert.ok(entries.some(n => n.endsWith('.js')) && entries.some(n => n.endsWith('.css')))
  for (const packagedApp of ['Local/app', 'Windows/AG Desktop']) {
    const archive = join(output, packagedApp, 'resources/app.asar')
    for (const item of ['index.html', ...entries])
      assert.ok(
        extractFile(archive, join('ui', item)).equals(readFileSync(join(root, 'dist/ui', item))),
        item
      )
  }
  for (const name of [
    'command-execution',
    'network-execution',
    'network-following',
    'single-review-anthropic',
    'single-review-openai',
    'command-network',
    'command-wallet',
    'command-focus',
    'command-budget',
    'command-memory',
    'command-graph',
    'command-usage',
    'command-result',
    'network-project',
    'network-project-dark',
    'network-dense',
    'network-weave',
    'network-detail',
    'network-isolate',
    'network-approval',
    'network-progress',
    'network-small',
    'network-dense-budget',
    'network-cross-layer',
    'sample-library',
    'sample-canvas',
    'sample-canvas-small',
    'frame-light',
    'frame-dark',
    'frame-maximized',
    'frame-compact',
    'frame-progress',
    'sample-visuals',
    'sample-visuals-dark'
  ]) {
    const capture = readFileSync(join(output, 'evidence', name + '.png'))
    assert.ok(capture.length > 10000 && capture.readUInt32BE(0) === 0x89504e47)
  }
  const chat = receipt('chat')
  assert.equal(chat.environment, 'packaged-isolated')
  assert.equal(chat.app, packaged.app)
  assert.equal(chat.server, packaged.server)
  assert.ok(chat.revoked && chat.suppression)
  assert.deepEqual(chat.followUp, { referencesDocument: true, items: 3 })
  assert.deepEqual(
    chat.turns.map(t => t.drafts),
    [0, 1, 0, 0]
  )
  for (const turn of chat.turns) {
    assert.ok(Number.isSafeInteger(turn.steps) && turn.steps >= 1 && turn.steps <= 4)
    if (turn.drafts === 0) assert.ok(turn.answer && turn.steps === 1)
  }
  assert.deepEqual(chat.manualExport, {
    formats: ['md', 'txt', 'pdf'],
    readBack: true,
    extraRequests: 0,
    extraCards: 0
  })
  assert.ok(chat.pdf.confirmed && chat.pdf.opened && chat.pdf.name === 'meeting.pdf')
  for (const [name, expected] of [
    ['meeting.pdf', chat.pdf.sha256],
    ['chat-export.pdf', chat.exportedPDF]
  ]) {
    const pdf = readFileSync(join(output, 'evidence', name))
    assert.equal(sha(pdf), expected)
    assert.ok(
      pdf.subarray(0, 5).toString() === '%PDF-' && pdf.subarray(-32).toString().trimEnd().endsWith('%%EOF')
    )
  }
  checkLedger(
    chat.usage,
    chat.turns.flatMap(t => Array(t.steps).fill(large)),
    chat.turns.length
  )
  const limited = receipt('limited-task')
  assert.equal(limited.environment, 'isolated')
  assert.equal(
    limited.shippedWorkerSha256,
    await hash(join(output, 'Windows/AG Desktop/resources/runtime/worker.mjs'))
  )
  assert.ok(limited.taskCompleted && limited.file.readBack && limited.matchedWebsite)
  assert.ok(limited.revocationAccepted && limited.retiredDeviceStatus === 401)
  assert.ok(limited.attempts >= 1 && limited.attempts <= 2 && limited.attempts === limited.ledger.requests)
  assert.deepEqual(limited.statuses, Array(limited.attempts).fill(200))
  assert.ok(
    limited.ledger.matchedByModel && limited.ledger.matchedByDay && limited.ledger.balanceDeltaMatches
  )
  const auth = receipt('permissions')
  for (const name of [
    'noWebSession',
    'webOnDevice',
    'deviceOnWeb',
    'oldAfterRotation',
    'disabledByOwner',
    'renewAfterDisable',
    'revoked'
  ])
    assert.equal(auth[name], 401)
  assert.ok(
    [403, 404].includes(auth.nonOwnerUpdate) &&
      auth.noAccess === 403 &&
      auth.emptyModels === 0 &&
      auth.zeroBalance.issue === 'quota'
  )

  const network = await verifyNetworks({ receipt, packaged, renderer, small, large })
  const walletNotice = enabled
    ? setup.wallets
      ? '检测时正式站已声明支持多分组授权。新增分组需在网页确认。'
      : '检测时正式站只提供单组设备授权。请在本机审阅版体验跨分组编排。'
    : '本次未探测正式站的分组能力。'
  const values = {
    ...network,
    walletNotice,
    date: statSync(join(output, 'evidence/native.json')).mtime.toLocaleDateString('sv-SE', {
      timeZone: 'Europe/London'
    }),
    version: packageInfo.version,
    requests: native.usage.requests,
    tokens: native.usage.tokens,
    cost: native.usage.cost,
    balance: native.usage.remaining,
    files: setup.files.toLocaleString('en-US'),
    siteTitle: enabled ? '正式站点已提供桌面授权入口' : '安装版已启动到登录入口',
    siteResult: enabled
      ? '匿名能力接口返回 HTTP 200，支持 S256 配对。这里只核验入口，未使用客户凭证或发起模型请求。'
      : '本次仅检查安装和登录界面，未连接正式站点或发起模型请求。',
    siteGuide: enabled
      ? '正式站已支持 S256 配对。授权前请核对账户、配对码和服务组。' + walletNotice
      : '这份安装记录未检查线上服务。',
    compareRequests: workflow.usage.requests,
    compareTokens: workflow.usage.tokens.toLocaleString('en-US'),
    compareCost: Number(workflow.usage.cost.toFixed(9)),
    nativeClaude: listed('anthropic').length,
    nativeGPT: listed('openai').length,
    nativeComposite: listed('composite').length,
    reviewRequests: providers.runs.find(r => r.platform === 'composite').usage.requests,
    reviewTokens: providers.runs.find(r => r.platform === 'composite').usage.tokens,
    artifact: read('evidence/' + native.artifact)
      .trim()
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
  }
  const html = readFileSync(report('report.html'), 'utf8').replace(/@@(\w+)@@/g, (_match, field) => {
    assert.ok(Object.hasOwn(values, field))
    return String(values[field])
  })
  store('README.md', readFileSync(report('README.md'), 'utf8').replace('@@siteGuide@@', values.siteGuide))
  for (const file of ['ag.png', 'ag-dark.png'])
    store('evidence/' + file, readFileSync(join(root, 'dist/main', file)))
  store('report.html', html)
  const manifest = 'SHA256SUMS.txt'
  for (const [, link] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
    const path = resolve(output, link)
    assert.ok(path.startsWith(output + sep))
    if (link !== manifest) assert.ok(statSync(path).isFile())
  }
  const paths = []
  function scan(folder) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      assert.ok(!entry.isSymbolicLink())
      if (entry.isDirectory()) scan(path)
      else if (path !== join(output, manifest)) paths.push(relative(output, path).replaceAll('\\', '/'))
    }
  }
  scan(output)
  assert.ok(paths.includes('Local/AG Desktop Review.exe') && !paths.includes('evidence/debug.png'))
  const rows = []
  let bytes = 0,
    installed = 0
  const expectedWeights = new Map(
    fixtures.filter(x => x.name.endsWith('.gguf')).map(x => ['Local/host/' + x.name, x.digest])
  )
  assert.equal(expectedWeights.size, 2)
  for (const file of expectedWeights.keys()) assert.ok(paths.includes(file))
  for (const path of paths.sort()) {
    const file = join(output, path)
    const n = statSync(file).size
    bytes += n
    if (path.startsWith('Windows/AG Desktop/')) installed++
    const digest = n > 8 * 1024 * 1024 ? await hash(file) : sha(readFileSync(file))
    if (path.endsWith('.gguf')) assert.equal(digest, expectedWeights.get(path))
    if (path.startsWith('Windows/')) assert.ok(!path.endsWith('.gguf') && !path.endsWith('/ag-web.exe'))
    rows.push(digest + '  ' + path + '\n')
  }
  assert.equal(installed, setup.files)
  store(manifest, rows.join(''))
  console.log(
    'Checked',
    rows.length,
    'files,',
    bytes,
    'bytes, both desktop binaries hardened, receipts verified'
  )
}
