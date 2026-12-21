// Shared product assertions. Platform-specific window chrome, local speech,
// host helpers and packaging are checked on the corresponding operating system.
import assert from 'node:assert/strict'
import { verifyScreens } from './qa-screens.mjs'
import { verifyToolChecks } from './qa-tools.mjs'

export const diagramShots =
  'menu compact batch expanded dark team team-saved team-group team-dark authorize authorized restored authorized-dark limits models ask child-approve child-raw child-deny restricted stopping stopped fork execution delegated audit-tools audit-model audit-decision resumed outside before-start parallel-children overlap concurrent-left concurrent-right concurrent-audit'
    .split(' ')
    .map(n => 'diagram-' + n)

export function checkDiagram(r, platform) {
  assert.equal(r.platform, platform)
  const names = [
    'inherit',
    'resume',
    'outside',
    'cancel',
    'locked',
    'ask',
    'read',
    'auto',
    'overflow',
    'follow',
    'explicit',
    'batchwrite',
    'dualwrite',
    'twins',
    'fork',
    'denychild',
    'isolated',
    'stop'
  ]
  assert.deepEqual(
    r.cases.map(c => c.task),
    names
  )
  const cases = Object.fromEntries(r.cases.map(c => [c.task, c]))
  assert.ok(
    r.menus.length >= 4 &&
      r.menus.every(m => m.count === 6 && m.available === 6 && m.fits && m.noScroll && m.uniform)
  )
  assert.ok(r.menus.some(m => m.width <= 780) && r.menus.some(m => m.width >= 1200))
  assert.equal(r.batch, 2)
  assert.deepEqual(r.keyboard, [2, 2, 1, 2])
  assert.deepEqual(r.limits, { before: ['1', '8'], fromCanvas: ['2', '8'], fromPlugin: ['2', '6'] })
  for (const c of r.cases) {
    assert.ok(c.done && c.policy.preset === 'workspace-write')
    assert.equal(c.dialogs, ['inherit', 'outside'].includes(c.task) ? 0 : 1, c.task)
    assert.equal(c.rows.length, 2)
    assert.ok(c.rows.every(row => row.steps <= (c.cap ?? 4)))
    assert.equal(
      c.requests.length,
      c.rows.reduce((n, row) => n + row.steps, 0)
    )
    if (['stop', 'cancel', 'overflow'].includes(c.task)) assert.ok(c.error)
    else {
      assert.ok(!c.error && c.summaryMatches && c.rows.every(row => row.state === 'done'))
      assert.deepEqual(
        c.trace,
        c.rows.map(row => [row.steps, row.delegates ?? null])
      )
    }
  }
  assert.equal(cases.cancel.requests.length, 0)
  assert.ok(
    cases.resume.requests.some(x => x.canMessage && x.rechecked && !x.nested) && cases.resume.returned
  )
  assert.equal(cases.resume.rows[1].delegates, 1)
  assert.equal(cases.resume.rows[1].audit?.resumed, 1)
  assert.equal(cases.resume.rows[1].audit?.completed, 2)
  assert.equal(cases.outside.rows[1].audit?.outsideStep, 1)
  assert.ok(!cases.outside.requests.some(x => x.nested) && cases.outside.requests.some(x => x.outOfStep))
  assert.equal(cases.inherit.rows[1].audit?.completed, 1)
  assert.equal(cases.locked.rows[0].audit?.restricted, 1)
  assert.equal(cases.isolated.rows[1].audit?.routeDenied, 1)
  assert.equal(cases.denychild.rows[1].audit?.declined, 1)
  assert.ok(cases.inherit.returned && cases.inherit.rows[1].delegates === 1)
  assert.deepEqual(cases.locked.locked, [true, false])
  assert.ok(
    cases.locked.requests.some(x => x.blocked && x.first) &&
      !cases.locked.requests.some(x => x.observed && x.first)
  )
  assert.ok(cases.locked.requests.some(x => x.observed && !x.first))
  assert.ok(cases.auto.requests.some(x => x.reviewed))
  assert.equal(cases.overflow.requests.length, 4)
  assert.equal(cases.follow.cap, 8)
  assert.equal(cases.follow.rows[0].steps, 7)
  assert.ok(r.modelGrant.undone && r.modelGrant.noScroll && r.modelGrant.visible && r.modelGrant.width <= 780)
  assert.deepEqual(r.modelGrant.routes, ['claude-contract', 'gpt-contract'])
  assert.deepEqual(cases.explicit.rows[1].delegateModels, ['gpt-contract'])
  assert.ok(
    cases.explicit.returned &&
      cases.explicit.requests.some(e => e.nested && e.model === 'gpt-contract' && e.observed)
  )
  for (const step of [cases.batchwrite, cases.dualwrite]) {
    assert.ok(step.returned && step.dialogs === 1 && step.rows[1].audit?.completed === 2)
    assert.deepEqual([...step.rows[1].delegateModels].sort(), ['claude-contract', 'gpt-contract'])
    assert.equal(step.requests.filter(e => e.nested).length, 4)
  }
  assert.equal(cases.batchwrite.access, 'workspace')
  assert.equal(cases.dualwrite.access, 'ask')
  assert.ok(cases.batchwrite.requests.some(e => e.overlap))
  assert.equal(cases.dualwrite.rows[1].audit?.declined, 1)
  assert.deepEqual(r.batchwrite.saved, ['left', 'right'])
  assert.deepEqual(r.dualwrite, { saved: ['left'], deniedAbsent: true })
  assert.deepEqual([...r.concurrentApprovals].sort(), [
    'delegate-left',
    'delegate-right',
    'write-left',
    'write-right'
  ])
  assert.deepEqual([...cases.twins.rows[1].delegateModels].sort(), ['claude-contract', 'gpt-contract'])
  assert.equal(cases.twins.rows[1].delegates, 2)
  assert.equal(cases.twins.rows[1].audit?.completed, 2)
  assert.ok(
    cases.twins.returned &&
      cases.twins.requests.some(e => e.overlap) &&
      cases.twins.requests.filter(e => e.nested).length === 2
  )
  assert.deepEqual(cases.fork.rows[1].delegateModels, ['gpt-contract'])
  assert.ok(
    cases.fork.returned &&
      cases.fork.requests.some(x => x.nested && x.observed) &&
      cases.fork.requests.some(x => x.returned && !x.nested)
  )
  assert.ok(cases.isolated.requests.some(x => x.outside) && !cases.isolated.rows[1].delegates)
  assert.deepEqual(r.nestedDecision, { reviewed: ['allowed-delegation', 'denied-write'], fileWritten: false })
  assert.deepEqual(r.cancelledChild, { observedBeforeStop: true, requestsAfterStop: 0, fileWritten: false })
  assert.equal(cases.stop.rows[1].state, 'stopped')
}

