// Data-only. No Electron, sockets, children, package, home or native services.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { crc32, deflateSync } from 'node:zlib'

const load = (name: string) => import(new URL('../' + name, import.meta.url).href)
const privateQaAvailable = existsSync(new URL('../scripts/qa-origin.mjs', import.meta.url))
const register = privateQaAvailable
  ? test
  : (name: string, _optionsOrFn: unknown, _fn?: unknown) =>
      test(name, { skip: 'private QA origin module not in public export' }, () => {})
const originProbe = privateQaAvailable ? await load('scripts/origin-probe.mjs') : null
const qaOrigin = privateQaAvailable ? await load('scripts/qa-origin.mjs') : null
const { commands, plan, coverage, names, now, observeWrites } = originProbe ?? {}
const { checkRun, checkRoster, customerFolder } = qaOrigin ?? {}
const { sha, save, pinned, paths } = await load('scripts/origin-inputs.mjs')
const { screenChecks, screenArgs, screenFrames } = await load('scripts/qa-screens.mjs')
const { checkCustomerReceipt, screenOptions, inspectProfile, needsChat, launchFor, launchCount, checkTurns } =
  await load('scripts/qa-customer.mjs')
const { default: peer } = await load('tests/lab/customer-peer.cjs')
const { models } = await load('tests/lab/screen-models.mjs')
const row = (name: string) => screenChecks.find((r: any) => r.name === name)
const buildSHA = sha('synthetic build')
const site = 'http://127.0.0.1:55213'
const makeFolder = (): Disposable & { path: string } => {
  // @types/node 24.10.1 declares even the synchronous handle as AsyncDisposable.
  const dir = mkdtempDisposableSync(join(realpathSync(tmpdir()), 'customer-'))
  return { path: dir.path, [Symbol.dispose]: dir.remove.bind(dir) }
}

register('same 11 groups and 111 frames, independent 2 / 4 / 11 customer schedules', () => {
  assert.equal(screenChecks.filter((r: any) => screenArgs(r.name).includes('--asar')).length, 2)
  assert.equal(commands(buildSHA).filter((a: string[]) => a.includes('--asar')).length, 4)
  const all = commands(buildSHA, true)
  assert.equal(all.length, 11)
  assert.equal(new Set(screenChecks.flatMap(screenFrames)).size, 111)
  assert.equal(
    screenChecks.reduce((n: number, r: any) => n + launchCount(r.name), 0),
    26
  )
  assert.equal(screenChecks.flatMap(names).length, 122)
  for (const [i, r] of screenChecks.entries()) {
    const args = [
      '--english',
      '--customer',
      '--asar',
      ...(r.name === 'approvals' ? ['--frame-scale=1'] : []),
      '--screen=' + r.name
    ]
    assert.deepEqual(all[i], ['scripts/origin-probe.mjs', '--origin-customer=' + buildSHA, ...args])
    assert.equal(plan(r, true).entry, 'app.asar/main/index.mjs')
    screenOptions(args, r.name)
    for (const extra of ['--brand-before', '--plugin', '--screen=graph', '--hub', '--voice', '--asar'])
      assert.throws(() => screenOptions([...args, extra], r.name))
    for (const extra of ['--frame-scale=1.25', '--inspect', '--proxy-server=direct'])
      assert.throws(() => screenOptions([...args, extra], r.name))
    for (const arg of ['--customer', '--asar', '--english'])
      assert.throws(() =>
        screenOptions(
          args.filter(v => v !== arg),
          r.name
        )
      )
  }
  assert.throws(() => needsChat('unknown'))
  assert.throws(() => commands('short', true))
})

