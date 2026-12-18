// Build a standalone DSH history from the actual running Harness, entirely
// inside the disposable gateway lab. Never read the workstation's home.
import assert from 'node:assert/strict'
import { DatabaseSync, backup } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { constants } from 'node:fs'
import { readFile, mkdir, readdir, copyFile, realpath, lstat } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { zstdDecompressSync } from 'node:zlib'
import { followTree } from './history-tree.mjs'
import { sendTurn } from './gateway-task.mjs'
import { hash } from '../../scripts/sources.mjs'
import { until } from './desktop-fixture.mjs'

async function physical(p, dir) {
  const info = await lstat(p)
  assert.ok(!info.isSymbolicLink() && (dir ? info.isDirectory() : info.isFile() && info.nlink === 1))
  assert.equal(await realpath(p), p)
  return p
}

function classify(data) {
  const events = data
    .trim()
    .split(/\r?\n/)
    .map(line => JSON.parse(line))
  const prompts = events.filter(e => e.type === 'user/message').map(e => e.data?.message ?? e.data)
  const human = prompts.filter(
    m => m?.role === 'user' && (!m.source?.kind || m.source.kind === 'user')
  ).length
  const body = JSON.stringify(prompts)
  const topic = body.includes('ReadBlock')
    ? 'main'
    : body.includes('NetworkChildAG-')
      ? 'delegated'
      : body.includes('NetworkRoundAG')
        ? 'step'
        : 'other'
  return {
    topic,
    prompts: prompts.length,
    human,
    assistant: events.filter(e => e.type === 'assistant/message').length
  }
}

async function standalone(temp, home) {
  assert.equal(dirname(temp), await realpath(tmpdir()))
  assert.match(basename(temp), /^AG-Review-[A-Za-z0-9]+$/)
  assert.equal(home, join(await physical(temp, true), 'desktop'))
  await physical(home, true)
  const users = await physical(join(home, 'profile', 'harness'), true)
  const identities = (await readdir(users)).filter(name => /^[0-9a-f]{64}$/.test(name))
  assert.equal(identities.length, 1)
  const from = await physical(join(users, identities[0], 'sessions'), true)
  const mirror = join(home, '.dsh')
  await mkdir(mirror)
  await physical(mirror, true)
  const target = join(mirror, 'sessions')
  await mkdir(target)
  await physical(target, true)
  const checks = []
  let kind = 'dsh'
  const segments = join(from, '.segments')
  if (
    (await readdir(from)).includes('.segments') &&
    (await readdir(await physical(segments, true))).includes('sessions.sqlite')
  ) {
    kind = 'dsh-db'
    await mkdir(join(target, '.segments'))
    const db = new DatabaseSync(await physical(join(segments, 'sessions.sqlite'), false), {
      readOnly: true,
      allowExtension: false
    })
    try {
      const dest = join(target, '.segments', 'sessions.sqlite')
      await backup(db, dest)
      checks.push([dest, await hash(dest)])
    } finally {
      db.close()
    }
  } else {
    async function take(source, out, depth = 0) {
      assert.ok(depth <= 5)
      for (const f of await readdir(source, { withFileTypes: true })) {
        if (f.name.startsWith('.')) continue
        const src = join(source, f.name),
          dst = join(out, f.name)
        if (f.isDirectory()) {
          await physical(src, true)
          await mkdir(dst)
          await take(src, dst, depth + 1)
        } else if (f.isFile() && /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(f.name)) {
          await copyFile(await physical(src, false), dst, constants.COPYFILE_EXCL)
          checks.push([dst, await hash(dst)])
        }
      }
    }
    await take(from, target)
  }
  assert.ok(checks.length > 0 && checks.length < 60)
  return { kind, checks }
}

