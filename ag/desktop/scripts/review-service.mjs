// Optional two-platform rehearsal. Only copy allowlisted evidence after binding
// both runs to the shipping archives and to the same reviewed server sources.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { oldBuilds } from './upgrade-baselines.mjs'

const pictures = [
  [
    '网页登录',
    '使用同一套授权网页和隔离 AG。配对码、账户和回调地址均已遮挡。目录数量只代表测试账户。',
    `
site-1240 AG 登录与三个分组
site-390 多组授权 · 手机宽度
site-openai-1240 仅授权 GPT · 英文
site-openai-390 英文授权 · 手机宽度
site-anthropic-1240 仅授权 Claude · 中文
site-anthropic-390 中文授权 · 手机宽度
account-claude 新会话默认分组
session-gpt 当前会话单独选择
restored-groups 自动恢复三个分组
only-openai 切换为仅 GPT
only-anthropic 切换为仅 Claude`
  ],
  [
    '隔离联测',
    '正式客户端连接隔离 AG。上游返回固定协议响应。读写、并行委派、用量计算和站内对账均实际执行，不产生客户费用。',
    `
gateway-read 单组读取 CSV
gateway-write 换组后写出 Markdown
gateway-followup 双路追问 · 没有新附件
gateway-delegation 同组授权两个模型
gateway-bounds 每步请求预算与整图权限
gateway-parallel 两名子智能体同时执行
gateway-completed 父任务收齐结果
gateway-trace 执行图与子智能体用量
gateway-preview 打开生成的文件
gateway-ledger 同步分组用量与账户余额`
  ],
  [
    '会话往返',
    '在独立环境中用随包 Harness 生成对话，再从本机记录导入。只保留可见文字。转交选中的回答，切回关联子任务或从分叉继续。使用隔离 AG 与本机协议响应。',
    `
history-from-harness 导入前核对文字
history-as-copy 独立副本 · 每次询问
history-as-follow-up 副本保留原对话
history-tree-send 将回答转交原会话
history-tree-reply 从目标会话回信
history-tree-participants 将节点与子任务固定到左栏
history-tree-continued-step 从起草节点追问
history-tree-continued-west 从西侧子任务追问
history-tree-continued-east 从东侧子任务追问
history-tree-same-question 相同追问下仍保留节点名称
history-tree-fork 从子任务分叉
history-tree-detached 独立追问 · 未唤醒上级`
  ],
  [
    '升级与恢复',
    '先用旧版读取同一份示例文件。关闭客户端，用新版重新打开这份测试资料，核对默认分组、原对话和授权。Mac 通过隐藏测试壳加载原应用资源。',
    `
upgrade-061-gateway-read 0.6.1 · 读入文件
upgrade-061-updated 从 0.6.1 恢复默认分组
upgrade-061-updated-chat 继续 0.6.1 的原对话
upgrade-070-gateway-read 0.7.0 · 读入文件
upgrade-070-updated 从 0.7.0 恢复默认分组
upgrade-070-updated-chat 继续 0.7.0 的原对话
upgrade-071-gateway-read 0.7.1 · 读入文件
upgrade-071-updated 从 0.7.1 恢复默认分组
upgrade-071-updated-chat 继续 0.7.1 的原对话`
  ],
  [
    'English · Sign-in to delivery',
    'Isolated AG and replayed model responses. Group names come from AG and stay in their original language. This run incurred no customer charges.',
    `
english-site-1240 Sign in · Three groups
english-site-390 Group selection · Mobile
english-account-claude Claude as the default
english-session-gpt Choose GPT for this chat
english-conversation-gpt Default and chat selection
english-gateway-read Read the sample CSV
english-gateway-write Save the Markdown result
english-gateway-followup Follow up without an attachment
english-gateway-delegation Grant access to both models
english-gateway-bounds One permission for this run
english-gateway-parallel Two subagents running
english-gateway-completed Check both results
english-gateway-trace Open a step or subagent chat
english-gateway-preview Preview the result
english-gateway-ledger Shared balance and group usage`
  ]
]
const ids = pictures.flatMap(g =>
  g[2]
    .trim()
    .split('\n')
    .map(x => x.split(' ')[0])
)
assert.equal(new Set(ids).size, ids.length)
const digest = body => createHash('sha256').update(body).digest('hex')
const blocked =
  /(?:\bBearer\s+|[?&](?:code|state)=|"(?:password|secret|refresh_?token|access_?token|api_?key|client_?secret)"\s*:|[/\\]Users[/\\]|\/private\/tmp\/)/i
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8)
function verifyIdentity(group, expired) {
  assert.deepEqual(group.keyCounts, [1, 2, 3, 3, 0])
  assert.deepEqual(group.groups.session, ['openai', 'composite'])
  assert.equal(group.groups.default, 'anthropic')
  assert.ok(group.groups.independent && group.groups.oneBalance && group.groups.onlyLocalDeviceSettings)
  assert.ok(group.models.anthropic > 0 && group.models.openai > 0 && group.models.union)
  assert.equal(group.models.anthropic + group.models.openai, group.models.composite)
  assert.equal(group.accessSeconds, 600)
  assert.equal(group.elapsedSeconds >= group.accessSeconds, expired)
  assert.deepEqual(group.restore, {
    refreshes: Number(expired),
    pairings: 0,
    newRecords: 0,
    existingRecordsPreserved: true
  })
  assert.deepEqual(group.logout.previousAccess, [401, 401, 401])
  assert.ok(group.logout.revoked === 1 && group.logout.noAutoPairing && group.logout.loginVisible)
}
function verifyLedger(gateway) {
  const { protocol: q } = gateway
  assert.ok(q.scripted && q.external === 0 && q.customerCharges === 0 && q.opened && q.chatOnly === 2)
  assert.equal(q.read, 'counts.csv')
  assert.equal(q.written, 'result.md')
  const d = q.diagram
  assert.ok(d.ok && d.matches && d.sameGroup && d.overlap && d.delivered)
  assert.equal(d.scope, 'workspace')
  assert.equal(d.cap, 16)
  assert.equal(d.scopeConfirmations, 1)
  assert.equal(d.delegates, 2)
  assert.equal(d.completed, 2)
  assert.deepEqual(d.writes, ['west.txt', 'east.txt'])
  assert.deepEqual(d.steps, [1, 6 + d.parentUpdates])
  assert.deepEqual([...d.models].sort(), ['claude-ag-fixture', 'gpt-ag-fixture'])
  const receipts = Object.values(q.receipt)
  assert.equal(receipts.length, 3)
  const { rows, before, remaining, charged, exact } = q.ledger
  assert.ok(exact && charged > 0 && before > remaining && rows === q.requests.length)
  q.requests.forEach((r, i) => {
    assert.equal(r.index, i + 1)
    assert.ok(r.input === 102 + i && r.output === 12 + i)
  })
  assert.equal(
    receipts.reduce((s, p) => s + p.requests, 0),
    rows
  )
  const tokens = q.requests.reduce((s, r) => s + r.input + r.output, 0)
  assert.equal(
    receipts.reduce((s, p) => s + p.tokens, 0),
    tokens
  )
  near(charged, q.requests.reduce((s, r) => s + r.input + 2 * r.output, 0) / 1e6)
  near(
    charged,
    receipts.reduce((s, p) => s + p.price, 0)
  )
  near(before - charged, remaining)
  assert.equal(q.receipt.composite.diagramSteps.length, d.steps[0] + d.steps[1])
  assert.deepEqual(q.receipt.composite.models, [...d.models].sort())
  assert.deepEqual(q.receipt.openai.steps, ['read', 'ReadOkay43'])
  assert.deepEqual(q.receipt.anthropic.steps, ['write', 'FileOkay43'])
  assert.deepEqual(q.receipt.composite.steps, ['SummaryOkay43', 'SummaryOkay43'])
  assert.deepEqual(gateway.keyCounts, [1, 2, 3, 0])
  assert.deepEqual(gateway.logout, { revoked: 1, refused: [401, 401, 401] })
  return {
    rows,
    tokens,
    charged,
    taskCalls: d.steps[0] + d.steps[1],
    parentUpdates: d.parentUpdates,
    delegates: 2,
    scopeConfirmations: 1,
    files: 3
  }
}