const roster = (full: boolean) => ({
  ...coverage(full),
  buildSHA,
  runs: screenChecks.map((r: any) => ({
    ...plan(r, full),
    buildSHA,
    ...(full && { profileSHA: sha(r.name) })
  }))
})
register('neither roster can certify mixed, repeated, reordered, relabelled or incomplete attendance', () => {
  checkRoster(roster(true), true)
  checkRoster(roster(false), false)
  for (const full of [false, true]) {
    assert.throws(() => checkRoster(roster(!full), full))
    for (let i = 0; i < 11; i++) {
      const mixed = roster(full)
      mixed.runs[i] = roster(!full).runs[i]
      assert.throws(() => checkRoster(mixed, full))
    }
  }
  for (const change of [
    (s: any) => s.runs.pop(),
    (s: any) => s.runs.reverse(),
    (s: any) => s.runs.push(s.runs[0]),
    (s: any) => (s.runs[1].profileSHA = s.runs[0].profileSHA),
    (s: any) => (s.runs[3].buildSHA = sha('stale')),
    (s: any) => (s.runs[0].args = screenArgs('lifecycle')),
    (s: any) => (s.runs[4].entry = 'dist/main/review.mjs'),
    (s: any) => (s.allCustomer = false)
  ]) {
    const s = roster(true)
    change(s)
    assert.throws(() => checkRoster(s, true))
  }
})

register('the second set copies only the pinned begin and build and never overwrites either set', () => {
  using dir = makeFolder()
  const p = paths('mac', '0.8.0', dir.path)
  mkdirSync(p.evidence, { recursive: true })
  const start = { synthetic: true }
  const build = { beginSHA: save(join(p.evidence, 'begin.json'), start) }
  const pin = save(join(p.evidence, 'build.json'), build)
  save(join(p.evidence, 'source.json'), { original: true })
  const second = customerFolder(p, build, pin)
  assert.notEqual(p.evidence, second.evidence)
  assert.deepEqual(pinned(join(second.evidence, 'build.json'), pin), build)
  assert.deepEqual(pinned(join(second.evidence, 'begin.json'), build.beginSHA), start)
  assert.throws(() => customerFolder(p, build, pin))
})

