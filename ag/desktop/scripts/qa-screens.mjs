// Each row is an isolated Electron interaction. Pin the exact accepted
// frames rather than globbing across old runs or across local profiles.
import assert from 'node:assert/strict'
import { assertPackagedReceipt } from './evidence-tier.mjs'
import {
  approvalPixels,
  approvalScale,
  approvalShots,
  verifyApprovalOutput,
  verifyApprovals,
  verifyFrames
} from './qa-approvals.mjs'
import { appearanceCheck, appearanceSection } from './qa-appearance.mjs'
import { indicatorsCheck, indicatorsSection } from './qa-indicators.mjs'

function questions(result) {
  const last = result.diagnostic.last
  assert.ok(last.questions === 4 && last.pending === 'question' && last.request > 0)
  assert.ok(result.diagnostic.count > 0 && result.diagnostic.count <= 48)
}
export const screenChecks = [
  {
    item: 1,
    name: 'lifecycle',
    title: 'Question flow, interruption and recovery',
    shots: {
      four: '四题问答和停止入口',
      answers: '跳过和提交',
      recovered: '提交后继续对话',
      lost: '查看断流前的回复',
      rejected: '请求被拒',
      hanging: '运行时主动停止',
      done: '中止后继续对话'
    },
    verify(r) {
      questions(r)
      assert.ok(r.answered && r.dismissed && r.cancelled && r.partialVisible && r.rejected)
      assert.ok(r.state.height >= 24 && r.state.focused && r.state.scrolled < r.state.start)
    }
  },
  {
    item: 1,
    name: 'automatic',
    title: 'Foreground /ag-auto, draft restoration and human wait time',
    shots: {
      'auto-abort': '指挥任务中的四题问答',
      'auto-stopped': '停止后找回草稿',
      'auto-answer': '同一会话再次提问',
      'auto-submit': '提交指挥任务的回答',
      'auto-done': '执行完成后继续发送'
    },
    verify(r) {
      questions(r)
      assert.ok(r.automatic && r.sameSession && r.draftRestored && r.continued)
      assert.deepEqual(r.waits, [true, false, true, false])
      for (const row of [r.aborted, r.answered]) {
        assert.ok(row.enabled && row.focused && row.height >= 24 && row.scrolled < row.start)
        assert.deepEqual(row.stop, ['Stop graph'])
      }
    }
  },
  {
    item: 1,
    name: 'disconnected',
    title: 'Lost prompt receipts before and after admission',
    shots: {
      uncertain: '发送结果未确认',
      'returned-uncertain': '切回会话后保留草稿',
      reconciled: '重新连接并核对会话',
      'lost-receipt': '已接收的消息只执行一次'
    },
    verify(r) {
      assert.ok(r.admissionDeadlineMs >= 14950 && r.admissionDeadlineMs < 22000)
      assert.equal(r.automaticRetry, 0)
      assert.equal(r.manualRetry, 1)
      assert.ok(r.historyConfirmed && r.switchedWithUnconfirmedDraft)
    }
  },
  {
    item: 2,
    name: 'graph',
    title: 'Command graph viewport, fit, persistence and manual navigation',
    shots: {
      'graph-default': '启动布局',
      'graph-empty': '空画布',
      'graph-split': '拖动设置栏',
      'graph-empty-wide': '收起设置栏',
      'graph-empty-small': '最小窗口中的空画布',
      'graph-empty-small-wide': '最小窗口收起设置栏',
      'graph-one-small': '最小窗口添加第一步',
      'graph-one-small-wide': '最小窗口单步全宽',
      'graph-one-wide': '单步全宽',
      'graph-one': '单步适配',
      'graph-pan': '手动平移与缩放',
      'graph-manual-resize': '调整窗口后保留视野',
      'graph-fit': '重新适应画布',
      'graph-many-small': '最小窗口多步布局',
      'graph-many-small-wide': '最小窗口多步全宽',
      'graph-many': '双步布局',
      'graph-edited': '拖动节点后适配',
      'graph-saved': '恢复已保存的布局',
      'graph-rail-empty': '展开左侧栏',
      'graph-rail-one': '展开左侧栏后添加第一步',
      'graph-drawer-empty': '抽屉展开时的空画布',
      'graph-drawer-one': '抽屉展开时的单步布局',
      'graph-drawer-many': '抽屉展开时的双步布局'
    },
    verify(r) {
      assert.equal(Object.keys(r).length, Object.keys(this.shots).length + 1)
      for (const [key, row] of Object.entries(r)) {
        assert.ok(key === 'resizing' || Object.hasOwn(this.shots, 'graph-' + key))
        assert.ok(row.overlap < 1)
        if (key === 'pan' || key === 'manual-resize') continue
        assert.ok(Math.abs(row.dx) < 1 && Math.abs(row.dy) < 1)
        if (!row.count) assert.ok(row.parts.length === 3 && row.parts.every(x => Math.abs(x) < 1))
        else assert.ok(Math.min(...row.gaps) >= 14)
      }
      assert.ok(r['empty-small'].viewport.width < r.empty.viewport.width)
      assert.ok(r.pan.world[2] > r.one.world[2] && Math.abs(r.pan.world[0] - r.one.world[0]) > 10)
      assert.ok(r.pan.world.every((v, i) => Math.abs(r['manual-resize'].world[i] - v) < 0.1))
      assert.deepEqual(r.edited.layout, r.saved.layout)
      assert.notEqual(r.default.collapsed, r.saved.collapsed)
      assert.equal(r['drawer-many'].count, 2)
    }
  },
  {
    item: 3,
    name: 'status',
    title: 'Session status squares, reduced motion, spoken state',
    shots: {
      'status-narrow': '会话状态 · 窄栏',
      'status-wide': '会话状态 · 宽栏',
      'status-dark': '会话状态 · 深色',
      'status-reduced': '会话状态 · 减少动态效果',
      'status-pending': '等待回答仍使用原生提示'
    },
    verify({ samples, blink, pending, names }) {
      assert.ok(blink.max - blink.min > 0.3)
      for (const key of ['narrow', 'wide', 'dark', 'reduced']) {
        const rows = samples[key]
        assert.deepEqual(rows.map(row => row.state).sort(), ['done', 'error', 'ongoing'])
        for (const row of rows) {
          assert.ok(row.square && !row.legacy && row.radius === '0px' && row.width === 8 && row.height === 8)
          assert.deepEqual(row.motion, row.state === 'ongoing' && key !== 'reduced' ? ['ag-caret'] : [])
          assert.ok(names.some(name => name.includes(row.text)) && row.text.length > 0)
        }
      }
      assert.ok(samples.wide[0].row - samples.narrow[0].row > 120)
      assert.ok(pending.some(row => row.state === 'warning' && !row.square))
    }
  },
  {
    item: 4,
    name: 'branding',
    title: 'Product display, stable profile and restored conversation',
    shots: {
      'brand-previous': '首次启动时的标题栏',
      'brand-history': '重新启动后打开原会话',
      'brand-wide': '常规标题栏',
      'brand-narrow': '最窄标题栏'
    },
    verify(r, calls, { customer = false, mac } = {}) {
      assert.ok(!r.baseline && r.previous.callback && r.restoredSession)
      assert.equal(r.newLogins, 0)
      assert.equal(calls.filter(c => !c.title).length, 1)
      for (const frame of [r.previous, r.wide, r.narrow]) {
        assert.ok(frame.account && frame.stable && frame.fits && frame.single)
        assert.equal(frame.title, 'AG_>')
        assert.equal(frame.word, 'AG_>')
        assert.equal(frame.about, customer ? 'AG_>' : 'AG_> Review')
        assert.equal(frame.windowTitle, customer ? 'AG_>' : 'AG_> · Local review')
        if (customer) {
          assert.equal(frame.name, 'AG Desktop')
          assert.equal(frame.language, 'en-GB')
          assert.ok(frame.width > 28)
          if (mac) assert.equal(frame.menu, 'AG_>')
        }
      }
    }
  },
  {
    item: 5,
    name: 'mark',
    title: 'Title mark bounds and raster, narrow layouts and theme',
    customer: true,
    shots: {
      'mark-default-normal-default': '标题标志 · 常规窗口',
      'mark-default-normal-default-workspace': '工作区 · 常规窗口',
      'mark-default-normal-minimum': '标题标志 · 最小栏宽',
      'mark-default-normal-minimum-workspace': '工作区 · 最小栏宽',
      'mark-default-narrow-minimum': '标题标志 · 窄窗最小栏宽',
      'mark-default-narrow-minimum-workspace': '工作区 · 窄窗最小栏宽',
      'mark-default-narrow-default': '标题标志 · 窄窗默认栏宽',
      'mark-default-narrow-default-workspace': '工作区 · 窄窗默认栏宽',
      'mark-default-zoom-out': '标题标志 · 80% 缩放',
      'mark-default-zoom-in': '标题标志 · 125% 缩放',
      'mark-default-dark': '标题标志 · 深色模式',
      'mark-default-dark-workspace': '工作区 · 深色模式'
    },
    verify(rows) {
      assert.deepEqual(
        rows.map(r => r.id),
        [
          'mark-default-normal-default',
          'mark-default-normal-minimum',
          'mark-default-narrow-minimum',
          'mark-default-narrow-default',
          'mark-default-zoom-out',
          'mark-default-zoom-in',
          'mark-default-dark'
        ]
      )
      for (const r of rows) {
        assert.equal(r.viewBox, '-8 -8 213.53 116')
        assert.ok(r.title === 'AG_>' && r.flex === '0' && r.clearance >= 9)
        assert.ok(Math.abs(r.sx - r.sy) < 0.00001 && Math.abs(r.sx - 0.18) < 0.0002)
        assert.ok(r.pad.length === 4 && r.pad.every(n => n > 1.38 && n < 1.6))
        assert.equal(r.sidebar.drawer, r.id.includes('-narrow-'))
        assert.equal(r.sidebar.panel, r.id.endsWith('-minimum') ? 264 : 280)
        assert.equal(r.raster.light, !r.id.endsWith('-dark'))
        assert.ok(r.raster.inkWidth > 0 && r.raster.inkHeight > 0)
        for (const edge of ['left', 'right', 'top', 'bottom']) assert.ok(Math.abs(r.raster[edge]) <= 1.25)
      }
    }
  },
  {
    item: 6,
    name: 'models',
    title: 'Model menu, slash command, compaction and preserved routes',
    shots: {
      'models-menu': '按提供方分组 · 真实模型 ID',
      'models-command': '/model · 同一清单',
      'models-dark': '深色模式',
      'models-search': '搜索与键盘选取',
      'models-compaction': '压缩阈值与输出预留',
      'models-legacy': '保留原会话路线',
      'models-effort-blocked': '旧思考档失效时阻止发送',
      'models-blocked': '已下架模型 · 等待选择',
      'models-draft': '保留未发送草稿',
      'models-replace': '明确选择新模型',
      'models-sent': '显式选择后发送'
    },
    verify(r, calls, { customer = false } = {}) {
      assert.deepEqual(r.slash, r.visible)
      assert.deepEqual(r.visible, [
        'claude-contract',
        'claude-haiku-5-5',
        'gpt-6.1-sol',
        'gpt-6.3-astra',
        'deepseek-contract',
        'kimi-k3.1-pro-highspeed',
        'custom-max'
      ])
      assert.ok(r.visible.every(id => r.source.includes(id)))
      assert.ok(r.excluded.every(id => r.source.includes(id) && !r.visible.includes(id)))
      assert.deepEqual(
        r.headings.map(h => h.family),
        ['Anthropic', 'OpenAI', 'DeepSeek', 'Moonshot', '']
      )
      for (const h of r.headings) {
        assert.ok(h.focus === -1 && h.named && h.logo === Boolean(h.family))
        assert.equal(h.label, h.family || 'Other models')
      }
      const vendors = r.headings.map(h => h.label)
      for (const key of ['menu', 'search', 'slash', 'slashSearch']) {
        assert.deepEqual(r.hierarchy[key], {
          id: 'ag-1',
          name: 'Symphony · Studio',
          count: 1,
          occurrences: 1,
          first: true,
          focus: -1,
          vendors: key === 'menu' || key === 'slash' ? vendors : ['OpenAI']
        })
      }
      assert.ok(
        r.emptyAndDeniedCleared &&
          r.obsoleteEffortBlocked &&
          r.reopened &&
          r.transientKept &&
          r.blockedUntilChoice &&
          r.draftPreserved
      )
      assert.equal(r.original.limit, '89,600 tokens')
      assert.equal(r.proposed.limit, '22,400 tokens')
      for (const d of [r.original, r.proposed])
        assert.match(d.copy, /70%[\s\S]+output[\s\S]+summary[\s\S]+charges/)
      assert.deepEqual(
        calls.filter(c => !c.title),
        r.explicit
      )
      const saved = customer ? 'custom-max' : 'gpt-6.1-sol-xhigh'
      if (customer) {
        assert.equal(r.selected, saved)
        assert.deepEqual(r.excluded, [
          'claude-haiku-4-5-20251001',
          'claude-mythos-5-2',
          'gpt-reserve',
          'codex-auto-review',
          'gpt-6-max',
          'gpt-6-xhigh',
          'gpt-6-astra-ultra',
          'gpt-6.1-sol-xhigh'
        ])
        assert.ok(!r.replacements.includes(saved))
        assert.ok(r.excluded.every(id => !r.replacements.includes(id)))
        assert.ok(r.visible.filter(id => id !== saved).every(id => r.replacements.includes(id)))
      }
      assert.deepEqual(
        r.explicit.map(c => [c.tag, c.model, c.effort]),
        [
          ['saved', saved, undefined],
          ['resumed', saved, 'high'],
          ['pending', 'gpt-6.1-sol', 'xhigh']
        ]
      )
    }
  },
  {
    item: 7,
    name: 'approvals',
    title: 'Approval menu: shared glyphs, alignment, keyboard and sensitive-mode confirmation',
    // The probe sizes the window to 1250x769 CSS px and forces the device scale on
    // every host, so a Retina Mac and a Windows display capture the same pixels.
    scale: approvalScale,
    pixels: approvalPixels,
    shots: approvalShots,
    verify: verifyApprovals,
    output: verifyApprovalOutput
  },
  // The release gate checks both external Windows ICOs and the ASAR relaunch.
  { ...appearanceCheck, customer: true },
  indicatorsCheck
]
export const screenRuns = screenChecks.length
const frames = row => Object.keys(row.shots).map(name => 'en-screen-' + name)
export const screenFrames = frames
// A forced device scale suffixes the receipt name (screen-approvals-100), never the frames.
export const screenReceipt = row => 'screen-' + row.name + (row.scale ? '-' + row.scale * 100 : '')
const sections = new Map([
  [1, ['01 · 会话恢复', '前台四题、手动停止和断流。原会话整窗卡死尚未稳定复现，新增脱敏诊断。']],
  [2, ['02 · 画布视野', '打开设置栏后按剩余画布居中，调整窗口会保留手动视野。']],
  [3, ['03 · 会话状态', '运行时绿色方块闪烁，减少动态效果时静止。失败和完成未读均保持静止。']],
  [4, ['04 · 产品名称', '检查标题栏和重启后的会话。此处为隔离审阅入口，正式安装器和应用另行验收。']],
  [5, ['05 · 标题标志', '分栏宽度、缩放与明暗主题下的标志边界。工作区和局部图取自同一窗口。']],
  [
    6,
    [
      '06 · 模型与上下文',
      '新选择按提供方排列。旧会话沿用原始模型和显式思考档。路线失效时保留草稿，等待选择。'
    ]
  ],
  [
    7,
    [
      '07 · 审批选择器',
      '英文浅色，1250×769、100% 缩放。五种模式展开与收起，完全权限和自动审查先确认再启用，命令、深色、设置和指挥图沿用同一套图标。仅系统字体、强调色、焦点环和阴影可随平台不同。'
    ]
  ],
  appearanceSection,
  indicatorsSection
])
export function screenGroups() {
  const groups = []
  for (const [item, [title, note]] of sections) {
    const rows = screenChecks.filter(row => row.item === item)
    assert.ok(rows.length, title)
    groups.push([
      title,
      note,
      rows
        .flatMap(row => Object.entries(row.shots).map(([name, label]) => 'en-screen-' + name + ' ' + label))
        .join('\n')
    ])
  }
  return groups
}
export function screenArgs(name) {
  const row = screenChecks.find(x => x.name === name)
  return [
    '--english',
    ...(row?.customer ? ['--customer', '--asar'] : []),
    ...(row?.scale ? ['--frame-scale=' + row.scale] : []),
    '--screen=' + name
  ]
}
export function runScreens(check) {
  for (const row of screenChecks)
    check(row.title, 'electron-native', screenArgs(row.name), [screenReceipt(row)], frames(row))
}
// A receipt cannot vouch for the frames beside it. Read the pixel size of each
// PNG from its own header. `files` maps file names to the bytes the suite kept.
export function verifyScreenFrames(files) {
  for (const row of screenChecks) if (row.pixels) verifyFrames(name => files[name], frames(row), row.pixels)
}
// One screen run on its own, for a Mac builder that skips the suite. The same
// receipt, frames and gate as the suite, from the output folder of that run.
// A screen without an output gate, or not listed here, is left as it was.
export function checkScreenOutput(name, dir, options) {
  return screenChecks.find(x => x.name === name)?.output?.(dir, options)
}
export function verifyScreens({ suite, check, mac }) {
  const unique = new Set()
  for (const row of screenChecks) {
    assert.ok(sections.has(row.item), row.name)
    const result = assertPackagedReceipt(check(screenReceipt(row)))
    assert.equal(result.name, row.name)
    assert.equal(result.platform, mac ? 'darwin' : 'win32')
    assert.equal(result.arch, mac ? 'arm64' : 'x64')
    assert.equal(
      suite.runs.filter(run => screenArgs(row.name).every(arg => run.args.includes(arg))).length,
      1
    )
    for (const file of frames(row)) {
      assert.match(file, /^en-screen-[a-z0-9-]+$/)
      assert.ok(!unique.has(file) && suite.files[file + '.png'], file)
      unique.add(file)
    }
    row.verify(result.result, result.calls, { suite, mac })
  }
}