// A second run starts from an actual DSH conversation on disk. It has its
// own ledger. Never add its requests to the figures of the diagram above.
function verifyHistory(run, writers, version, platform) {
  verifyLedger(run)
  const h = run.history,
    flow = h.collaboration,
    check = h.continuation
  assert.equal(h.writer, 'bundled DSH')
  assert.equal(h.requestsDuringImport, 0)
  assert.ok(
    h.firstFourPairs && h.sourceUnchanged && h.duplicationPrevented && !h.toolsReplayed && h.reset === 'ask'
  )
  assert.ok(check.reconciled && check.originalFilesUnchanged && flow.confirmedOnce)
  assert.deepEqual([flow.transferred, flow.pinned, flow.parentWakes, flow.forkWakes], [2, 3, 3, 0])
  assert.deepEqual([...flow.continued].sort(), ['east', 'step', 'west'])
  assert.equal(new Set(flow.stableLabels).size, 3)
  assert.deepEqual(
    check.added.filter(x => x.tools).map(x => x.step),
    ['ResumedFromHarness43']
  )
  const actions = flow.extra.filter(x => x.tools).map(x => x.step)
  assert.deepEqual(actions.slice(0, 2), ['ReviewedQuote43', 'ReplyReturned43'])
  for (const side of flow.continued) assert.ok(actions.includes('Continued-' + side + '-43'))
  assert.equal(actions.filter(s => s === 'NetworkDelivered43').length, 3)
  assert.equal(actions.at(-1), 'DetachedFollow43')
  const calls = [...run.protocol.requests, ...check.added, ...flow.extra]
  assert.equal(calls.length, check.ledgerRows)
  calls.forEach((c, i) => assert.ok(c.index === i + 1 && c.input === 102 + i && c.output === 12 + i))
  assert.ok(
    writers.platform === platform &&
      writers.version === version &&
      writers.synthetic &&
      writers.modelRequests === 0
  )
  assert.deepEqual(
    writers.stores.map(x => x.source),
    ['t3', 'dsh-db']
  )
  for (const w of writers.stores)
    assert.ok(w.wal && w.staleBlocked && w.unchanged && w.snapshot === 2 && w.afterCommit === 3)
  return {
    messages: h.visible,
    imports: h.requestsDuringImport,
    transfers: flow.transferred,
    pins: flow.pinned,
    linkedWakes: flow.parentWakes,
    detachedWakes: flow.forkWakes,
    rows: calls.length,
    tokens: calls.reduce((t, c) => t + c.input + c.output, 0)
  }
}