export async function written(ctx, f, step, token) {
  const { product, snap } = f
  const before = ctx.peers.requests.length
  assert.ok([15, 16].includes(before))
  step('standalone snapshot from native DSH')
  const home = join(ctx.temp, 'desktop')
  assert.equal(f.folder, join(home, 'Studio'))
  assert.equal(await f.app.evaluate(({ app }) => app.getPath('home')), home)
  const { kind, checks } = await standalone(ctx.temp, home)
  const sample = []
  if (kind === 'dsh')
    for (const [p] of checks) {
      const raw = await readFile(p)
      sample.push(
        classify(
          (p.endsWith('.zstd')
            ? zstdDecompressSync(raw, { maxOutputLength: 8 * 1024 * 1024 })
            : raw
          ).toString('utf8')
        )
      )
    }
  if (kind === 'dsh') {
    assert.deepEqual(sample.map(x => x.topic).sort(), ['delegated', 'delegated', 'main', 'step'])
    assert.deepEqual(sample.map(x => x.human).sort(), [0, 0, 0, 5])
  }
  const check = fn => until('native import', () => product(fn), 9000)
  step('recognize original DSH ' + kind)
  const available = await product(async () => (await window.__AG_PRODUCT__.localSources()).result.available)
  assert.ok(available.includes(kind) && available.every(v => v === 'dsh' || v === 'dsh-db'))
  const summary = await product(async kind => {
    const api = window.__AG_PRODUCT__
    const list = (await api.localSessions(kind)).result
    if (!list) return
    const info = { rows: list.items.length, conversations: [], empty: 0, missing: 0 }
    for (const [i, row] of list.items.entries()) {
      const part = await api.localPreview(row.key)
      if (part.error) {
        info.empty++
        continue
      }
      const seen = part.result.items
      if (seen[0].text.includes('ReadBlock'))
        info.conversations.push({
          index: i,
          roles: seen.map(m => m.role),
          visible: seen.map(m => m.text).join('\n'),
          noIdentifier: !('file' in row || 'ref' in row),
          partial: !!part.result.partial
        })
      else info.missing++
    }
    return info
  }, kind)
  assert.ok(summary)
  console.log(
    'DSH import candidates',
    summary.rows,
    summary.conversations.length,
    summary.empty,
    summary.missing
  )
  assert.equal(summary.conversations.length, 1)
  if (kind === 'dsh') {
    assert.equal(summary.empty, 3)
    assert.equal(summary.missing, 0)
  }
  const main = summary.conversations[0]
  assert.ok(!main.partial && main.noIdentifier)
  assert.deepEqual(main.roles.slice(0, 8), [
    'user',
    'assistant',
    'user',
    'assistant',
    'user',
    'assistant',
    'user',
    'assistant'
  ])
  assert.match(
    main.visible,
    /ReadBlock.*?ReadOkay43.*?WriteBlock.*?FileOkay43.*?SummaryBlock.*?SummaryOkay43.*?SummaryBlock.*?SummaryOkay43/s
  )
  assert.doesNotMatch(
    main.visible,
    /orchid,17|iris,26|toolCallId|tool_result|api_key=|dsh-desktop-session|Bearer /i
  )
  step('review actual DSH messages in the local import screen')
  await product(() => document.querySelector('.ag-shelf>button').click())
  await check(() => !!document.querySelector('.ag-local-open'))
  await product(() => document.querySelector('.ag-local-open').click())
  await until('select DSH', () =>
    product(kind => !!document.querySelector('[data-source="' + kind + '"]:enabled'), kind)
  )
  await product(kind => document.querySelector('[data-source="' + kind + '"]').click(), kind)
  await check(() => !!document.querySelector('.ag-local-entry:enabled'))
  await product(i => document.querySelectorAll('.ag-local-entry')[i].click(), main.index)
  await check(() => document.querySelector('.ag-local-preview')?.innerText.includes('ReadOkay43'))
  const view = await product(() => document.querySelector('.ag-local-preview').innerText)
  assert.match(view, /FileOkay43/)
  assert.equal(view.split('SummaryOkay43').length, 3)
  await wait(340)
  await snap('from-harness', true)
  step('open a new copy without replay')
  await product(() => document.querySelector('.ag-local .ag-apply').click())
  await check(
    () =>
      !document.querySelector('.ag-library') &&
      document.body.innerText.includes('SummaryOkay43') &&
      document.body.innerText.includes('每次询问')
  )
  await wait(400)
  await snap('as-copy', true)
  for (const [path, digest] of checks) assert.equal(await hash(path), digest)
  assert.equal(ctx.peers.requests.length, before)
  const duplicate = await product(
    async ({ kind, index }) => {
      const api = window.__AG_PRODUCT__
      const row = (await api.localSessions(kind)).result.items[index]
      const { ticket } = (await api.localPreview(row.key)).result
      const { result } = await api.localImport(ticket)
      return { prior: result?.prior, reused: !!(await api.localImport(ticket)).result }
    },
    { kind, index: main.index }
  )
  assert.deepEqual(duplicate, { prior: true, reused: false })
  assert.equal(ctx.peers.requests.length, before)
  // Explicitly send once from the new session. Stored messages must carry
  // user-visible context without replaying the old file reads or approvals.
  step('explicit follow-up from the native import')
  const baseline = await Promise.all(
    ['east.txt', 'west.txt', 'result.md', 'counts.csv'].map(name => hash(join(f.folder, name)))
  )
  await sendTurn(f, 'ResumeFromDSHAG · 根据刚才的对话回复总数即可。', 'ResumedFromHarness43')
  await snap('as-follow-up', true)
  const added = ctx.peers.requests.slice(before)
  assert.deepEqual(
    added.filter(x => x.tools > 0).map(x => x.step),
    ['ResumedFromHarness43']
  )
  assert.ok(
    added.length <= 2 &&
      added.every(x => !x.csv && (x.step === 'AG counts' || x.step === 'ResumedFromHarness43'))
  )
  const collaboration = await followTree(ctx, f, step)
  assert.deepEqual(ctx.peers.errors, [])
  const rows = await until('continuation receipts', async () => {
    const a = (await ctx.call('/usage?page_size=100', undefined, token)).items
    if (a.length === ctx.peers.requests.length) return a
  })
  assert.deepEqual(
    rows.map(x => [x.model, x.input_tokens, x.output_tokens].join('/')).sort(),
    ctx.peers.requests.map(x => [x.model, x.input, x.output].join('/')).sort()
  )
  assert.ok(
    Math.abs(
      rows.reduce((sum, x) => sum + x.actual_cost, 0) -
        ctx.peers.requests.reduce((sum, x) => sum + x.input + 2 * x.output, 0) / 1e6
    ) < 1e-8
  )
  assert.deepEqual(
    await Promise.all(
      ['east.txt', 'west.txt', 'result.md', 'counts.csv'].map(name => hash(join(f.folder, name)))
    ),
    baseline
  )
  for (const [path, digest] of checks) assert.equal(await hash(path), digest)
  return {
    sample,
    collaboration,
    continuation: { added, ledgerRows: rows.length, reconciled: true, originalFilesUnchanged: true },
    kind,
    writer: 'bundled DSH',
    files: checks.length,
    rows: summary.rows,
    visible: main.roles.length,
    firstFourPairs: true,
    toolsReplayed: false,
    sourceUnchanged: true,
    duplicationPrevented: true,
    reset: 'ask',
    requestsDuringImport: 0
  }
}