register('fresh profile inspection refuses aliases, foreign homes and extra switches', () => {
  using dir = makeFolder()
  const scratch = dir.path
  const home = join(scratch, 'ag-shell-abc123')
  const data = join(home, 'AG Desktop')
  mkdirSync(data, { recursive: true })
  mkdirSync(join(home, 'Documents E'))
  const boot = join(home, 'main.cjs')
  writeFileSync(boot, 'synthetic')
  const env = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: home + '/',
    AG_REVIEW_ORIGIN: site
  }
  for (const mac of [false, true]) {
    const args = [
      '--user-data-dir=' + data,
      '--disable-background-networking',
      ...(mac
        ? [
            '--noerrdialogs',
            '--use-mock-keychain',
            '--disable-breakpad',
            '--disable-crash-reporter',
            '--mute-audio',
            '--disable-renderer-backgrounding',
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows'
          ]
        : []),
      boot
    ]
    assert.equal(inspectProfile({ args, env }, scratch, mac, 'branding', 0), sha(data))
    if (mac)
      assert.throws(() =>
        inspectProfile(
          { args: args.filter(a => a !== '--use-mock-keychain'), env },
          scratch,
          true,
          'branding',
          0
        )
      )
    for (const extra of ['--user-data-dir=' + scratch, '--inspect', '--proxy-server=private'])
      assert.throws(() => inspectProfile({ args: [extra, ...args], env }, scratch, mac))
    for (const name of ['TEMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'AG_REVIEW_ORIGIN'])
      assert.throws(() => inspectProfile({ args, env: { ...env, [name]: scratch } }, scratch, mac))
    assert.throws(() => inspectProfile({ args, env }, home, mac))
  }
  writeFileSync(join(data, 'prior'), 'synthetic')
  const args = ['--user-data-dir=' + data, '--disable-background-networking', boot]
  assert.throws(() => inspectProfile({ args, env }, scratch, false, 'branding', 0), /Pre-existing/)
  assert.equal(inspectProfile({ args, env }, scratch, false, 'branding', 1), sha(data))
})

const remote = 'https://api.getag.org'
const redirect = 'http://127.0.0.1:54327/ag/callback'
const verifier = 'v'.repeat(43)
const authorize = () =>
  new URL(
    remote +
      '/oauth/desktop/authorize?' +
      new URLSearchParams({
        response_type: 'code',
        client_id: 'ag-desktop',
        redirect_uri: redirect,
        state: 's'.repeat(43),
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url')
      })
  )
const exchange = {
  grant_type: 'authorization_code',
  redirect_uri: redirect,
  code: 'a'.repeat(43),
  code_verifier: verifier
}
function fakePeer(chat = false) {
  const sent: string[] = []
  const send = async (url: URL, options: any) => {
    assert.equal(options.redirect, 'error')
    sent.push(url.origin + url.pathname)
    return { status: 200, text: async () => 'AG_>' }
  }
  return { ...peer.customerPeer(site, chat, send, 'a'.repeat(32)), sent }
}

register('only one consent callback and the matching S256 exchange reach the synthetic transport', async () => {
  const client = fakePeer()
  const post = (body: any) =>
    client.fetch(remote + '/api/v1/desktop/token', {
      method: 'POST',
      redirect: 'error',
      body: JSON.stringify(body)
    })
  await assert.rejects(post(exchange))
  await client.open(authorize().href)
  await assert.rejects(client.open(authorize().href))
  await assert.rejects(post({ ...exchange, code_verifier: 'x'.repeat(43) }))
  await post(exchange)
  await assert.rejects(post(exchange))
  assert.deepEqual(client.sent, [redirect, site + '/api/v1/desktop/token'])
  assert.equal(client.counts.callback, 1)
  assert.equal(client.counts.exchanges, 1)
  assert.equal(client.counts.refused, 4)
})

register('no raw loopback, external links, forged callbacks, redirects, unlisted endpoints or wrong verbs', async () => {
  const client = fakePeer(true)
  const post = { method: 'POST', redirect: 'error' }
  for (const url of [
    site,
    remote,
    'http://localhost:55213',
    'http://127.0.0.1:80',
    'http://a@127.0.0.1:53000'
  ])
    await assert.rejects(client.fetch(url + '/v1/usage', post))
  for (const suffix of ['?x=1', '#frag', '/', '/..', '/extra'])
    await assert.rejects(client.fetch(remote + '/v1/chat/completions' + suffix, post))
  for (const path of ['/v1/images/generations', '/api/v1/desktop/revoke', '/v1/models', '/v1/usage'])
    await assert.rejects(client.fetch(remote + path, post))
  for (const change of [{ redirect: 'follow' }, { method: 'GET' }, { headers: { host: 'wrong' } }])
    await assert.rejects(client.fetch(remote + '/v1/chat/completions', { ...post, ...change }))
  for (const bad of [
    redirect + '?x',
    redirect + '#y',
    site + '/ag/callback',
    redirect.replace('54327', '00123'),
    redirect.replace('http:', 'https:'),
    redirect.replace('127.', '128.'),
    redirect.replace('127.', 'a@127.')
  ]) {
    const link = authorize()
    link.searchParams.set('redirect_uri', bad)
    await assert.rejects(client.open(link.href))
  }
  await assert.rejects(client.open(authorize().href.replace('/authorize', '/other')))
  await assert.rejects(client.open(authorize().href + '&extra=1'))
  assert.deepEqual(client.sent, [])
})

register('only the seven chat scenarios can POST, the other four are silent', async () => {
  for (const r of screenChecks) {
    const chat = !['approvals', 'appearance', 'graph', 'mark'].includes(r.name)
    assert.equal(needsChat(r.name), chat)
    const p = fakePeer(needsChat(r.name))
    await p.fetch(remote + '/v1/models', { method: 'GET', redirect: 'error' })
    const request = p.fetch(remote + '/v1/chat/completions', { method: 'POST', redirect: 'error' })
    if (chat) await request
    else await assert.rejects(request)
    assert.deepEqual(p.sent, [site + '/v1/models', ...(chat ? [site + '/v1/chat/completions'] : [])])
  }
})

const sequences: Record<string, string> = {
  lifecycle: 'questions questions after dismiss dismiss lost rejected hanging done',
  automatic: 'intro autoAbort autoAbort resumed autoAnswer autoAnswer autoAnswer complete',
  disconnected: 'baseline receipt accepted next',
  status: 'finished broken working pending',
  branding: 'remember',
  models: 'saved resumed pending',
  indicators: 'sample percent hold'
}
function sample(name: string, mac: boolean) {
  const platform = mac ? 'darwin' : 'win32'
  const arch = mac ? 'arm64' : 'x64'
  const runtime = { tree: sha(platform + 'runtime'), bytes: 1, count: 1, links: 0 }
  const artifacts = { runtime, customer: sha('main'), asar: sha('asar'), node: sha(platform + 'node') }
  const profileSHA = sha(name + platform)
  const calls =
    sequences[name]?.split(' ').map((tag, i) => ({
      tag,
      title: false,
      model:
        name === 'models'
          ? i === 2
            ? 'gpt-6.1-sol'
            : 'custom-max'
          : name === 'automatic' && [1, 4].includes(i)
            ? 'gpt-contract'
            : 'claude-contract',
      foreground: name === 'automatic' && [2, 5, 6].includes(i),
      afterTool: name === 'automatic' ? i === 6 : name === 'lifecycle' && [1, 4].includes(i),
      ...(name === 'models' && i && { effort: i === 1 ? 'high' : 'xhigh' })
    })) ?? []
  const count = name === 'appearance' ? 4 : ['branding', 'models'].includes(name) ? 3 : 2
  const observations = Array.from({ length: count }, (_, i) => {
    const consent = Number(i === 1)
    return {
      packaged: true,
      inspector: false,
      identity: 'AG Desktop',
      isolated: true,
      contained: true,
      exactPage: true,
      mainSHA: artifacts.customer,
      nodeSHA: artifacts.node,
      graphApprovals: name === 'automatic' && i === 1 ? 2 : 0,
      traffic: {
        consent,
        callback: consent,
        exchanges: consent,
        refused: 0,
        chat: name === 'models' ? i : consent * calls.length
      }
    }
  })
  const launches = observations.map((_, i) => ({
    shutdown: { code: 0, signal: null, drained: true, hosts: i ? 1 : 0 },
    profileSHA,
    entrySHA: artifacts.asar,
    bootstrap: sha('boot'),
    at: now()
  }))
  const run = {
    ...plan(row(name), true),
    platform,
    arch,
    runtime,
    profileSHA,
    launches,
    buildSHA,
    shellSHA: mac ? sha('shell') : 'ec4ab5bd768c11b5aa5768faabe122ccd007ebb17718c8280cff4b5c608bbe7e',
    ...(mac && { plistSHA: sha('plist') })
  }
  const customer = {
    mode: 'customer-asar/1',
    entry: 'app.asar/main/index.mjs',
    profileSHA,
    freshProfile: true,
    buildSHA,
    observations,
    requests: { capabilities: 1, token: 1, models: 9, usage: 1, chat: calls.length, refused: 0 }
  }
  return {
    report: { platform, arch, name, customer, calls, result: { platform } },
    run,
    build: { artifacts }
  }
}

for (const mac of [false, true]) {
  register((mac ? 'Mac' : 'Windows') + ' rejects all 121 customer evidence corruptions', () => {
    let rejected = 0
    for (const { name } of screenChecks) {
      const valid = sample(name, mac)
      checkCustomerReceipt(valid.report, valid.run, valid.build)
      for (const edit of [
        (s: any) => (s.run.launches.at(-1).entrySHA = sha('old')),
        (s: any) => (s.report.customer.observations.at(-1).mainSHA = sha('old')),
        (s: any) => (s.run.runtime = { ...s.run.runtime, tree: sha('old') }),
        (s: any) => (s.report.customer.observations.at(-1).nodeSHA = sha('old')),
        (s: any) => (s.report.customer.observations[1].inspector = true),
        (s: any) => (s.report.customer.observations[1].traffic.callback = 0),
        (s: any) => (s.report.customer.observations[1].identity = 'AG Desktop Review'),
        (s: any) => (s.run.launches[0].profileSHA = sha('foreign')),
        (s: any) => (s.run.mode = 'review'),
        (s: any) => (s.report.customer.buildSHA = sha('old')),
        (s: any) => s.run.launches.pop()
      ]) {
        const copy = structuredClone(valid)
        edit(copy)
        assert.throws(() => checkCustomerReceipt(copy.report, copy.run, copy.build))
        rejected++
      }
    }
    assert.equal(rejected, 121)
  })
  register((mac ? 'Mac' : 'Windows') + ' requires independent evidence on every group and every relaunch', () => {
    for (const r of screenChecks) {
      const valid = sample(r.name, mac)
      const verify = (s: any) => checkCustomerReceipt(s.report, s.run, s.build)
      verify(valid)
      for (const edit of [
        (s: any) => delete s.report.customer,
        (s: any) => (s.report.customer.buildSHA = sha('old')),
        (s: any) => (s.report.customer.profileSHA = sha('another')),
        (s: any) => (s.report.customer.freshProfile = false),
        (s: any) => (s.report.customer.requests.token = 2),
        (s: any) => (s.report.customer.requests.refused = 1),
        (s: any) => (s.report.customer.observations[1].traffic.callback = 0),
        (s: any) => (s.report.customer.observations[1].graphApprovals = 1),
        (s: any) => (s.report.customer.observations.at(-1).exactPage = false),
        (s: any) => (s.report.customer.observations.at(-1).contained = false),
        (s: any) => (s.report.customer.observations.at(-1).isolated = false),
        (s: any) => (s.report.customer.observations.at(-1).nodeSHA = sha('different')),
        (s: any) => (s.report.customer.observations.at(-1).mainSHA = sha('review')),
        (s: any) => (s.run.launches[0].entrySHA = sha('review')),
        (s: any) => delete s.run.launches[0].shutdown,
        (s: any) => (s.run.launches[0].shutdown.hosts = 1),
        (s: any) => (s.run.launches.at(-1).shutdown.hosts = 0),
        (s: any) => (s.run.launches.at(-1).shutdown.drained = false),
        (s: any) => (s.run.launches[1].shutdown.signal = 'SIGTERM'),
        (s: any) => (s.run.runtime = { ...s.run.runtime, tree: sha('other') }),
        (s: any) => s.run.launches.pop(),
        (s: any) => (s.report.calls = s.report.calls.length ? [] : [{ title: true }])
      ]) {
        const copy = structuredClone(valid)
        edit(copy)
        assert.throws(() => verify(copy))
      }
    }
  })
}

function brand(customer: boolean) {
  const frame = {
    title: 'AG_>',
    word: 'AG_>',
    stable: true,
    fits: true,
    account: true,
    single: true,
    language: 'en-GB',
    width: 45,
    about: customer ? 'AG_>' : 'AG_> Review',
    name: customer ? 'AG Desktop' : 'AG Desktop Review',
    menu: customer ? 'AG_>' : 'AG_> Review',
    windowTitle: customer ? 'AG_>' : 'AG_> · Local review'
  }
  return {
    baseline: false,
    restoredSession: true,
    newLogins: 0,
    previous: { ...frame, callback: true },
    wide: frame,
    narrow: frame
  }
}

register('no silent substitute, fake delegation, duplicate prompt or extra title', () => {
  const { calls } = sample('automatic', false).report
  const title = { ...calls[0], title: true }
  checkTurns('automatic', [title, ...calls])
  assert.throws(() => checkTurns('automatic', [title, title, ...calls]))
  assert.throws(() => checkTurns('automatic', [calls[0], ...calls]))
  assert.throws(() => checkTurns('automatic', calls.slice(1)))
  calls[1].model = 'claude-contract'
  assert.throws(() => checkTurns('automatic', calls))
  calls[1].foreground = true
  assert.throws(() => checkTurns('automatic', calls))
})

register('retail and review branding are mutually exclusive, including Mac menu, restart and title', () => {
  const { calls } = sample('branding', true).report
  for (const customer of [false, true]) {
    const verify = (r: any) => row('branding').verify(r, calls, { customer, mac: true })
    verify(brand(customer))
    assert.throws(() => verify(brand(!customer)))
    assert.throws(() => verify({ ...brand(customer), newLogins: 1 }))
  }
  const bad = brand(true)
  bad.wide.menu = 'AG_> Review'
  assert.throws(() => row('branding').verify(bad, calls, { customer: true, mac: true }))
})

register('customer model is selectable via product action, review retains its hidden saved alias', async () => {
  const actions: string[] = []
  await models.select({
    tab: {
      evaluate: async (fn: Function, id: string) =>
        runInNewContext('(' + fn + ')(id)', {
          id,
          window: {
            ag: {
              send: (action: any) => {
                assert.equal(action.type, 'model')
                actions.push(action.id)
                return { model: action.id }
              }
            }
          }
        })
    }
  })
  assert.deepEqual(actions, ['custom-max'])
  const { calls } = sample('models', false).report
  const visible = [
    'claude-contract',
    'claude-haiku-5-5',
    'gpt-6.1-sol',
    'gpt-6.3-astra',
    'deepseek-contract',
    'kimi-k3.1-pro-highspeed',
    'custom-max'
  ]
  const legacy = 'gpt-6.1-sol-xhigh'
  const headings = ['Anthropic', 'OpenAI', 'DeepSeek', 'Moonshot', ''].map(family => ({
    family,
    focus: -1,
    named: true,
    logo: Boolean(family),
    label: family || 'Other models'
  }))
  const section = (vendors = headings.map(h => h.label)) => ({
    id: 'ag-1',
    name: 'Symphony · Studio',
    count: 1,
    occurrences: 1,
    first: true,
    focus: -1,
    vendors
  })
  const hierarchy = {
    menu: section(),
    search: section(['OpenAI']),
    slash: section(),
    slashSearch: section(['OpenAI'])
  }
  const copy = '70% of output summary charges'
  const excluded = [
    'claude-haiku-4-5-20251001',
    'claude-mythos-5-2',
    'gpt-reserve',
    'codex-auto-review',
    'gpt-6-max',
    'gpt-6-xhigh',
    'gpt-6-astra-ultra',
    legacy
  ]
  const result = {
    source: [...visible, ...excluded],
    visible,
    slash: visible,
    excluded,
    headings,
    hierarchy,
    emptyAndDeniedCleared: true,
    obsoleteEffortBlocked: true,
    reopened: true,
    transientKept: true,
    blockedUntilChoice: true,
    draftPreserved: true,
    original: { limit: '89,600 tokens', copy },
    proposed: { limit: '22,400 tokens', copy },
    selected: 'custom-max',
    replacements: visible.slice(0, -1)
  }
  for (const customer of [true, false]) {
    const explicit = calls.map((c, i) => (customer || i === 2 ? c : { ...c, model: legacy }))
    const verify = (customer: boolean, change = {}) =>
      row('models').verify({ ...result, ...change, explicit }, explicit, { customer })
    verify(customer)
    assert.throws(() => verify(!customer))
    for (const [key, observed] of Object.entries(hierarchy)) {
      for (const invalid of [
        undefined,
        { ...observed, count: 0 },
        { ...observed, count: 2 },
        { ...observed, occurrences: 2 },
        { ...observed, first: false },
        { ...observed, focus: 0 },
        { ...observed, id: 'ag-2' },
        { ...observed, name: 'Before refresh' },
        { ...observed, vendors: ['Anthropic'] }
      ])
        assert.throws(() => verify(customer, { hierarchy: { ...hierarchy, [key]: invalid } }))
    }
    for (const invalid of [{ label: 'Anthropic · Symphony · Studio' }, { named: false }, { logo: false }])
      assert.throws(() =>
        verify(customer, { headings: [{ ...headings[0], ...invalid }, ...headings.slice(1)] })
      )
    explicit[1] = { ...explicit[1], effort: 'xhigh' }
    assert.throws(() => verify(customer))
  }
})

// Small synthetic PNG with a real IHDR, IDAT and IEND. Never a native receipt.
function image(id = 'x') {
  const chunk = (name: string, data: Buffer) => {
    const out = Buffer.alloc(data.length + 12)
    out.writeUInt32BE(data.length)
    out.write(name, 4)
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(64)
  header.writeUInt32BE(64, 4)
  header.set([8, 2], 8)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('tEXt', Buffer.from('Comment\0' + id.repeat(1050))),
    chunk('IDAT', deflateSync(Buffer.alloc(64 * 193))),
    chunk('IEND', Buffer.alloc(0))
  ])
}
register('pairing rechecks each host and rejects one review receipt even with matching platform labels', async () => {
  using base = makeFolder()
  const { readSide, crossScreens } = await load('scripts/qa-cross-screens.mjs')
  const checks = [row('branding')]
  const sides: Record<string, any> = {}
  const customerBuilds: Record<string, any> = {}
  for (const key of ['win', 'mac']) {
    const dir = join(base.path, key)
    mkdirSync(dir)
    const { report, run, build } = sample('branding', key === 'mac')
    customerBuilds[key] = build
    const source = { tree: 'a'.repeat(40), runs: [run], since: Date.now() - 4000 }
    for (const file of names(checks[0])) {
      const bytes = file.endsWith('.png') ? image(key) : JSON.stringify({ ...report, result: brand(true) })
      writeFileSync(join(dir, file), bytes)
    }
    sides[key] = readSide(key, [dir], { checks, source })
  }
  const compare = () => crossScreens({ ...sides, checks, customerBuilds, version: '0.8.0' })
  assert.equal(compare().verdict, 'match')
  assert.equal(crossScreens({ ...sides, checks, version: '0.8.0' }).verdict, 'defect')
  const receipt = sides.mac.captures.get('branding').receipt
  const mixed = JSON.parse(receipt.bytes)
  delete mixed.customer
  mixed.result = brand(false)
  receipt.bytes = Buffer.from(JSON.stringify(mixed))
  assert.equal(compare().verdict, 'defect')
})

