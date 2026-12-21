import assert from 'node:assert/strict'
import { join } from 'node:path'
import { root } from './runtime.mjs'
import { hash } from './sources.mjs'
export async function verifyNetworks({ receipt, packaged, renderer, small, large }) {
  const command = receipt('command'),
    canvas = receipt('renderer-commands'),
    pressure = receipt('pressure')
  assert.equal(command.environment, 'packaged-isolated')
  for (const key of ['app', 'server', 'fixtures']) assert.equal(command[key], packaged[key])
  assert.equal(command.consents, 1)
  assert.deepEqual(command.inspection, { steps: 3, readOnly: true, sameLayout: true, extraRequests: 0 })
  assert.deepEqual(command.preflight, { wallets: 3, keys: [1, 2, 2, 3], requests: 0 })
  assert.deepEqual(command.task.models, [small, large, large])
  assert.deepEqual(command.task.wallets, ['anthropic', 'openai', 'composite'])
  assert.ok(
    command.task.usedBothBooks &&
      command.task.links === 2 &&
      command.task.steps === 3 &&
      command.task.files === 0
  )
  assert.ok(
    command.task.answer.trim() && command.storedEncrypted && command.templateRecoveredWithoutConversation
  )
  assert.equal(command.reopen.processes, 2)
  for (const key of ['noPairing', 'sameDeviceRecords', 'globalOnlyOnNew', 'sessionPin', 'graphRestored'])
    assert.equal(command.reopen[key], true)
  assert.equal(command.reopen.autoRun, false)
  assert.deepEqual(command.revocation, { keysBefore: 3, keysAfter: 0, offlinePending: false })
  assert.deepEqual(command.stress, {
    nodes: 512,
    links: 4096,
    rows: 3,
    templateRecovered: true,
    confirmed: false,
    extraRequests: 0
  })
  assert.deepEqual(
    command.ledgers.map(r => r.platform),
    command.task.wallets
  )
  assert.deepEqual(
    command.ledgers.map(r => r.model),
    command.task.models
  )
  assert.ok(command.ledgers.every(r => r.siteMatched && r.requests === 1 && r.cost > 0 && r.tokens > 0))
  assert.ok(Math.abs(command.totalCost - command.ledgers.reduce((sum, r) => sum + r.cost, 0)) < 1e-8)
  assert.equal(canvas.environment, 'renderer-fixture')
  assert.equal(canvas.html, renderer.html)
  assert.equal(canvas.external + canvas.models, 0)
  assert.ok(
    canvas.viewports.length >= 6 &&
      canvas.viewports.every(r => r.height > 96 && r.overflow <= 1 && r.inspector <= 1)
  )
  for (const key of [
    'clippedAnswerScopeMove',
    'library',
    'multipleOutputs',
    'legacyInstructionsImported',
    'notesEdited',
    'pan',
    'drag',
    'undo',
    'redo',
    'connectByPointer',
    'connectByClick',
    'linkCycleRefused',
    'layoutRestored',
    'applyWithoutSend'
  ])
    assert.equal(canvas[key], true)
  assert.equal(pressure.environment, 'built-renderer-and-main-dispatcher/simulated-responses')
  assert.equal(pressure.html, renderer.html)
  assert.equal(pressure.external + pressure.modelRequests, 0)
  assert.equal(pressure.overviewPixels > 30000, true)
  assert.ok(pressure.focusCards > 0 && pressure.focusCards < 100)
  const shapes = ['chain', 'funnel', 'dense', 'weave', 'single', 'islands']
  assert.deepEqual(
    pressure.dispatch.map(r => r.kind),
    shapes
  )
  for (const r of pressure.dispatch) {
    assert.equal(r.nodes, 512)
    assert.equal(r.calls, 512)
    assert.equal(r.links, r.inputsCompared)
    assert.equal(r.inFlight, 0)
    assert.equal(r.peak, ['chain', 'single'].includes(r.kind) ? 1 : 2)
    assert.equal(r.historyRecipients, r.outputs === 1 ? 1 : 0)
    if (['dense', 'weave', 'single'].includes(r.kind)) assert.equal(r.links, 4096)
  }
  assert.deepEqual(pressure.interruptions.map(r => r.failure).sort(), [
    'cancel',
    'disconnect',
    'join',
    'node',
    'overflow',
    'persistence',
    'preflight',
    'revoke'
  ])
  assert.equal(pressure.interruptions.find(r => r.failure === 'preflight').calls, 0)
  assert.ok(pressure.interruptions.every(r => r.calls < 512 && r.inFlight === 0))
  assert.ok(pressure.interruptions.find(r => r.failure === 'join').calls <= 5)
  assert.ok(
    pressure.viewports.length >= 9 &&
      pressure.viewports.every(v => v.actionVisible && v.overflow <= 1 && v.footerOverflow <= 1)
  )
  assert.deepEqual(pressure.frames.map(r => r.kind).sort(), shapes.slice().sort())
  assert.ok(pressure.frames.every(r => r.samples >= 90 && r.p95Ms > 0 && r.p95Ms < 100))
  assert.equal(pressure.memory.before.elements, pressure.memory.after.elements)
  assert.ok(pressure.memory.growthMB < 20)
  for (const key of [
    'groupDrag',
    'scopeAssignment',
    'marquee',
    'shiftMarquee',
    'search',
    'copyInternalOnly',
    'multiDeleteUndo',
    'focusAndOverview',
    'lineModes',
    'cancelWithoutDispatch',
    'isolatedLinks',
    'roundTripAtLimit',
    'checkedEightWalletBudget',
    'cancelGesture',
    'liveNetwork',
    'followProgress',
    'largeJoinWarning'
  ])
    assert.equal(pressure.interactions[key], true)
  assert.equal(pressure.interactions.undoRedoAtLimit, 40)
  assert.equal(pressure.interactions.maxConfirmedInRecorder, 10)
  assert.equal(pressure.interactions.documentMaximum, 11)
  const mixed = receipt('topology-mixed')
  assert.equal(mixed.environment, 'mixed-dags/simulated-responses')
  assert.equal(mixed.modelRequests, 0)
  assert.equal(mixed.seed, 0x20261212)
  assert.equal(mixed.fingerprint, '8d4bac13ac41891a771fb0432bac97cad9b04341be8a90f468481720fa17563a')
  assert.equal(mixed.plots.length, 128)
  assert.equal(new Set(mixed.plots.map(r => r[0])).size, 128)
  assert.equal(mixed.blockedCycles, 128)
  assert.equal(mixed.nodeCount, 512 * 128)
  assert.equal(mixed.planned, mixed.nodeCount)
  assert.equal(mixed.comparisons, 4096 * 128)
  assert.equal(mixed.historyUses, 64)
  for (const key of ['spine', 'merge', 'split', 'mesh'])
    assert.equal(mixed.plots.filter(r => r[1] === key).length, 32)
  for (const k of [1, 2, 3, 5, 8, 16, 32, 64]) assert.equal(mixed.plots.filter(r => r[3] === k).length, 16)
  for (const [, kind, depth, wallets, peak, outputs] of mixed.plots) {
    assert.ok(peak >= 1 && peak <= Math.min(2, wallets))
    assert.ok(depth >= 1 && depth <= 512)
    assert.equal(outputs === 1, kind === 'spine' || kind === 'merge')
  }
  for (const file of [
    'src/commands.ts',
    'src/main/commands.ts',
    'src/ui/execution.ts',
    'tests/lab/network-soak.mjs'
  ])
    assert.equal(mixed.sources[file], await hash(join(root, file)))
  for (const packagedEntry of [false, true]) {
    const proof = receipt(packagedEntry ? 'sdk-packaged' : 'sdk-local')
    assert.equal(proof.environment, 'official-sdk-local-sse-fixture')
    assert.equal(proof.packaged, packagedEntry)
    assert.equal(proof.worker, await hash(join(root, 'runtime/worker.mjs')))
    assert.equal(proof.requests, 64)
    assert.equal(proof.memoryVerified, 64)
    assert.deepEqual(proof.routes, Array(8).fill(8))
    assert.equal(proof.comparedEdges, 266)
    assert.equal(proof.historyRecipients, 1)
    assert.equal(proof.peak, 2)
    assert.equal(proof.catalogChecks, 72)
    assert.equal(proof.external + proof.remainingScratch + proof.drafts, 0)
  }
  return {
    commandTokens: command.ledgers.reduce((n, r) => n + r.tokens, 0).toLocaleString('en-US'),
    commandCost: Number(command.totalCost.toFixed(9)),
    mixedCount: mixed.plots.length,
    mixedNodes: mixed.nodeCount.toLocaleString('en-US'),
    mixedEdges: mixed.comparisons.toLocaleString('en-US'),
    sceneCount: pressure.dispatch.length,
    stageTotal: pressure.dispatch.reduce((n, r) => n + r.calls, 0).toLocaleString('en-US'),
    inspected: pressure.dispatch.reduce((n, r) => n + r.inputsCompared, 0).toLocaleString('en-US'),
    peakFrame: Math.max(...pressure.frames.map(r => r.p95Ms)),
    sampleFrames: pressure.frames.reduce((n, r) => n + r.samples, 0),
    openMedian: pressure.openToTwoFrames.medianMs,
    sdkSeconds: Math.round(receipt('sdk-packaged').wallMs / 100) / 10,
    frameRows: pressure.dispatch
      .map(r => {
        const name = {
          chain: '长链',
          funnel: '分散再汇总',
          dense: '密集分层',
          weave: '跨层交织',
          single: '单分组多分支',
          islands: '独立输出'
        }[r.kind]
        const frame = pressure.frames.find(f => f.kind === r.kind)
        return (
          '<tr><th scope="row">' +
          name +
          '</th><td>' +
          r.links.toLocaleString('en-US') +
          '</td><td>' +
          r.outputs +
          '</td><td>' +
          r.peak +
          '</td><td><span style="--p:' +
          Math.min(100, Math.round(frame.p95Ms * 2)) +
          '%">' +
          frame.p95Ms.toFixed(1) +
          '</span></td></tr>'
        )
      })
      .join('')
  }
}