export function verifyConversations({ suite, check, mac }) {
  for (const lang of ['', 'en-']) {
    const { verified, graphSteps, result, restarted, layouts } = check(lang + 'threads')
    assert.deepEqual(
      layouts.map(l => l.name),
      ['permissions', 'team', 'model-grants']
    )
    for (const frame of layouts) {
      assert.ok(frame.width < 800 && frame.fits && frame.horizontal <= 1 && !frame.clipped.length)
      assert.ok(Math.abs(frame.panel[1] - layouts[0].panel[1]) <= 1)
      assert.ok(suite.files[lang + 'threads-' + frame.name + '.png'])
    }
    const menu = layouts[0]
    assert.ok(menu.rows.length === 6 && menu.rows.every(h => h >= 40) && menu.vertical <= 1)
    assert.ok(restarted.some(e => e.effort === 'xhigh' && e.hasGraph))
    assert.ok(restarted.some(e => e.task === 'Thread-nested' && e.effort === 'high' && e.hasChild))
    assert.ok(graphSteps.some(e => e.task === 'Thread-detached' && e.hasChild))
    assert.deepEqual(verified, {
      start: true,
      reply: true,
      continuation: true,
      draft: true,
      preserved: true,
      graphFollow: true,
      subagentFollow: true,
      codex: true,
      t3: true,
      localFork: true,
      adjusted: true,
      reopened: true,
      duplicate: { prior: true, noReplay: true, noPath: true }
    })
    assert.deepEqual(
      result.rows.map(s => [s.state, s.effort, s.context, s.tokens, s.linked]),
      [
        ['done', 'xhigh', 128000, 12840, true],
        ['done', 'max', 64000, 12840, true]
      ]
    )
    assert.equal(result.rows[0].agents[0].effort, 'low')
    assert.ok(!graphSteps.some(e => e.private))
    const sent = graphSteps.filter(e => !e.title)
    for (const [task, effort] of [
      ['first', 'high'],
      ['handoff', 'high'],
      ['reply', 'high'],
      ['follow', 'xhigh'],
      ['continue', 'low'],
      ['adjusted', 'high']
    ]) {
      const [item, ...again] = sent.filter(e => e.task === 'Thread-' + task)
      assert.ok(item && !again.length && item.effort === effort, task)
      if (task === 'follow') assert.ok(item.hasGraph)
      if (task === 'continue') assert.ok(item.hasChild)
    }
    for (const kind of ['import', 'again']) {
      assert.ok(sent.some(e => e.task === 'Thread-' + kind && e.imported))
    }
    for (const name of [
      'ready',
      'preserved',
      'stage-follow',
      'continued',
      'child-fork',
      'restored',
      'local-fork-resumed'
    ])
      assert.ok(suite.files[lang + 'threads-' + name + '.png'])
  }
  const report = check('compact')
  assert.equal(report.limit, 32000)
  assert.equal(report.threshold, 22400)
  assert.equal(report.pressure, 25100)
  assert.ok(report.pressure > report.threshold && report.manual === 1 && report.automatic > 0)
  assert.ok(report.events.at(-1).checkpoints.includes('SavedBudget2'))
  for (const id of ['en-electron', 'en-language-electron', 'en-compact-electron']) {
    const s = check(id)
    assert.ok(s.shipped && s.revoked && s.grants === 1 && s.first.isolated && s.restored.isolated)
    if (mac) assert.ok(s.headless && !s.systemKeychain && s.mac === 'arm64')
    if (id === 'en-language-electron') assert.equal(s.calls, 0)
  }
  const surfaces = check('en-surfaces')
  for (const name of ['home', 'devices-small', 'general', 'chinese', 'modes-zh', 'context-dark', 'plugins'])
    assert.ok(surfaces[name])
  for (const [name, s] of Object.entries(surfaces)) {
    const chinese = name === 'chinese' || name === 'modes-zh'
    assert.ok(s.lang.startsWith(chinese ? 'zh' : 'en'), name)
    if (!chinese && name !== 'options') assert.deepEqual(s.han, [], name)
    if (!chinese) assert.deepEqual(s.clipped, [], name)
  }
}