register('real write witnesses bind a synthetic branding receipt and each PNG to the correct launch', async () => {
  using scratch = makeFolder()
  using out = makeFolder()
  const begin = new Date(Date.now() - 1000).toISOString()
  const { report, run, build } = sample('branding', false)
  const guardSHA = sha(
    Buffer.concat(
      ['customer-hostnet.cjs', 'customer-hostnet-preload.mjs'].map(file =>
        readFileSync(join(import.meta.dirname, 'lab', file))
      )
    )
  )
  for (const [i, launch] of run.launches.entries()) {
    const chat = Number(i === 1)
    Object.assign(launch, {
      network: {
        screen: 'branding',
        attempt: i + 1,
        id: '12345678-1234-1234-1234-12345678901' + i,
        buildSHA,
        nodeSHA: build.artifacts.node,
        guardSHA,
        os: 'unverified',
        main: {
          files: 1,
          view: Number(!!i),
          fixture: [0, 11, 2][i],
          callback: chat,
          ready: Number(!!i),
          chat,
          dials: Number(!!i)
        },
        host: i ? { init: 1, web: 1, inventory: 1, git: 'unavailable', chat, dials: chat } : null
      }
    })
  }
  const allowed = names(row('branding'))
  const png = image()
  let phase = 2
  const files = await observeWrites(
    scratch.path,
    allowed,
    async () => {
      for (const file of allowed) {
        phase = file.includes('-previous.') ? 2 : 3
        if (file.includes('-history.')) run.launches[2].at = now()
        await writeFile(
          join(scratch.path, file),
          file.endsWith('.png') ? png : JSON.stringify({ ...report, result: brand(true) })
        )
      }
    },
    () => phase
  )
  const record = { ...run, files, begin, end: now() }
  const replay = () =>
    checkRun(row('branding'), record, {
      key: 'win',
      full: true,
      build,
      buildSHA,
      folder: scratch.path,
      pngs: new Map(),
      publish: out.path,
      after: 0
    })
  replay()
  const name = allowed[0]
  files[name].launch = 3
  assert.throws(replay, /Wrong launch/)
  assert.equal(launchFor('appearance', 'en-screen-appearance-login-light.png'), 1)
  assert.equal(launchFor('appearance', 'en-screen-appearance-dark.png'), 3)
  assert.equal(launchFor('appearance', 'en-screen-appearance-loading-dark.png'), 4)
})