function verifyUpgrade(run, from) {
  const baseline = oldBuilds[from]
  assert.deepEqual(run.upgrade, {
    from,
    previous: baseline.asar,
    verifiedSharedFiles: baseline.files,
    pairings: 0,
    newRecords: 0,
    refreshes: 0,
    links: 3,
    retainedGroup: true,
    priorMessage: true,
    extraModelCalls: 0
  })
  const { rows } = verifyLedger(run)
  const { links, pairings, extraModelCalls } = run.upgrade
  return { from, links, pairings, extraModelCalls, rows }
}

export function siteReview(root, version, build, checks) {
  const dir = resolve(root, '../AG-Desktop-site-check/group-language/desktop-' + version.replaceAll('.', ''))
  const dest = new Map(),
    runs = []
  const packagePaths = (mac, name) => 'evidence/' + (mac ? 'mac/' : '') + 'service-' + name
  const read = (mac, name) => {
    const relative = packagePaths(mac, name)
    const path = name.replace(/^history-/, 'history-written/').replace(/^(english|upgrade-\d{3})-/, '$1/')
    const source = join(dir, mac ? 'mac' : '', path)
    assert.equal(realpathSync(source), source)
    const body = readFileSync(source)
    assert.ok(body.length < 4e6)
    dest.set(relative, body)
    if (name.endsWith('.png')) {
      assert.equal(body.readUInt32BE(0), 0x89504e47)
      return
    }
    assert.ok(!blocked.test(body.toString('utf8')))
    return JSON.parse(body)
  }
  for (const mac of [false, true]) {
    const src = read(mac, 'source-check.json')
    assert.ok(
      src.sourceDigestsMatched &&
        src.rawAssetsMatched &&
        src.sourceBackendCount > 4000 &&
        src.frontEndCount >= 300
    )
    const group = read(mac, 'groups.json'),
      expired = read(mac, 'groups-expired.json'),
      gateway = read(mac, 'gateway.json'),
      native = read(mac, 'history-gateway.json'),
      writers = read(mac, 'history-open-history.json'),
      english = read(mac, 'english-gateway.json')
    const platform = mac ? 'darwin' : 'win32'
    const upgrades = Object.keys(oldBuilds).map(from => [
      from,
      read(mac, 'upgrade-' + from.replaceAll('.', '') + '-gateway.json')
    ])
    assert.equal(english.consent.locale, 'en-US')
    assert.equal(gateway.consent.locale, 'zh-CN')
    assert.deepEqual(english.models, gateway.models)
    for (const r of [group, expired, gateway, native, english, ...upgrades.map(([, run]) => run)]) {
      assert.equal(r.siteCommit, src.commit)
      assert.equal(r.platform, platform)
      assert.equal(r.appArchive, build.asar)
      assert.equal(r.client, build.adapter['ag-ui/client.js'])
      assert.equal(r.assetInventory, src.frontendAssetsDigest)
      assert.equal(r.version, version)
      assert.equal(r.environment, 'isolated')
      assert.equal(r.server, mac ? src.serverDarwinDigest : src.serverWindowsDigest)
      assert.equal(r.modelRequests, 0)
      for (const n of ['host.mjs', 'ag-ui/orchestra.mjs', 'presets.mjs'])
        assert.equal(r.adapterHashes[n], build.adapter[n])
      assert.deepEqual(r.adapterHashes, group.adapterHashes)
      assert.ok(
        r.consent.pairingMatched &&
          r.consent.groupTerminology &&
          r.consent.callbacks === 1 &&
          r.consent.attempts === 1
      )
    }
    verifyIdentity(group, false)
    verifyIdentity(expired, true)
    assert.deepEqual(expired.models, group.models)
    assert.deepEqual(
      group.narrower.map(n => n.provider),
      ['openai', 'anthropic']
    )
    for (const item of group.narrower) {
      assert.ok(item.groups === 1 && item.consent.pairingMatched && item.consent.groupTerminology)
      assert.equal(item.models, group.models[item.provider])
      assert.deepEqual(item.revoked, [401])
    }
    for (const id of ids) read(mac, id + '.png')
    runs.push({
      platform,
      site: src.commit,
      web: src.frontendAssetsDigest,
      models: group.models,
      closed: expired.elapsedSeconds,
      refreshed: expired.restore.refreshes,
      pairedAgain: expired.restore.pairings,
      refused: expired.logout.previousAccess,
      protocol: verifyLedger(gateway),
      english: verifyLedger(english),
      conversation: verifyHistory(native, writers, version, platform),
      upgrades: upgrades.map(([from, run]) => verifyUpgrade(run, from))
    })
  }
  for (const k of ['site', 'web', 'models']) assert.deepEqual(runs[0][k], runs[1][k])
  for (const [file, body] of dest) {
    const to = join(root, file)
    assert.equal(realpathSync(dirname(to)), dirname(to))
    if (existsSync(to)) assert.equal(realpathSync(to), to)
    writeFileSync(to, body)
    assert.equal(digest(readFileSync(to)), digest(body))
    checks.set(file, digest(body))
  }
  return {
    pictures,
    ids,
    packagePaths,
    result: { isolated: true, paidRequests: 0, paired: ids.length, runs }
  }
}