export function verifyShared({ suite, check, speechBytes, mac }) {
  verifyConversations({ suite, check, mac })
  verifyToolChecks({ suite, check, mac })
  verifyScreens({ suite, check, mac })
  for (const shot of diagramShots) assert.ok(suite.files[shot + '.png'], shot)
  const shipped = check('customer-packaged')
  assert.ok(
    shipped.packaged && shipped.shipped && shipped.productionEntry && shipped.pendingRevocationChecked
  )
  assert.ok(shipped.first.isolated && shipped.calls === 0 && shipped.revoked && shipped.restored.model)
  assert.equal(shipped.requests.filter(p => p.endsWith('/token')).length, 1)
  assert.equal(shipped.requests.filter(p => p.endsWith('/revoke')).length, 1)
  assert.ok(Object.values(shipped.bridges).every(Boolean))
  const rec = {
    groups: 1,
    id: '21',
    models: 1,
    selected: 'gpt-only',
    fits: true,
    automaticRequests: 0,
    revoked: true
  }
  assert.deepEqual(check('group-recovery'), {
    ...rec,
    blank: true,
    packaged: true,
    adopted: true,
    warn: false
  })
  assert.deepEqual(check('group-thread'), {
    ...rec,
    blank: false,
    packaged: false,
    retainedUntilExplicit: true,
    submitBlocked: true,
    cancelledOnce: true,
    history: true,
    draft: true,
    retiredModel: true,
    sentAfterConfirmation: 1,
    warn: true
  })
  for (const suffix of ['blank', 'required', 'proposal', 'confirmed', 'retired', 'restored', 'resumed'])
    assert.ok(suite.files['group-' + suffix + '.png'])
  if (mac) {
    assert.equal(shipped.mac, 'arm64')
    assert.equal(shipped.headless, true)
    assert.equal(shipped.systemKeychain, false)
    assert.equal(shipped.frames.length, 8)
    for (const frame of shipped.frames) {
      assert.ok(
        frame.fits &&
          frame.alignment &&
          !frame.visible &&
          frame.separate &&
          frame.drag &&
          frame.clearance >= 0 &&
          frame.heightDelta <= 2
      )
      assert.deepEqual(frame.traffic, { x: 15, y: 18 })
      if (frame.surface === 'native')
        assert.ok(
          frame.view.fills &&
            frame.view.starts === frame.bar &&
            frame.editionVisible &&
            frame.mark === 2 &&
            !frame.animated
        )
      else assert.ok(frame.surface === 'history' && frame.animated && frame.mark === 0)
    }
    for (const surface of ['native', 'history']) {
      const widths = shipped.frames.filter(f => f.surface === surface).map(f => f.width)
      assert.ok(widths.length === 4 && Math.min(...widths) < 720 && Math.max(...widths) > 1200)
    }
  }
  checkDiagram(check('diagram'), mac ? 'darwin' : 'win32')
  for (const mode of ['ask', 'deny', 'read', 'workspace', 'auto', 'escalation', 'full']) {
    const r = check('contract-' + mode)
    assert.equal(r.mode, mode)
    assert.ok(r.execution && !r.routeExposed && !r.errors.length)
  }
  const electron = check('electron')
  assert.ok(electron.shipped && electron.revoked && Object.values(electron.bridges).every(Boolean))
  const job = check('native-task')
  assert.ok(
    job.layout.gauge &&
      job.layout.markdown >= 2 &&
      job.layout.size.length === 2 &&
      job.layout.size.every(n => n >= 12)
  )
  assert.ok(job.shipped && job.extraFiles === 0 && job.report.opened && job.report.name === 'result.md')
  assert.deepEqual(
    check('command-native').record.operations.map(o => [o.tool, o.status]),
    [
      ['read', 'done'],
      ['ask_user_question', 'done'],
      ['write', 'denied']
    ]
  )
  const themed = check('hub-theme')
  assert.ok(themed.dark.shell && themed.dark.view && !themed.light.shell && !themed.light.view)
  assert.equal(themed.light.action?.background, 'rgb(0, 0, 0)')
  assert.equal(themed.dark.action?.background, 'rgb(255, 255, 255)')
  assert.ok(check('hub-pty').correct)
  const account = check('hub-account')
  assert.deepEqual(account.destinations, ['/profile', '/usage'])
  assert.ok(
    account.widths.length === 3 &&
      account.widths.every(
        w => w.checkbox && w.sized && w.noClippedControls && w.separate && w.fields.every(h => h === 32)
      )
  )
  const direct = check('direct-approval')
  assert.ok(direct.originalArguments && direct.rejectedWritePrevented)
  for (const row of [direct.read, direct.proposed, direct.narrow])
    assert.ok(
      row.promptShown &&
        row.previous &&
        row.visible &&
        row.unique &&
        row.choices &&
        row.height < row.viewport * 0.5
    )
  assert.ok(direct.narrow.scrolling && direct.proposed.scrolling)
  const approval = check('decision-layout')
  for (const row of [approval, approval.small])
    assert.ok(row.original && row.step && row.target && row.visible && row.decisions)
  const device = check('device-layout')
  assert.ok(
    device.valid &&
      device.aligned &&
      device.local &&
      device.edited &&
      device.paused &&
      device.fits &&
      device.initial &&
      device.scrollable &&
      device.final &&
      device.resumed
  )
  const icons = check('studio-icons')
  assert.ok(icons.guide.total >= 5 && icons.guide.total === icons.guide.masked)
  assert.ok(
    icons.guide.heights.length === 4 &&
      new Set(icons.guide.heights).size === 1 &&
      new Set(icons.guide.widths).size === 1
  )
  const connectors = icons.connectors
  assert.ok(
    connectors.count === 7 &&
      connectors.buttons === 7 &&
      connectors.distinct === 7 &&
      connectors.drawn &&
      connectors.detail &&
      connectors.aligned &&
      connectors.heights.every(h => h === 61)
  )
  assert.deepEqual(
    icons.sections.map(row => row.width),
    [1250, 713]
  )
  for (const state of icons.sections) {
    assert.ok(
      state.collapsed &&
        state.count === 42 &&
        state.reports.length === 21 &&
        state.reports.every(
          row =>
            row.evenRows &&
            row.title === '16px' &&
            row.signed &&
            row.correctId &&
            row.overflow <= 1 &&
            !row.missing.length &&
            row.unique === row.count
        )
    )
  }
  assert.equal(icons.official.length, 21)
  assert.equal(icons.compressed.length, 17)
  assert.ok(
    icons.detail &&
      [...icons.official, ...icons.compressed].every(
        i =>
          i.square &&
          i.sign &&
          i.aligned &&
          i.type === '14px' &&
          i.hint === '12px' &&
          i.size === 61 &&
          !i.overflow
      )
  )
  for (const [name, buttons] of [
    ['task-toolbar', 7],
    ['en-task-toolbar', 7],
    ['en-ask-task-toolbar', 7],
    ['voice-toolbar', 8],
    ['ask-task-toolbar', 7],
    ['ask-voice-toolbar', 8]
  ]) {
    const samples = check(name)
    assert.ok(
      samples.length >= 16 &&
        samples.every(
          s =>
            s.inline &&
            s.labels &&
            s.buttons === buttons &&
            s.asked === name.replace(/^en-/, '').startsWith('ask-') &&
            s.permissionGlyph &&
            (s.width > 434 || s.permissionCompact) &&
            s.modelAccessible &&
            s.modelTitle &&
            s.centerDelta <= 1
        )
    )
    assert.ok(samples.some(s => s.width <= 260 && s.compact && s.agIconsOnly))
    assert.ok(samples.some(s => s.width >= 712 && !s.compact && !s.agIconsOnly))
  }
  const speech = check('voice')
  assert.equal(speech.modelBytes, speechBytes)
  assert.equal(speech.automaticResolution, 'sensevoice-local')
  assert.ok(
    speech.deniedThenGranted &&
      speech.sourceAndLanguageRetained &&
      speech.media.sources >= 3 &&
      !speech.media.cameraLabels
  )
  assert.ok(
    !speech.physicalMicrophone &&
      speech.microphoneDialogs === 2 &&
      speech.syntheticPCM > 0 &&
      speech.voices > 0 &&
      speech.mutedPreview &&
      speech.draft
  )
  assert.ok(speech.modelRequests === 0 && speech.hostExternalHTTP === 'blocked')
  for (const row of [speech.settings, speech.narrow])
    assert.ok(
      row.documentation && !row.overflow && row.radii.every(v => v === 0) && row.text.every(t => t === '14px')
    )
  for (const [figures, count] of [
    [speech.inputMarks, 5],
    [speech.outputMarks, 4],
    [speech.computerMarks, 7]
  ])
    assert.ok(figures.total === count && figures.unique === count && figures.complete)
  const pc = speech.computer
  if (mac) {
    assert.ok(
      speech.virtualMedia &&
        speech.silentOutputs >= 2 &&
        speech.clock.duration > 0 &&
        speech.clock.elapsed >= speech.clock.duration - 0.6 &&
        pc.turnedOff &&
        pc.activated === false &&
        !pc.permissionPrompts &&
        pc.actions === 0
    )
  } else
    assert.ok(
      pc.windows &&
        pc.guidance &&
        pc.animations &&
        pc.permissionControls &&
        pc.preview &&
        !pc.error &&
        pc.turnedOff &&
        pc.actions === 0
    )
  const brand = check('ag-brand'),
    reduced = check('ag-reduced')
  assert.ok(brand.ascii && brand.stable && brand.synchronized && reduced.reduced && !reduced.ascii)
  assert.deepEqual(reduced.phases, ['rest'])
  if (suite.runs.some(run => run.args.includes('--record-brand'))) {
    const clip = check('ag-motion')
    assert.ok(suite.files['ag-motion.mp4'] && clip.surface === 'synthetic native home' && !clip.audio)
    assert.ok(clip.phases.includes('rest') && clip.phases.includes('ascii') && clip.frames > 8)
    assert.ok(clip.stream.codec_name === 'h264' && clip.stream.duration > 1 && clip.stream.duration < 6)
  } else assert.ok(!suite.files['ag-motion.mp4'])
  const studio = check('studio')
  assert.ok(studio.info.private && studio.stages.some(r => r.observed) && studio.stages.some(r => r.prior))
  assert.ok(studio.stages.every(r => r.globalBook && r.sessionBook))
  assert.ok(check('parallel').separate && check('parallel').restored)
  const guards = check('guard')
  assert.deepEqual(
    guards.map(r => r.mode),
    ['deny', 'cancel', 'question']
  )
  assert.ok(
    guards[0].summary.includes('需核对') &&
      guards[0].changes.some(c => c.denied) &&
      guards[1].changes.length === 1 &&
      guards[2].changes.some(c => c.choice)
  )
  const routes = check('studio-route')
  assert.ok(routes.every(r => r.manualIntact))
  assert.deepEqual(
    routes.map(r => r.calls.length),
    [2, 2, 3, 0, 0]
  )
  const reuse = check('studio-subgraph')
  assert.ok(reuse.undo && reuse.requests === 0 && reuse.merged === 5 && reuse.internal === 2)
  const editor = check('editor-pressure')
  assert.ok(editor.runtime && editor.retainsSnapshot && editor.requests === 0 && editor.results.length === 6)
  assert.ok(
    editor.results.every(
      r => r.vertices === 512 && !r.overflows && r.pixels.length >= 3 && r.pixels.every(n => n > 0)
    )
  )
  assert.equal(Math.max(...editor.results.map(r => r.links)), 4096)
  return { speech, editor }
}
