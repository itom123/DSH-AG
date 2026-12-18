import assert from 'node:assert/strict'

export const toolChecks = [
  ['media', 'Skill gesture and native image paths', 'media', 'dollar retry inline zoom'],
  [
    'visuals',
    'Diagram renderer, chart interaction and export',
    'visual',
    'diagram diagram-zoom chart chart-table safety diagram-sequence diagram-class diagram-er diagram-state diagram-xy'
  ],
  [
    'extensions',
    'Skill and MCP links, connector index and restart',
    'extensions restore',
    'slash skills selected mcp connected apps linked invoked changed native resumed server'
  ],
  [
    'generation',
    'Vision, optional image permission and one local PNG',
    'generation',
    'images declined image-command image-options generated vision-input vision image-locked'
  ]
]
export const toolRuns = toolChecks.length * 2
export function runToolChecks(check) {
  for (const [mode, name, reports, shots] of toolChecks) {
    for (const lang of ['zh', 'en']) {
      const label = lang === 'en' ? 'en-tools-' : 'tools-'
      const list = key => key.split(' ').map(v => label + v)
      check(
        name + ' (' + lang + ')',
        'electron-native',
        ['--' + mode, ...(lang === 'en' ? ['--english'] : [])],
        list(reports),
        list(shots)
      )
    }
  }
}
export function verifyToolChecks({ suite, check, mac }) {
  for (const lang of ['zh', 'en']) {
    const english = lang === 'en'
    const label = english ? 'en-tools-' : 'tools-'
    const get = name => check(label + name)
    const media = get('media'),
      visual = get('visual'),
      ext = get('extensions'),
      restart = get('restore'),
      picture = get('generation')
    for (const item of [media, visual, ext, restart, picture]) {
      assert.equal(item.platform, mac ? 'darwin' : 'win32')
      assert.equal(item.english, english)
    }
    for (const [mode, , , shots] of toolChecks) {
      assert.equal(
        suite.runs.filter(r => r.args.includes('--' + mode) && r.args.includes('--english') === english)
          .length,
        1
      )
      for (const name of shots.split(' ')) assert.ok(suite.files[label + name + '.png'], label + name)
    }
    assert.ok(media.gesture && media.lightbox && media.local === 6 && media.recovered === 1)
    assert.ok(
      visual.guided >= 8 &&
        visual.mermaid === 6 &&
        visual.chart === 1 &&
        visual.svg === 1 &&
        visual.blocked === 2
    )
    assert.deepEqual(
      visual.files.map(f => f.name),
      ['diagram.png', 'diagram.svg', 'chart.png']
    )
    assert.ok(visual.files[1].offline)
    for (const i of [0, 2]) assert.ok(visual.files[i].width > 100 && visual.files[i].height > 100)
    assert.ok(
      ext.linkedInstruction &&
        ext.discovery &&
        ext.review === 7 &&
        ext.denied === 2 &&
        ext.serverInvoked &&
        ext.stale &&
        ext.missing &&
        ext.appDirectory === 7
    )
    assert.ok(
      restart.muted &&
        restart.skill &&
        restart.gone &&
        restart.active === 2 &&
        restart.serverForm &&
        restart.sourcePreserved &&
        restart.approvalOnRestart === 0
    )
    assert.ok(picture.paid === false && picture.usageRefreshed && picture.saved === 1)
    assert.ok(picture.draftPreserved && picture.dockFits && picture.graphSteps.some(s => s.skill && s.accept))
    assert.deepEqual(picture.selected, ['gpt-image-2', '1024x1024'])
    assert.deepEqual(picture.checks, [
      { valid: true, approved: false },
      { valid: true, approved: true }
    ])
    assert.deepEqual(picture.calls, [{ model: 'gpt-image-2', count: 1 }])
    assert.ok(
      picture.graphSteps.some(s => s.file && s.tool) &&
        picture.graphSteps.some(s => s.cancelled && s.tool) &&
        picture.graphSteps.some(s => s.visual && s.isVision) &&
        picture.graphSteps.filter(s => s.readOnly).length === 1 &&
        picture.graphSteps.every(
          s =>
            !s.containsBytes &&
            (s.readOnly ? !s.available && !s.guidance && !s.tool : s.available && s.guidance)
        )
    )
  }
}
